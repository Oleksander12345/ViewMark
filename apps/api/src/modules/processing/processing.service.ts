import {
  HttpException,
  HttpStatus,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ProcessingCapacityDto } from '@viewmark/contracts';
import {
  processingContextFor,
  processingDatabaseScope,
  recordProcessingEvent,
  type ProcessingContext,
} from '@viewmark/db';
import { captureTraceContext, logCorrelation, processingLog } from '@viewmark/observability';
import {
  ALL_QUEUE_NAMES,
  buildRedisConnectionOptions,
  computeQueueAccepting,
  DEFAULT_QUEUE_HIGH_WATER,
  DEFAULT_QUEUE_LOW_WATER,
  processingQueueJobId,
  routeForFormat,
  type ModelSourceFormat,
  type ProcessingJobType,
  type RedisConnectionOptions,
} from '@viewmark/shared';

import { observeQueueDepth } from '../../common/observability';
import { getModelProcessingQueue, getQueue, type ProcessingQueueJobData } from '../../common/queue';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ProcessingService implements OnModuleInit, OnModuleDestroy {
  private static readonly DECISION_KEY = 'viewmark:processing:backpressure:decision';
  private static readonly DEFAULT_EVALUATOR_INTERVAL_MS = 5_000;
  private static readonly DEFAULT_DECISION_TTL_SECONDS = 15;

  private readonly conn: RedisConnectionOptions;
  private readonly highWater: number;
  private readonly lowWater: number;
  private readonly evaluatorIntervalMs: number;
  private readonly decisionTtlSeconds: number;
  private evaluator: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    // Standalone or Sentinel — resolved once from env via the shared factory so
    // the API enqueue path, workers and reconciler all connect identically.
    this.conn = buildRedisConnectionOptions(process.env);
    this.highWater = Number(
      config.get<string>('PROCESSING_QUEUE_HIGH_WATER') ?? DEFAULT_QUEUE_HIGH_WATER,
    );
    this.lowWater = Number(
      config.get<string>('PROCESSING_QUEUE_LOW_WATER') ?? DEFAULT_QUEUE_LOW_WATER,
    );
    this.evaluatorIntervalMs = Number(
      config.get<string>('PROCESSING_BACKPRESSURE_EVALUATOR_INTERVAL_MS') ??
        ProcessingService.DEFAULT_EVALUATOR_INTERVAL_MS,
    );
    this.decisionTtlSeconds = Number(
      config.get<string>('PROCESSING_BACKPRESSURE_DECISION_TTL_SECONDS') ??
        ProcessingService.DEFAULT_DECISION_TTL_SECONDS,
    );
  }

  onModuleInit(): void {
    this.evaluator = setInterval(() => {
      void this.recalculateCapacity().catch(() => {});
    }, this.evaluatorIntervalMs);
    this.evaluator.unref?.();
  }

  onModuleDestroy(): void {
    if (this.evaluator) clearInterval(this.evaluator);
  }

  async pingQueue(): Promise<void> {
    const client = await getModelProcessingQueue(this.conn).client;
    await client.ping();
  }

  async getCapacity(): Promise<ProcessingCapacityDto> {
    const cached = await this.readCachedDecision().catch(() => null);
    if (cached && !isDecisionStale(cached)) {
      return this.toCapacity(cached);
    }
    return this.toCapacity(await this.recalculateCapacity(cached));
  }

  async assertCapacityAvailable(): Promise<void> {
    const cap = await this.getCapacity();
    if (cap.accepting) return;

    const reason = (cap as ProcessingCapacityDto & { reason?: string }).reason ?? 'queue-saturated';
    const status = reason.includes('unavailable')
      ? HttpStatus.SERVICE_UNAVAILABLE
      : HttpStatus.TOO_MANY_REQUESTS;
    throw new HttpException(
      {
        statusCode: status,
        error:
          status === HttpStatus.SERVICE_UNAVAILABLE ? 'Service Unavailable' : 'Too Many Requests',
        message:
          status === HttpStatus.SERVICE_UNAVAILABLE
            ? 'Processing queue capacity cannot be verified. Retry shortly.'
            : `Processing queue is saturated (${cap.depth} jobs). Pause uploads and retry shortly.`,
        capacity: cap,
      },
      status,
    );
  }

  async enqueueForModelVersion(
    modelVersionId: string,
    sourceFormat: ModelSourceFormat,
    actorId?: string,
  ): Promise<{ processingJobId: string; queueJobId: string; type: ProcessingJobType }> {
    const operation = processingContextFor(modelVersionId, actorId);
    const request = logCorrelation.getStore();
    if (request) request.process_id = operation.process_id;
    return logCorrelation.run({ ...request, ...operation }, () =>
      processingDatabaseScope.run({ context: operation, observe: processingLog }, async () => {
        try {
          const result = await this.enqueue(modelVersionId, sourceFormat, operation);
          processingLog('api.processing.accepted', { job_type: result.type });
          return result;
        } catch (error) {
          processingLog('api.processing.enqueue_failed', {}, true);
          throw error;
        }
      }),
    );
  }

  private async enqueue(
    modelVersionId: string,
    sourceFormat: ModelSourceFormat,
    operation: ProcessingContext,
  ): Promise<{ processingJobId: string; queueJobId: string; type: ProcessingJobType }> {
    const route = routeForFormat(sourceFormat);
    const type = route.jobType;
    // Every job type now gets a deterministic id (model-processing-<id>,
    // max-conversion-<id>, dcc-conversion-<id>). It is both the BullMQ
    // idempotency key and — via ProcessingJob.jobId @unique — the active-job
    // uniqueness guard.
    const queueJobId = processingQueueJobId(type, modelVersionId);

    // Fast path: a job for this (version, type) is already pending/running.
    const active = await this.prisma.processingJob.findFirst({
      where: { modelVersionId, type, status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (active) {
      return { processingJobId: active.id, queueJobId: active.jobId ?? queueJobId, type };
    }

    // Release the deterministic id held by any prior terminal row so we can
    // reuse it for the fresh attempt.
    await this.prisma.processingJob.updateMany({
      where: {
        modelVersionId,
        type,
        jobId: queueJobId,
        status: { in: ['COMPLETED', 'FAILED', 'REQUIRES_ATTENTION'] },
      },
      data: { jobId: null },
    });

    // Create the row WITH the deterministic jobId. A concurrent enqueue that
    // raced past the findFirst above collides on the unique constraint (P2002);
    // we resolve that to the winner's row instead of creating a duplicate.
    let job: { id: string };
    try {
      job = await this.prisma.processingJob.create({
        data: { modelVersionId, status: 'QUEUED', type, jobId: queueJobId },
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const existing = await this.prisma.processingJob.findUnique({
          where: { jobId: queueJobId },
        });
        if (existing) return { processingJobId: existing.id, queueJobId, type };
      }
      throw err;
    }

    await recordProcessingEvent(this.prisma, {
      processingJobId: job.id,
      modelVersionId,
      eventType: 'queued',
      queueName: route.queue,
      bullmqJobId: queueJobId,
      step: route.jobName,
      status: 'QUEUED',
    });

    try {
      const traceContext = captureTraceContext();
      await getQueue(this.conn, route.queue).add(
        route.jobName,
        {
          modelVersionId,
          processingJobId: job.id,
          processId: operation.process_id,
          ...(operation.actor_id && { actorCorrelationId: operation.actor_id }),
          ...(traceContext && { traceContext }),
        } satisfies ProcessingQueueJobData,
        {
          jobId: queueJobId,
          attempts: route.attempts,
          backoff: { type: 'exponential', delay: route.backoffDelayMs },
          removeOnComplete: 200,
          removeOnFail: 500,
        },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Release the id on failure so a retry / the reconciler can re-enqueue it.
      await this.prisma.processingJob.update({
        where: { id: job.id },
        data: { status: 'FAILED', finishedAt: new Date(), errorMessage: message, jobId: null },
      });
      await recordProcessingEvent(this.prisma, {
        processingJobId: job.id,
        modelVersionId,
        eventType: 'failed',
        queueName: route.queue,
        bullmqJobId: queueJobId,
        step: route.jobName,
        status: 'FAILED',
        errorCode: 'enqueue_failed',
        errorMessage: message,
      });
      throw err;
    }

    // A worker can advance the model while BullMQ is acknowledging the add.
    await this.prisma.modelVersion.updateMany({
      where: { id: modelVersionId, status: 'UPLOADING' },
      data: { status: 'QUEUED' },
    });

    return { processingJobId: job.id, queueJobId, type };
  }

  private async recalculateCapacity(
    previous?: BackpressureDecision | null,
  ): Promise<BackpressureDecision> {
    const states = ['waiting', 'active', 'delayed', 'prioritized'] as const;
    const sum = (c: Record<string, number>): number =>
      states.reduce((acc, s) => acc + (c[s] ?? 0), 0);
    const queues: Record<string, Record<string, number>> = {};
    let depth: number;

    try {
      const counts = await Promise.all(
        ALL_QUEUE_NAMES.map((name) => getQueue(this.conn, name).getJobCounts(...states)),
      );
      counts.forEach((count, index) => {
        queues[ALL_QUEUE_NAMES[index]!] = count;
      });
      depth = counts.reduce((acc, c) => acc + sum(c), 0);
    } catch (err) {
      const decision = {
        accepting: false,
        reason: `queue-stats-unavailable: ${err instanceof Error ? err.message : String(err)}`,
        depth: 0,
        queues: {},
        updatedAt: new Date().toISOString(),
        ttlSeconds: this.decisionTtlSeconds,
      };
      return this.cacheDecision(decision).catch(() => decision);
    }
    observeQueueDepth(depth);

    const accepting = computeQueueAccepting(
      depth,
      previous?.accepting ?? true,
      this.highWater,
      this.lowWater,
    );
    const decision = {
      accepting,
      reason: accepting ? 'within-capacity' : 'queue-saturated',
      depth,
      queues,
      updatedAt: new Date().toISOString(),
      ttlSeconds: this.decisionTtlSeconds,
    };
    return this.cacheDecision(decision).catch(() => ({
      ...decision,
      accepting: false,
      reason: 'decision-cache-unavailable',
    }));
  }

  private async readCachedDecision(): Promise<BackpressureDecision | null> {
    const raw = await (await this.redisClient()).get(ProcessingService.DECISION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return isBackpressureDecision(parsed) ? parsed : null;
  }

  private async cacheDecision(decision: BackpressureDecision): Promise<BackpressureDecision> {
    await (
      await this.redisClient()
    ).set(ProcessingService.DECISION_KEY, JSON.stringify(decision), 'EX', decision.ttlSeconds);
    return decision;
  }

  private async redisClient(): Promise<RedisLike> {
    const queue = getQueue(this.conn, ALL_QUEUE_NAMES[0]!);
    const client = await (queue as unknown as { client: Promise<RedisLike> }).client;
    if (!client) throw new Error('Redis client unavailable');
    return client;
  }

  private toCapacity(decision: BackpressureDecision): ProcessingCapacityDto & {
    reason: string;
    updatedAt: string;
    ttlSeconds: number;
  } {
    return {
      accepting: decision.accepting,
      depth: decision.depth,
      highWater: this.highWater,
      lowWater: this.lowWater,
      reason: decision.reason,
      updatedAt: decision.updatedAt,
      ttlSeconds: decision.ttlSeconds,
    };
  }
}

type RedisLike = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
};

type BackpressureDecision = {
  accepting: boolean;
  reason: string;
  depth: number;
  queues: Record<string, Record<string, number>>;
  updatedAt: string;
  ttlSeconds: number;
};

function isDecisionStale(decision: BackpressureDecision): boolean {
  return Date.now() - Date.parse(decision.updatedAt) > decision.ttlSeconds * 1000;
}

/** Prisma unique-constraint violation (P2002) — used as the active-job guard. */
function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';
}

function isBackpressureDecision(value: unknown): value is BackpressureDecision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.accepting === 'boolean' &&
    typeof obj.reason === 'string' &&
    typeof obj.depth === 'number' &&
    typeof obj.updatedAt === 'string' &&
    typeof obj.ttlSeconds === 'number'
  );
}
