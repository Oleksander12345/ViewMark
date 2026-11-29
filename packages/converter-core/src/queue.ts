import type { PrismaClient } from '@viewmark/db';
import {
  buildRedisConnectionOptions,
  JOB_TYPE_ROUTES,
  modelProcessingQueueJobId,
  type RedisConnectionOptions,
} from '@viewmark/shared';
import { Queue } from 'bullmq';

import type { ConversionJobData } from './types';

/**
 * Producer for the model-processing queue. After ANY converter produces a
 * GLB, the version re-enters the same pipeline native GLB uploads use
 * (optimize → scene package → analyze → READY) — converters never finalize
 * a version themselves.
 */
export type QueueConnection = RedisConnectionOptions;

/** Read the worker's Redis connection from env (standalone or Sentinel). */
export function queueConnectionFromEnv(env: NodeJS.ProcessEnv): QueueConnection {
  return buildRedisConnectionOptions(env);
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
  const queueJobId = modelProcessingQueueJobId(modelVersionId);
  const active = await prisma.processingJob.findFirst({
    where: {
      modelVersionId,
      type: route.jobType,
      status: { in: ['QUEUED', 'RUNNING'] },
    },
    orderBy: { createdAt: 'desc' },
  });
  if (active) return active.id;
  await prisma.processingJob.updateMany({
    where: {
      modelVersionId,
      type: route.jobType,
      jobId: queueJobId,
      status: { in: ['COMPLETED', 'FAILED', 'REQUIRES_ATTENTION'] },
    },
    data: { jobId: null },
  });
  // Create with the deterministic jobId so the @unique constraint guards
  // against a concurrent handoff (P2002 → return the winner's row).
  let job: { id: string };
  try {
    job = await prisma.processingJob.create({
      data: { modelVersionId, status: 'QUEUED', type: route.jobType, jobId: queueJobId },
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const existing = await prisma.processingJob.findUnique({ where: { jobId: queueJobId } });
      if (existing) return existing.id;
    }
    throw err;
  }
  try {
    await modelProcessingQueue(conn).add(
      route.jobName,
      { modelVersionId, processingJobId: job.id },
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
    await prisma.processingJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', finishedAt: new Date(), errorMessage: message, jobId: null },
    });
    throw err;
  }
  return job.id;
}

function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';
}
