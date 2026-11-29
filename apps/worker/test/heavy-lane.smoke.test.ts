import {
  JOB_NAMES,
  JOB_TYPE_ROUTES,
  MODEL_PROCESSING_HEAVY_QUEUE,
  processingQueueJobId,
} from '@viewmark/shared';
import { Queue, Worker } from 'bullmq';
import { afterEach, describe, expect, it } from 'vitest';

import type { ModelProcessingJobData } from '../src/jobs/process-model';

/**
 * Local smoke test for the C3 heavy lane round-trip (Phase 8).
 *
 * Mirrors the normal worker's hand-off producer (main.ts): enqueue to
 * `model-processing-heavy` with the deterministic jobId, and assert a
 * concurrency-1 worker on that queue consumes it. Isolated under a unique
 * BullMQ `prefix` so it never collides with a real running worker, and skipped
 * cleanly when Redis is unreachable (CI without infra).
 *
 * It does NOT run processModelJob (no DB/storage/optimizer) — it validates the
 * lane plumbing (producer → heavy queue → single-concurrency consumer). The
 * routing/hand-off DECISION is covered by the shared/api unit tests.
 */
const connection = {
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number(process.env.REDIS_PORT ?? 6379),
  password: process.env.REDIS_PASSWORD || undefined,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  retryStrategy: () => null,
} as const;

async function redisUp(): Promise<boolean> {
  const probe = new Queue('vmtest-probe', { connection, prefix: `vmtest-${Date.now()}-probe` });
  try {
    const client = await probe.client;
    await Promise.race([
      client.ping(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('redis ping timeout')), 1500)),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    await probe.close().catch(() => {});
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c().catch(() => {});
});

describe('heavy lane round-trip (requires Redis)', () => {
  it('hands a job to model-processing-heavy and a concurrency-1 worker consumes it', async (ctx) => {
    if (!(await redisUp())) {
      if (process.env.CI === 'true') throw new Error('CI requires the isolated Redis service');
      ctx.skip();
      return;
    }

    const prefix = `vmtest-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const route = JOB_TYPE_ROUTES.MODEL_PROCESSING;
    const queue = new Queue<ModelProcessingJobData>(MODEL_PROCESSING_HEAVY_QUEUE, {
      connection,
      prefix,
    });

    const received: Array<{
      id: string | undefined;
      data: ModelProcessingJobData;
      concurrency: number;
    }> = [];
    const worker = new Worker<ModelProcessingJobData>(
      MODEL_PROCESSING_HEAVY_QUEUE,
      async (job) => {
        received.push({ id: job.id, data: job.data, concurrency: 1 });
        return { ok: true };
      },
      { connection, prefix, concurrency: 1 },
    );
    cleanups.push(async () => {
      await worker.close();
      await queue.obliterate({ force: true }).catch(() => {});
      await queue.close();
    });

    const done = new Promise<void>((resolve) => worker.on('completed', () => resolve()));

    // Mirror main.ts makeHeavyLaneProducer().
    const data: ModelProcessingJobData = {
      modelVersionId: 'mv-smoke',
      processingJobId: 'pj-smoke',
    };
    await queue.add(JOB_NAMES.PROCESS_MODEL, data, {
      jobId: processingQueueJobId('MODEL_PROCESSING', data.modelVersionId),
      attempts: route.attempts,
      backoff: { type: 'exponential', delay: route.backoffDelayMs },
      removeOnComplete: true,
      removeOnFail: true,
    });

    await Promise.race([
      done,
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error('heavy worker did not consume in time')), 10_000),
      ),
    ]);

    expect(received).toHaveLength(1);
    expect(received[0]!.data.modelVersionId).toBe('mv-smoke');
    // The handed-off job carries the deterministic id on the heavy queue.
    expect(received[0]!.id).toBe('model-processing-mv-smoke');
  }, 20_000);
});
