import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { recordProcessingEvent } from '@viewmark/db';
import {
  ALL_QUEUE_NAMES,
  buildRedisConnectionOptions,
  JOB_TYPE_ROUTES,
  MODEL_PROCESSING_HEAVY_QUEUE,
  processingQueueJobId,
  type ProcessingJobType,
  type RedisConnectionOptions,
} from '@viewmark/shared';

import { getQueue, type ProcessingQueueJobData } from '../../common/queue';
import { PrismaService } from '../prisma/prisma.service';

/** Which queue + retry policy a row should be re-enqueued onto. */
export type ReconcileLane = {
  queueName: string;
  jobName: string;
  attempts: number;
  backoffDelayMs: number;
};

/**
 * Resolve the lane to re-enqueue a row onto. A heavy job persists
 * `metadata.queueName = model-processing-heavy` at hand-off time; honoring it
 * means the reconciler returns heavy jobs to the heavy lane instead of the
 * default (which would defeat the lane's RAM isolation). Pure + exported for
 * tests.
 */
export function resolveReconcileLane(row: {
  type: ProcessingJobType;
  metadata?: unknown;
}): ReconcileLane {
  const route = JOB_TYPE_ROUTES[row.type];
  if (readPersistedQueueName(row.metadata) === MODEL_PROCESSING_HEAVY_QUEUE) {
    const mp = JOB_TYPE_ROUTES.MODEL_PROCESSING; // heavy lane runs the model-processing job
    return {
      queueName: MODEL_PROCESSING_HEAVY_QUEUE,
      jobName: mp.jobName,
      attempts: mp.attempts,
      backoffDelayMs: mp.backoffDelayMs,
    };
  }
  return {
    queueName: route.queue,
    jobName: route.jobName,
    attempts: route.attempts,
    backoffDelayMs: route.backoffDelayMs,
  };
}

function readPersistedQueueName(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const q = (metadata as Record<string, unknown>).queueName;
  return typeof q === 'string' ? q : undefined;
}

/**
 * Reconciler — the convergence half of the reliability design (Alternative B).
 *
 * PostgreSQL is the source of truth; BullMQ/Redis is runtime execution state.
 * This periodic sweep finds non-terminal ProcessingJob rows whose BullMQ job is
 * gone (crash, deploy restart, Redis eviction/restart) and either re-enqueues
 * them (idempotent, via the deterministic jobId) or — once the recovery budget
 * is spent — marks them REQUIRES_ATTENTION so nothing is silently stuck.
 *
 * It also reclaims uploads abandoned in UPLOADING. Safe to run on every API
 * instance: a Redis leader lock makes one instance act per tick, and every
 * action is idempotent regardless.
 */

/** BullMQ states that mean "a live job still owns this row" — leave them alone. */
const LIVE_BULL_STATES = new Set([
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
  'paused',
]);

type SweepRow = {
  id: string;
  modelVersionId: string;
  type: ProcessingJobType;
  status: 'QUEUED' | 'RUNNING';
  jobId: string | null;
  attempts: number;
  startedAt: Date | null;
  lastHeartbeatAt: Date | null;
  /** Carries `queueName` for heavy-lane jobs (see resolveReconcileLane). */
  metadata: unknown;
};

export type ReconcileSummary = {
  skipped: boolean;
  scanned: number;
  healthy: number;
  requeued: number;
  recoveredRunning: number;
  gaveUp: number;
  failedUploading: number;
};

@Injectable()
export class ReconcilerService implements OnModuleInit, OnModuleDestroy {
  private static readonly LOCK_KEY = 'viewmark:processing:reconciler:lock';
  private readonly logger = new Logger(ReconcilerService.name);

  private readonly conn: RedisConnectionOptions;
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly staleRunningMs: number;
  private readonly staleUploadingMs: number;
  private readonly maxRecoveries: number;
  private readonly batchSize: number;
  private readonly lockTtlMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    // Same standalone/Sentinel connection the API and workers use — so the
    // reconciler's BullMQ reads see the exact queue state the producers wrote.
    this.conn = buildRedisConnectionOptions(process.env);
    this.enabled = (config.get<string>('PROCESSING_RECONCILER_ENABLED') ?? 'true') !== 'false';
    this.intervalMs = Number(config.get<string>('PROCESSING_RECONCILER_INTERVAL_MS') ?? 30_000);
    this.staleRunningMs = Number(
      config.get<string>('PROCESSING_RECONCILER_STALE_RUNNING_MS') ?? 300_000,
    );
    this.staleUploadingMs = Number(
      config.get<string>('PROCESSING_RECONCILER_STALE_UPLOADING_MS') ?? 3_600_000,
    );
    this.maxRecoveries = Number(config.get<string>('PROCESSING_RECONCILER_MAX_RECOVERIES') ?? 5);
    this.batchSize = Number(config.get<string>('PROCESSING_RECONCILER_BATCH_SIZE') ?? 500);
    // Hold the leader lock a little longer than a tick so an overrun doesn't
    // hand the lock to a second instance mid-sweep.
    this.lockTtlMs = this.intervalMs * 3;
  }

  onModuleInit(): void {
    if (!this.enabled) {
      this.logger.log('reconciler disabled (PROCESSING_RECONCILER_ENABLED=false)');
      return;
    }
    // Startup pass: run one tick immediately so recovery after a deploy /
    // Redis restart / Sentinel failover doesn't wait a full interval. Same
    // leader-locked, idempotent path as the periodic tick — safe on every
    // instance and a no-op if another instance already holds the lock.
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.running) return; // never overlap on a single instance
    this.running = true;
    try {
      const summary = await this.runOnce();
      if (
        !summary.skipped &&
        (summary.requeued || summary.recoveredRunning || summary.gaveUp || summary.failedUploading)
      ) {
        this.logger.log(`reconcile ${JSON.stringify(summary)}`);
      }
    } catch (err) {
      this.logger.error(
        `reconcile tick failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * One reconciliation pass. Public for tests and a future manual trigger.
   * Acquires the leader lock; if another instance holds it, returns skipped.
   */
  async runOnce(): Promise<ReconcileSummary> {
    const summary: ReconcileSummary = {
      skipped: false,
      scanned: 0,
      healthy: 0,
      requeued: 0,
      recoveredRunning: 0,
      gaveUp: 0,
      failedUploading: 0,
    };

    const lock = await this.acquireLock().catch(() => null);
    if (!lock) {
      summary.skipped = true;
      return summary;
    }
    try {
      await this.reconcileJobs(summary);
      await this.reconcileStaleUploading(summary);
    } finally {
      await this.releaseLock(lock).catch(() => {});
    }
    return summary;
  }

  private async reconcileJobs(summary: ReconcileSummary): Promise<void> {
    const rows = (await this.prisma.processingJob.findMany({
      where: { status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'asc' },
      take: this.batchSize,
      select: {
        id: true,
        modelVersionId: true,
        type: true,
        status: true,
        jobId: true,
        attempts: true,
        startedAt: true,
        lastHeartbeatAt: true,
        metadata: true,
      },
    })) as SweepRow[];
    summary.scanned = rows.length;

    for (const row of rows) {
      const lane = resolveReconcileLane(row);
      const jobId = row.jobId ?? processingQueueJobId(row.type, row.modelVersionId);

      if (await this.hasLiveBullJob(lane.queueName, jobId)) {
        summary.healthy += 1;
        continue;
      }

      if (row.status === 'QUEUED') {
        await this.reEnqueue(lane, row, jobId, 'reconciler_requeued_lost_queued');
        summary.requeued += 1;
        continue;
      }

      // RUNNING with no live BullMQ job. Give a still-alive-but-slow worker
      // grace via the heartbeat before declaring it dead.
      if (this.heartbeatAgeMs(row) < this.staleRunningMs) {
        summary.healthy += 1;
        continue;
      }
      if (row.attempts >= this.maxRecoveries) {
        await this.giveUp(row);
        summary.gaveUp += 1;
      } else {
        await this.reEnqueue(lane, row, jobId, 'reconciler_recovered_stale_running');
        summary.recoveredRunning += 1;
      }
    }
  }

  private async reconcileStaleUploading(summary: ReconcileSummary): Promise<void> {
    const cutoff = new Date(Date.now() - this.staleUploadingMs);
    const stuck = await this.prisma.modelVersion.findMany({
      where: { status: 'UPLOADING', updatedAt: { lt: cutoff } },
      select: { id: true, projectId: true },
      take: this.batchSize,
    });
    for (const v of stuck) {
      const message = 'Upload never completed (stale UPLOADING reclaimed by reconciler).';
      await this.prisma.modelVersion.update({
        where: { id: v.id },
        data: { status: 'FAILED', errorMessage: message },
      });
      await recordProcessingEvent(this.prisma, {
        modelVersionId: v.id,
        projectId: v.projectId,
        eventType: 'failed',
        workerName: 'reconciler',
        step: 'upload',
        status: 'FAILED',
        errorCode: 'stale_uploading',
        errorMessage: message,
      });
      summary.failedUploading += 1;
    }
  }

  /**
   * Is there a live BullMQ job for this id? A job in a terminal/unknown BullMQ
   * state while our DB row is still active is drift — we remove the stale job
   * so the subsequent re-add actually re-runs (the deterministic id would
   * otherwise dedupe against the leftover terminal job).
   */
  private async hasLiveBullJob(queueName: string, jobId: string): Promise<boolean> {
    const queue = getQueue(this.conn, queueName);
    const job = await queue.getJob(jobId);
    if (!job) return false;
    const state = await job.getState();
    if (LIVE_BULL_STATES.has(state)) return true;
    await job.remove().catch(() => {});
    return false;
  }

  private async reEnqueue(
    lane: ReconcileLane,
    row: SweepRow,
    jobId: string,
    eventCode: string,
  ): Promise<void> {
    try {
      await this.prisma.processingJob.update({
        where: { id: row.id },
        data: { status: 'QUEUED', jobId, errorMessage: null },
      });
    } catch (err) {
      // Another active row already owns this deterministic id — leave it to win.
      if (isUniqueViolation(err)) return;
      throw err;
    }
    await getQueue(this.conn, lane.queueName).add(
      lane.jobName,
      {
        modelVersionId: row.modelVersionId,
        processingJobId: row.id,
      } satisfies ProcessingQueueJobData,
      {
        jobId,
        attempts: lane.attempts,
        backoff: { type: 'exponential', delay: lane.backoffDelayMs },
        removeOnComplete: 200,
        removeOnFail: 500,
      },
    );
    await recordProcessingEvent(this.prisma, {
      processingJobId: row.id,
      modelVersionId: row.modelVersionId,
      eventType: 'reconciled',
      workerName: 'reconciler',
      queueName: lane.queueName,
      bullmqJobId: jobId,
      step: lane.jobName,
      attempt: row.attempts,
      status: 'QUEUED',
      errorCode: eventCode,
    });
  }

  private async giveUp(row: SweepRow): Promise<void> {
    const message = `Stuck job recovered ${row.attempts} time(s) without completing; needs operator attention.`;
    const mv = await this.prisma.modelVersion.findUnique({
      where: { id: row.modelVersionId },
      select: { metadata: true },
    });
    const metadata = {
      ...(isRecord(mv?.metadata) ? (mv!.metadata as Record<string, unknown>) : {}),
      requiresAttention: true,
      requiresAttentionReason: 'reconciler_max_recoveries',
    };
    await this.prisma.$transaction([
      this.prisma.processingJob.update({
        where: { id: row.id },
        data: {
          status: 'REQUIRES_ATTENTION',
          finishedAt: new Date(),
          errorMessage: message,
          jobId: null,
        },
      }),
      this.prisma.modelVersion.update({
        where: { id: row.modelVersionId },
        data: { status: 'FAILED', errorMessage: message, metadata: metadata as never },
      }),
    ]);
    await recordProcessingEvent(this.prisma, {
      processingJobId: row.id,
      modelVersionId: row.modelVersionId,
      eventType: 'requires_attention',
      workerName: 'reconciler',
      step: 'reconcile',
      attempt: row.attempts,
      status: 'REQUIRES_ATTENTION',
      errorCode: 'reconciler_max_recoveries',
      errorMessage: message,
    });
  }

  /** Age of the liveness signal — heartbeat, else start time, else +∞. */
  private heartbeatAgeMs(row: SweepRow): number {
    const stamp = row.lastHeartbeatAt ?? row.startedAt;
    if (!stamp) return Number.POSITIVE_INFINITY;
    return Date.now() - stamp.getTime();
  }

  private async acquireLock(): Promise<string | null> {
    const client = await this.redisClient();
    const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const ok = await client.set(ReconcilerService.LOCK_KEY, token, 'PX', this.lockTtlMs, 'NX');
    return ok === 'OK' ? token : null;
  }

  private async releaseLock(token: string): Promise<void> {
    const client = await this.redisClient();
    // Compare-and-delete so we never drop a lock another instance now owns.
    await client.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      ReconcilerService.LOCK_KEY,
      token,
    );
  }

  private async redisClient(): Promise<ReconcilerRedis> {
    const queue = getQueue(this.conn, ALL_QUEUE_NAMES[0]!);
    const client = await (queue as unknown as { client: Promise<ReconcilerRedis> }).client;
    if (!client) throw new Error('Redis client unavailable');
    return client;
  }
}

type ReconcilerRedis = {
  set(
    key: string,
    value: string,
    mode: 'PX',
    ttlMs: number,
    condition: 'NX',
  ): Promise<string | null>;
  eval(script: string, numKeys: number, ...args: string[]): Promise<unknown>;
};

function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
