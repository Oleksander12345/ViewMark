import { beforeEach, describe, expect, it, vi } from 'vitest';

const redisMock = vi.hoisted(() => ({
  set: vi.fn(async () => 'OK' as string | null),
  eval: vi.fn(async () => 1),
}));

const queueMock = vi.hoisted(() => ({
  getJob: vi.fn(async () => undefined as unknown),
  add: vi.fn(async () => ({})),
  client: Promise.resolve(redisMock),
}));

vi.mock('../src/common/queue', () => ({ getQueue: vi.fn(() => queueMock) }));

import { ReconcilerService } from '../src/modules/processing/reconciler.service';

type Job = {
  id: string;
  modelVersionId: string;
  type: 'MODEL_PROCESSING' | 'MAX_CONVERSION' | 'DCC_CONVERSION';
  status: 'QUEUED' | 'RUNNING';
  jobId: string | null;
  attempts: number;
  startedAt: Date | null;
  lastHeartbeatAt: Date | null;
};

function makeConfig(overrides: Record<string, string> = {}) {
  const values: Record<string, string> = {
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
    PROCESSING_RECONCILER_INTERVAL_MS: '1000',
    PROCESSING_RECONCILER_STALE_RUNNING_MS: '1000',
    PROCESSING_RECONCILER_STALE_UPLOADING_MS: '1000',
    PROCESSING_RECONCILER_MAX_RECOVERIES: '2',
    PROCESSING_RECONCILER_BATCH_SIZE: '500',
    ...overrides,
  };
  return { get: vi.fn((k: string) => values[k]) };
}

function makePrisma(jobs: Job[], staleUploads: Array<{ id: string; projectId: string }> = []) {
  return {
    processingJob: {
      findMany: vi.fn(async () => jobs),
      update: vi.fn(async (a: unknown) => a),
    },
    modelVersion: {
      findMany: vi.fn(async () => staleUploads),
      findUnique: vi.fn(async () => ({ metadata: null })),
      update: vi.fn(async (a: unknown) => a),
    },
    $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
  };
}

const baseJob: Job = {
  id: 'pj1',
  modelVersionId: 'mv1',
  type: 'MODEL_PROCESSING',
  status: 'QUEUED',
  jobId: 'model-processing-mv1',
  attempts: 0,
  startedAt: new Date(),
  lastHeartbeatAt: new Date(),
};

describe('ReconcilerService', () => {
  beforeEach(() => {
    queueMock.getJob.mockReset();
    queueMock.add.mockReset();
    queueMock.add.mockResolvedValue({});
    redisMock.set.mockReset();
    redisMock.set.mockResolvedValue('OK');
    redisMock.eval.mockReset();
  });

  it('skips the pass when the leader lock is held by another instance', async () => {
    redisMock.set.mockResolvedValueOnce(null);
    const prisma = makePrisma([{ ...baseJob }]);
    const svc = new ReconcilerService(prisma as never, makeConfig() as never);

    const summary = await svc.runOnce();

    expect(summary.skipped).toBe(true);
    expect(prisma.processingJob.findMany).not.toHaveBeenCalled();
  });

  it('re-enqueues a QUEUED job whose BullMQ job is gone', async () => {
    queueMock.getJob.mockResolvedValue(undefined);
    const prisma = makePrisma([{ ...baseJob, status: 'QUEUED' }]);
    const svc = new ReconcilerService(prisma as never, makeConfig() as never);

    const summary = await svc.runOnce();

    expect(summary.requeued).toBe(1);
    expect(queueMock.add).toHaveBeenCalledOnce();
    expect(prisma.processingJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'QUEUED' }) }),
    );
  });

  it('leaves a healthy job (live BullMQ job) untouched', async () => {
    queueMock.getJob.mockResolvedValue({ getState: async () => 'active', remove: async () => {} });
    const prisma = makePrisma([{ ...baseJob, status: 'RUNNING' }]);
    const svc = new ReconcilerService(prisma as never, makeConfig() as never);

    const summary = await svc.runOnce();

    expect(summary.healthy).toBe(1);
    expect(queueMock.add).not.toHaveBeenCalled();
  });

  it('recovers a stale RUNNING job within the recovery budget', async () => {
    queueMock.getJob.mockResolvedValue(undefined);
    const prisma = makePrisma([
      {
        ...baseJob,
        status: 'RUNNING',
        attempts: 1,
        lastHeartbeatAt: new Date(Date.now() - 60_000),
      },
    ]);
    const svc = new ReconcilerService(prisma as never, makeConfig() as never);

    const summary = await svc.runOnce();

    expect(summary.recoveredRunning).toBe(1);
    expect(queueMock.add).toHaveBeenCalledOnce();
  });

  it('marks a stuck RUNNING job REQUIRES_ATTENTION once the budget is spent', async () => {
    queueMock.getJob.mockResolvedValue(undefined);
    const prisma = makePrisma([
      {
        ...baseJob,
        status: 'RUNNING',
        attempts: 2, // == maxRecoveries
        lastHeartbeatAt: new Date(Date.now() - 60_000),
      },
    ]);
    const svc = new ReconcilerService(prisma as never, makeConfig() as never);

    const summary = await svc.runOnce();

    expect(summary.gaveUp).toBe(1);
    expect(queueMock.add).not.toHaveBeenCalled();
    expect(prisma.processingJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'REQUIRES_ATTENTION' }) }),
    );
    expect(prisma.modelVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    );
  });

  it('does not declare a RUNNING job dead while its heartbeat is fresh', async () => {
    queueMock.getJob.mockResolvedValue(undefined);
    const prisma = makePrisma([
      { ...baseJob, status: 'RUNNING', attempts: 1, lastHeartbeatAt: new Date() },
    ]);
    const svc = new ReconcilerService(prisma as never, makeConfig() as never);

    const summary = await svc.runOnce();

    expect(summary.healthy).toBe(1);
    expect(summary.recoveredRunning).toBe(0);
    expect(queueMock.add).not.toHaveBeenCalled();
  });

  it('reclaims uploads abandoned in UPLOADING', async () => {
    queueMock.getJob.mockResolvedValue(undefined);
    const prisma = makePrisma([], [{ id: 'mvStale', projectId: 'p1' }]);
    const svc = new ReconcilerService(prisma as never, makeConfig() as never);

    const summary = await svc.runOnce();

    expect(summary.failedUploading).toBe(1);
    expect(prisma.modelVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'mvStale' },
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });
});
