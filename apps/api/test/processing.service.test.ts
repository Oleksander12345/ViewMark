import { HttpException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const queueState = vi.hoisted(() => ({
  getJobCounts: vi.fn(),
  add: vi.fn(),
}));

vi.mock('../src/common/queue', () => ({
  getQueue: vi.fn(() => queueState),
}));

import { ProcessingService } from '../src/modules/processing/processing.service';

function makeService() {
  const createdJob = { id: 'pj_1' };
  const updates: Array<Record<string, unknown>> = [];
  const prisma = {
    processingJob: {
      findFirst: vi.fn(async () => null as null | Record<string, unknown>),
      findUnique: vi.fn(async () => null as null | Record<string, unknown>),
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async () => createdJob),
      update: vi.fn(async (args: Record<string, unknown>) => {
        updates.push(args);
        return { ...createdJob, ...(args as { data?: object }).data };
      }),
    },
    modelVersion: {
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  };
  const config = {
    get: vi.fn((key: string) => {
      const values: Record<string, string> = {
        REDIS_HOST: 'localhost',
        REDIS_PORT: '6379',
        PROCESSING_QUEUE_HIGH_WATER: '12',
        PROCESSING_QUEUE_LOW_WATER: '6',
      };
      return values[key];
    }),
  };
  return {
    service: new ProcessingService(prisma as never, config as never),
    prisma,
    updates,
  };
}

describe('ProcessingService backpressure and enqueue safety', () => {
  beforeEach(() => {
    queueState.getJobCounts.mockReset();
    queueState.add.mockReset();
  });

  it('does not fail-open when queue capacity cannot be read', async () => {
    queueState.getJobCounts.mockRejectedValue(new Error('redis down'));
    const { service } = makeService();

    await expect(service.assertCapacityAvailable()).rejects.toBeInstanceOf(HttpException);
  });

  it('marks the DB processing job failed when BullMQ add fails', async () => {
    queueState.add.mockRejectedValue(new Error('bullmq down'));
    const { service, prisma } = makeService();

    await expect(service.enqueueForModelVersion('mv_1', 'GLB')).rejects.toThrow(/bullmq down/);

    expect(prisma.processingJob.update).toHaveBeenCalledWith({
      where: { id: 'pj_1' },
      data: expect.objectContaining({
        status: 'FAILED',
        errorMessage: expect.stringMatching(/bullmq down/),
      }),
    });
    expect(prisma.modelVersion.updateMany).not.toHaveBeenCalled();
  });

  it('uses a BullMQ-safe custom job id for stable model-processing jobs', async () => {
    queueState.add.mockResolvedValue({ id: 'model-processing-mv_1' });
    const { service, prisma } = makeService();

    await service.enqueueForModelVersion('mv_1', 'GLB');

    expect(queueState.add).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ modelVersionId: 'mv_1' }),
      expect.objectContaining({
        jobId: 'model-processing-mv_1',
      }),
    );
    expect(prisma.modelVersion.updateMany).toHaveBeenCalledWith({
      where: { id: 'mv_1', status: 'UPLOADING' },
      data: { status: 'QUEUED' },
    });
  });

  it('uses a deterministic job id for conversion queues too', async () => {
    queueState.add.mockResolvedValue({ id: 'max-conversion-mv_2' });
    const { service } = makeService();

    await service.enqueueForModelVersion('mv_2', 'MAX');

    expect(queueState.add).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ modelVersionId: 'mv_2' }),
      expect.objectContaining({ jobId: 'max-conversion-mv_2' }),
    );
  });

  it('returns the existing active job without enqueuing a duplicate', async () => {
    const { service, prisma } = makeService();
    prisma.processingJob.findFirst.mockResolvedValueOnce({
      id: 'pj_existing',
      jobId: 'model-processing-mv_1',
    });

    const res = await service.enqueueForModelVersion('mv_1', 'GLB');

    expect(res.processingJobId).toBe('pj_existing');
    expect(prisma.processingJob.create).not.toHaveBeenCalled();
    expect(queueState.add).not.toHaveBeenCalled();
  });

  it('resolves a concurrent create race (P2002) to the winning row', async () => {
    const { service, prisma } = makeService();
    prisma.processingJob.create.mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002' }),
    );
    prisma.processingJob.findUnique.mockResolvedValueOnce({ id: 'pj_winner' });

    const res = await service.enqueueForModelVersion('mv_1', 'GLB');

    expect(res.processingJobId).toBe('pj_winner');
    expect(queueState.add).not.toHaveBeenCalled();
  });
});
