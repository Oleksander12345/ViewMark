import { createAiSummaryProvider } from '@viewmark/ai-summary';
import { prisma, startProcessingHeartbeat } from '@viewmark/db';
import { startTelemetry, stopTelemetry } from '@viewmark/observability';
import {
  buildRedisConnectionOptions,
  describeRedisConnection,
  type RedisConnectionOptions,
} from '@viewmark/shared';
import { Worker, type Job } from 'bullmq';
import { createStorageFromEnv } from '@viewmark/storage';
import { resolve } from 'node:path';

import {
  processModelJob,
  type ModelProcessingJobData,
  type ProcessModelLane,
  type ProcessModelResult,
} from './jobs/process-model';
import { observeWorkerJob, startWorkerMetrics } from './observability';

export type StartWorkerOptions = {
  /** BullMQ queue to consume. */
  queueName: string;
  /** Lane identity passed to processModelJob (normal hands heavy jobs off; heavy processes inline). */
  lane: ProcessModelLane;
  concurrency: number;
  workerName: string;
  /** Log tag. */
  tag: string;
  /**
   * Producer used by the NORMAL lane to hand a heavy job to the heavy queue.
   * Omitted on the heavy worker (it processes inline and never re-hands-off).
   */
  enqueueToHeavyLane?: (data: ModelProcessingJobData) => Promise<void>;
};

/**
 * Worker Redis connection — standalone or Sentinel, from the shared factory.
 * Used by both the worker itself and the heavy-lane producer in main.ts so the
 * two never drift.
 */
export function redisConnection(): RedisConnectionOptions {
  return buildRedisConnectionOptions(process.env);
}

function buildStorage(): ReturnType<typeof createStorageFromEnv> {
  return createStorageFromEnv({
    STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    LOCAL_STORAGE_DIR: process.env.LOCAL_STORAGE_DIR
      ? resolve(process.env.LOCAL_STORAGE_DIR)
      : undefined,
    LOCAL_STORAGE_PUBLIC_URL: process.env.LOCAL_STORAGE_PUBLIC_URL,
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_REGION: process.env.S3_REGION,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
    S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL,
  });
}

/**
 * Start a model-processing BullMQ worker. Shared by the normal worker
 * (`main.ts`, concurrency N, hands heavy jobs off) and the heavy worker
 * (`heavy-main.ts`, concurrency 1, runs External Merge inline). Keeping one
 * factory means the two lanes can't drift in storage/heartbeat/lock behavior.
 */
export function startModelProcessingWorker(
  opts: StartWorkerOptions,
): Worker<ModelProcessingJobData> {
  startTelemetry('viewmark-worker');
  const metrics = startWorkerMetrics();
  const storage = buildStorage();
  const aiSummary = createAiSummaryProvider(process.env);

  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      tag: opts.tag,
      event: 'ai-summary.provider',
      enabled: aiSummary.enabled,
      model: aiSummary.model,
      ...(aiSummary.disabledReason ? { disabledReason: aiSummary.disabledReason } : {}),
    }),
  );

  const heartbeatMs = Number(process.env.PROCESSING_HEARTBEAT_INTERVAL_MS ?? 30_000);

  const worker = new Worker<ModelProcessingJobData, ProcessModelResult>(
    opts.queueName,
    async (job: Job<ModelProcessingJobData>) =>
      observeWorkerJob(job, opts.queueName, async () => {
        const heartbeat = startProcessingHeartbeat(prisma, job.data.processingJobId, heartbeatMs);
        try {
          return await processModelJob({
            job,
            prisma,
            storage,
            aiSummary,
            lane: opts.lane,
            enqueueToHeavyLane: opts.enqueueToHeavyLane,
          });
        } finally {
          heartbeat.stop();
        }
      }),
    {
      connection: redisConnection(),
      concurrency: opts.concurrency,
      // Heavy GLB optimize can run for minutes; hold the lock past the worst case
      // so BullMQ never flags it "stalled" and re-runs it in parallel with itself.
      lockDuration: 15 * 60 * 1000,
    },
  );

  worker.on('completed', (job, result) => {
    // The BullMQ job resolved, but the domain outcome may be HANDED_OFF (routed
    // to the heavy lane) or REQUIRES_ATTENTION — don't mislabel those COMPLETED.
    const outcome = result?.status;
    const status = outcome && outcome !== 'READY' ? outcome : 'COMPLETED';

    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        tag: opts.tag,
        event: status === 'COMPLETED' ? 'job.completed' : 'job.settled',
        workerName: opts.workerName,
        queueName: opts.queueName,
        bullmqJobId: job.id ? String(job.id) : null,
        processingJobId: job.data.processingJobId,
        modelVersionId: job.data.modelVersionId,
        attempt: job.attemptsMade,
        status,
      }),
    );
  });

  worker.on('failed', (job, err) => {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        tag: opts.tag,
        event: 'job.failed',
        workerName: opts.workerName,
        queueName: opts.queueName,
        bullmqJobId: job?.id ? String(job.id) : null,
        processingJobId: job?.data.processingJobId,
        modelVersionId: job?.data.modelVersionId,
        attempt: job?.attemptsMade,
        status: 'FAILED',
        errorMessage: err.message,
      }),
    );
  });

  console.log(
    `[${opts.tag}] started on "${opts.queueName}" (concurrency ${opts.concurrency}) redis=${describeRedisConnection(process.env)}`,
  );

  const shutdown = async () => {
    console.log(`[${opts.tag}] shutting down...`);
    await worker.close();
    metrics?.close();
    await stopTelemetry();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return worker;
}
