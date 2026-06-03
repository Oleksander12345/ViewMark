import type { PrismaClient } from '@viewmark/db';
import { JOB_NAMES, QUEUE_NAMES } from '@viewmark/shared';
import { Queue } from 'bullmq';

/**
 * Producer for the model-processing queue. After a .max is converted to GLB,
 * the converter hands the version off to the SAME pipeline native GLB uploads
 * use (optimize → scene package → analyze → READY), instead of finalizing
 * here. This is what closes the gap where converted MAX models reached READY
 * with no scene package.
 */
export type QueueConnection = { host: string; port: number; password?: string };

type ModelProcessingJobData = { modelVersionId: string; processingJobId: string };

let _queue: Queue<ModelProcessingJobData> | undefined;

function modelProcessingQueue(conn: QueueConnection): Queue<ModelProcessingJobData> {
  if (!_queue) {
    _queue = new Queue<ModelProcessingJobData>(QUEUE_NAMES.MODEL_PROCESSING, { connection: conn });
  }
  return _queue;
}

/**
 * Create a MODEL_PROCESSING ProcessingJob row + enqueue it. Uses the row's cuid
 * as the BullMQ job id (globally unique + stable, mirroring the API producer).
 */
export async function enqueueModelProcessing(
  prisma: PrismaClient,
  conn: QueueConnection,
  modelVersionId: string,
): Promise<string> {
  const job = await prisma.processingJob.create({
    data: { modelVersionId, status: 'QUEUED', type: 'MODEL_PROCESSING' },
  });
  const queueJob = await modelProcessingQueue(conn).add(
    JOB_NAMES.PROCESS_MODEL,
    { modelVersionId, processingJobId: job.id },
    {
      jobId: job.id,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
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
