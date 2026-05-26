import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ModelSourceFormat, ProcessingJobType } from '@viewmark/shared';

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

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.conn = {
      host: config.get<string>('REDIS_HOST') ?? 'localhost',
      port: Number(config.get<string>('REDIS_PORT') ?? 6379),
      password: config.get<string>('REDIS_PASSWORD') || undefined,
    };
  }

  async enqueueForModelVersion(
    modelVersionId: string,
    sourceFormat: ModelSourceFormat,
  ): Promise<{ processingJobId: string; queueJobId: string; type: ProcessingJobType }> {
    const type: ProcessingJobType =
      sourceFormat === 'MAX' ? 'MAX_CONVERSION' : 'MODEL_PROCESSING';

    const job = await this.prisma.processingJob.create({
      data: { modelVersionId, status: 'QUEUED', type },
    });

    let queueJobId: string;
    if (type === 'MAX_CONVERSION') {
      const queueJob = await getMaxConversionQueue(this.conn).add(
        JOB_NAMES.CONVERT_MAX,
        { modelVersionId, processingJobId: job.id } satisfies MaxConversionJobData,
        {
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
