import 'dotenv/config';

import { createAiSummaryProvider } from '@viewmark/ai-summary';
import { Worker, type Job } from 'bullmq';
import { prisma } from '@viewmark/db';
import { QUEUE_NAMES } from '@viewmark/shared';
import { createStorageFromEnv } from '@viewmark/storage';
import { resolve } from 'node:path';

import { processModelJob, type ModelProcessingJobData } from './jobs/process-model';

const MODEL_PROCESSING_QUEUE = QUEUE_NAMES.MODEL_PROCESSING;

async function main(): Promise<void> {
  const storage = createStorageFromEnv({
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

  // Provider is constructed once at startup. Noop when ANTHROPIC_API_KEY is
  // missing or AI_SUMMARY_DISABLED=true — see ai-summary/anthropic-provider.ts.
  const aiSummary = createAiSummaryProvider(process.env);
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      tag: 'worker',
      event: 'ai-summary.provider',
      enabled: aiSummary.enabled,
      model: aiSummary.model,
      ...(aiSummary.disabledReason ? { disabledReason: aiSummary.disabledReason } : {}),
    }),
  );

  const worker = new Worker<ModelProcessingJobData>(
    MODEL_PROCESSING_QUEUE,
    async (job: Job<ModelProcessingJobData>) => {
      return processModelJob({ job, prisma, storage, aiSummary });
    },
    {
      connection: {
        host: process.env.REDIS_HOST ?? 'localhost',
        port: Number(process.env.REDIS_PORT ?? 6379),
        password: process.env.REDIS_PASSWORD || undefined,
      },
      concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
      // Optimizing a multi-hundred-MB GLB (decimation + chunk upload) can run
      // for minutes and, under memory pressure, starve the lock-renewal timer.
      // The default 30s lock then marks the job "stalled" and re-runs it,
      // looping forever on big scenes. Hold the lock well past the worst case.
      lockDuration: 15 * 60 * 1000,
    },
  );

  worker.on('completed', (job) => {
    // eslint-disable-next-line no-console
    console.log(`[worker] job ${job.id} completed`);
  });

  worker.on('failed', (job, err) => {
    // eslint-disable-next-line no-console
    console.error(`[worker] job ${job?.id} failed:`, err);
  });

  // eslint-disable-next-line no-console
  console.log('[worker] started, waiting for jobs...');

  const shutdown = async () => {
    // eslint-disable-next-line no-console
    console.log('[worker] shutting down...');
    await worker.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
