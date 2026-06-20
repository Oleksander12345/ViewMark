import 'dotenv/config';

import { prisma, startProcessingHeartbeat } from '@viewmark/db';
import { JOB_NAMES, QUEUE_NAMES } from '@viewmark/shared';
import { createStorageFromEnv } from '@viewmark/storage';
import { Worker, type Job } from 'bullmq';
import { resolve } from 'node:path';

import type { ConversionJobData } from '@viewmark/converter-core';

import { runDccConversionJob } from './job';

/**
 * Generic CLI-based DCC converter worker (FBX/OBJ/… → GLB), serving the
 * `dcc-conversion` queue. Stateless and Linux/Docker-friendly — this is the
 * unit of scaling for the future conversion farm. Unlike the MAX worker it
 * does NOT run analysis/AI inline: a converted version re-enters the
 * model-processing queue, which owns optimize → scene package → analyze.
 */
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

  const timeoutMs = Number(process.env.DCC_CONVERTER_TIMEOUT_MS ?? 10 * 60 * 1000);
  const heartbeatMs = Number(process.env.PROCESSING_HEARTBEAT_INTERVAL_MS ?? 30_000);

  const worker = new Worker<ConversionJobData>(
    QUEUE_NAMES.DCC_CONVERSION,
    async (job: Job<ConversionJobData>) => {
      if (job.name !== JOB_NAMES.CONVERT_DCC) {
        // Unknown job in this queue — ignore rather than crash.
        return { skipped: true, reason: `unknown job name: ${job.name}` };
      }
      const heartbeat = startProcessingHeartbeat(prisma, job.data.processingJobId, heartbeatMs);
      try {
        return await runDccConversionJob({ job, prisma, storage, env: process.env });
      } finally {
        heartbeat.stop();
      }
    },
    {
      connection: {
        host: process.env.REDIS_HOST ?? 'localhost',
        port: Number(process.env.REDIS_PORT ?? 6379),
        password: process.env.REDIS_PASSWORD || undefined,
      },
      concurrency: Number(process.env.DCC_CONVERTER_CONCURRENCY ?? 1),
      // Hold the lock past the conversion timeout so a long CLI run is never
      // flagged "stalled" and re-run in parallel with itself.
      lockDuration: timeoutMs + 5 * 60 * 1000,
    },
  );

  worker.on('completed', (job) => {
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        tag: 'dcc-converter',
        event: 'job.completed',
        workerName: 'dcc-converter-worker',
        queueName: QUEUE_NAMES.DCC_CONVERSION,
        bullmqJobId: job.id ? String(job.id) : null,
        processingJobId: job.data.processingJobId,
        modelVersionId: job.data.modelVersionId,
        attempt: job.attemptsMade,
        status: 'COMPLETED',
      }),
    );
  });
  worker.on('failed', (job, err) => {
    // eslint-disable-next-line no-console
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        tag: 'dcc-converter',
        event: 'job.failed',
        workerName: 'dcc-converter-worker',
        queueName: QUEUE_NAMES.DCC_CONVERSION,
        bullmqJobId: job?.id ? String(job.id) : null,
        processingJobId: job?.data.processingJobId,
        modelVersionId: job?.data.modelVersionId,
        attempt: job?.attemptsMade,
        status: 'FAILED',
        errorMessage: err.message,
      }),
    );
  });

  // eslint-disable-next-line no-console
  console.log(
    `[dcc-converter] started in mode="${process.env.DCC_CONVERTER_MODE ?? 'mock'}", waiting for jobs...`,
  );

  const shutdown = async () => {
    // eslint-disable-next-line no-console
    console.log('[dcc-converter] shutting down...');
    await worker.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
