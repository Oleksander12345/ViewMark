import { processingContextFor, recordProcessingEvent, type PrismaClient } from '@viewmark/db';
import { logCorrelation, structuredLog } from '@viewmark/observability';
import type { Job } from 'bullmq';
import { expect, it, vi } from 'vitest';

import type { ModelProcessingJobData } from '../src/jobs/process-model';
import { observeWorkerJob } from '../src/observability';

it('restores the queued operation for each worker and its database audit write', async () => {
  const operations = ['first', 'second'].map((id) => ({
    id,
    ...processingContextFor(id, 'actor-' + id),
  }));
  const create = vi.fn();
  const prisma = { processingJobEvent: { create } } as unknown as PrismaClient;
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});

  try {
    await Promise.all(
      operations.map(({ id, process_id, actor_id }) =>
        observeWorkerJob(
          {
            data: { modelVersionId: id, processId: process_id, actorCorrelationId: actor_id },
            timestamp: Date.now(),
          } as Job<ModelProcessingJobData>,
          'test-queue',
          async () => {
            await new Promise<void>((resolve) => setImmediate(resolve));
            structuredLog('worker.test.running', {});
            await recordProcessingEvent(prisma, { modelVersionId: id, eventType: 'ready' });
            return { status: 'READY', processedKey: id };
          },
        ),
      ),
    );

    for (const { id, process_id, actor_id } of operations) {
      expect(create).toHaveBeenCalledWith({
        data: expect.objectContaining({ modelVersionId: id, metadata: { process_id, actor_id } }),
      });
      const correlated = output.mock.calls
        .map(([line]) => JSON.parse(String(line)))
        .filter((row) => row.process_id === process_id);
      expect(correlated.map((row) => row.event)).toEqual([
        'worker.test.running',
        'db.processing_event.create',
        'worker.job.finished',
      ]);
      expect(correlated.every((row) => row.actor_id === actor_id)).toBe(true);
    }
    expect(logCorrelation.getStore()).toBeUndefined();
  } finally {
    output.mockRestore();
  }
});
