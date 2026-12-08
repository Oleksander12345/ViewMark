import 'dotenv/config';

import { captureTraceContext } from '@viewmark/observability';
import { Queue } from 'bullmq';
import {
  JOB_NAMES,
  JOB_TYPE_ROUTES,
  MODEL_PROCESSING_HEAVY_QUEUE,
  QUEUE_NAMES,
  processingQueueJobId,
} from '@viewmark/shared';

import type { ModelProcessingJobData } from './jobs/process-model';
import { redisConnection, startModelProcessingWorker } from './run-worker';

// Producer the NORMAL worker uses to hand a heavy (external-merge) job off to
// the dedicated heavy lane. The heavy job keeps the deterministic id so it is
// idempotent and the C1 reconciler can re-enqueue it onto this same queue.
function makeHeavyLaneProducer(): (data: ModelProcessingJobData) => Promise<void> {
  const route = JOB_TYPE_ROUTES.MODEL_PROCESSING;
  const heavyQueue = new Queue<ModelProcessingJobData>(MODEL_PROCESSING_HEAVY_QUEUE, {
    connection: redisConnection(),
  });
  return async (data) => {
    await heavyQueue.add(
      JOB_NAMES.PROCESS_MODEL,
      { ...data, traceContext: captureTraceContext() ?? data.traceContext },
      {
        jobId: processingQueueJobId('MODEL_PROCESSING', data.modelVersionId),
        attempts: route.attempts,
        backoff: { type: 'exponential', delay: route.backoffDelayMs },
        removeOnComplete: 200,
        removeOnFail: 500,
      },
    );
  };
}

startModelProcessingWorker({
  queueName: QUEUE_NAMES.MODEL_PROCESSING,
  lane: 'normal',
  concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
  workerName: 'model-processing-worker',
  tag: 'worker',
  enqueueToHeavyLane: makeHeavyLaneProducer(),
});
