import type { PrismaClient } from '@viewmark/db';
import { JOB_TYPE_ROUTES } from '@viewmark/shared';
import { Queue } from 'bullmq';

import type { ConversionJobData } from './types';

/**
 * Producer for the model-processing queue. After ANY converter produces a
 * GLB, the version re-enters the same pipeline native GLB uploads use
 * (optimize → scene package → analyze → READY) — converters never finalize
 * a version themselves.
 */
export type QueueConnection = { host: string; port: number; password?: string };

/** Read the worker's Redis connection from env (same knobs as every worker). */
export function queueConnectionFromEnv(env: NodeJS.ProcessEnv): QueueConnection {
  return {
    host: env.REDIS_HOST ?? 'localhost',
    port: Number(env.REDIS_PORT ?? 6379),
    password: env.REDIS_PASSWORD || undefined,
  };
}

let _queue: Queue<ConversionJobData> | undefined;

function modelProcessingQueue(conn: QueueConnection): Queue<ConversionJobData> {
  if (!_queue) {
    const route = JOB_TYPE_ROUTES.MODEL_PROCESSING;
    _queue = new Queue<ConversionJobData>(route.queue, { connection: conn });
  }
  return _queue;
}

/**
 * Create a MODEL_PROCESSING ProcessingJob row + enqueue it. Uses the row's
 * cuid as the BullMQ job id (globally unique + stable, mirroring the API
 * producer — survives a Redis wipe without jobId collisions).
 */
export async function enqueueModelProcessing(
  prisma: PrismaClient,
  conn: QueueConnection,
  modelVersionId: string,
): Promise<string> {
  const route = JOB_TYPE_ROUTES.MODEL_PROCESSING;
  const job = await prisma.processingJob.create({
    data: { modelVersionId, status: 'QUEUED', type: route.jobType },
  });
  const queueJob = await modelProcessingQueue(conn).add(
    route.jobName,
    { modelVersionId, processingJobId: job.id },
    {
      jobId: job.id,
      attempts: route.attempts,
      backoff: { type: 'exponential', delay: route.backoffDelayMs },
      removeOnComplete: 200,
      removeOnFail: 500,
    },
  );
  await prisma.processingJob.update({
    where: { id: job.id },
    data: { jobId: String(queueJob.id) },
  });
  return job.id;
}
