import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ProcessingCapacityDto } from '@viewmark/contracts';
import {
  computeQueueAccepting,
  DEFAULT_QUEUE_HIGH_WATER,
  DEFAULT_QUEUE_LOW_WATER,
  type ModelSourceFormat,
  type ProcessingJobType,
} from '@viewmark/shared';

import {
  getMaxConversionQueue,
  getModelProcessingQueue,
  JOB_NAMES,
  type MaxConversionJobData,
  type ModelProcessingJobData,
} from '../../common/queue';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Producer side of the model-processing flow. Consumers live in
 * apps/worker (model-processing) and apps/max-converter-worker (max-conversion).
 *
 * The route is decided by the model's sourceFormat:
 *   GLB / GLTF → model-processing queue, ProcessingJob.type = MODEL_PROCESSING
 *   MAX        → max-conversion queue,  ProcessingJob.type = MAX_CONVERSION
 */
@Injectable()
export class ProcessingService {
  private readonly conn: { host: string; port: number; password?: string };
  private readonly highWater: number;
  private readonly lowWater: number;
  /** Hysteresis state for the backpressure gate (in-memory, per API instance). */
  private accepting = true;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.conn = {
      host: config.get<string>('REDIS_HOST') ?? 'localhost',
      port: Number(config.get<string>('REDIS_PORT') ?? 6379),
      password: config.get<string>('REDIS_PASSWORD') || undefined,
    };
    this.highWater = Number(config.get<string>('PROCESSING_QUEUE_HIGH_WATER') ?? DEFAULT_QUEUE_HIGH_WATER);
    this.lowWater = Number(config.get<string>('PROCESSING_QUEUE_LOW_WATER') ?? DEFAULT_QUEUE_LOW_WATER);
  }

  /**
   * Snapshot of how backed-up the processing queues are, with a hysteresis
   * gate. `depth` = pending+active jobs across the conversion and processing
   * queues. When it crosses the high-water mark the gate closes (`accepting`
   * false) and only reopens once depth falls to the low-water mark.
   */
  async getCapacity(): Promise<ProcessingCapacityDto> {
    const states = ['waiting', 'active', 'delayed', 'prioritized'] as const;
    const sum = (c: Record<string, number>): number =>
      states.reduce((acc, s) => acc + (c[s] ?? 0), 0);
    let depth: number;
    try {
      const [maxCounts, modelCounts] = await Promise.all([
        getMaxConversionQueue(this.conn).getJobCounts(...states),
        getModelProcessingQueue(this.conn).getJobCounts(...states),
      ]);
      depth = sum(maxCounts) + sum(modelCounts);
    } catch {
      // If Redis is unreachable we fail OPEN (accept) rather than block uploads.
      return { accepting: true, depth: 0, highWater: this.highWater, lowWater: this.lowWater };
    }
    this.accepting = computeQueueAccepting(depth, this.accepting, this.highWater, this.lowWater);
    return { accepting: this.accepting, depth, highWater: this.highWater, lowWater: this.lowWater };
  }

  /**
   * Throw 429 when the queues are saturated, so `init` refuses to start a new
   * upload and the client pauses. The 1GB-class conversions are slow (~11 min,
   * concurrency 1), so an unbounded intake would pile up uploaded-but-stuck
   * files; this is the producer-side brake.
   */
  async assertCapacityAvailable(): Promise<void> {
    const cap = await this.getCapacity();
    if (!cap.accepting) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Processing queue is saturated (${cap.depth} jobs). Pause uploads and retry shortly.`,
          capacity: cap,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async enqueueForModelVersion(
    modelVersionId: string,
    sourceFormat: ModelSourceFormat,
  ): Promise<{ processingJobId: string; queueJobId: string; type: ProcessingJobType }> {
    const type: ProcessingJobType =
      sourceFormat === 'MAX' || sourceFormat === 'MAX_ARCHIVE'
        ? 'MAX_CONVERSION'
        : 'MODEL_PROCESSING';

    const job = await this.prisma.processingJob.create({
      data: { modelVersionId, status: 'QUEUED', type },
    });

    // Use the ProcessingJob's own cuid as the BullMQ job id. It's globally
    // unique and stable, so ProcessingJob.jobId (a UNIQUE column) can never
    // collide — even if Redis is wiped/reset and BullMQ's auto-increment id
    // counter restarts from 1 while old numeric ids still live in Postgres.
    // Bonus: makes the enqueue idempotent per ProcessingJob.
    let queueJobId: string;
    if (type === 'MAX_CONVERSION') {
      const queueJob = await getMaxConversionQueue(this.conn).add(
        JOB_NAMES.CONVERT_MAX,
        { modelVersionId, processingJobId: job.id } satisfies MaxConversionJobData,
        {
          jobId: job.id,
          attempts: 2, // conversions are heavy; fewer retries
          backoff: { type: 'exponential', delay: 15_000 },
          removeOnComplete: 200,
          removeOnFail: 500,
        },
      );
      queueJobId = String(queueJob.id);
    } else {
      const queueJob = await getModelProcessingQueue(this.conn).add(
        JOB_NAMES.PROCESS_MODEL,
        { modelVersionId, processingJobId: job.id } satisfies ModelProcessingJobData,
        {
          jobId: job.id,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: 200,
          removeOnFail: 500,
        },
      );
      queueJobId = String(queueJob.id);
    }

    await this.prisma.processingJob.update({
      where: { id: job.id },
      data: { jobId: queueJobId },
    });

    // Visible-to-user state: queued in BullMQ, not yet picked.
    await this.prisma.modelVersion.update({
      where: { id: modelVersionId },
      data: { status: 'QUEUED' },
    });

    return { processingJobId: job.id, queueJobId, type };
  }
}
