import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { convertMockJob } from '../src/converters/mock';

const queueState = vi.hoisted(() => ({
  calls: [] as string[],
}));

vi.mock('../src/queue', () => ({
  enqueueModelProcessing: vi.fn(async (_prisma: unknown, _conn: unknown, modelVersionId: string) => {
    queueState.calls.push(modelVersionId);
    return `model-processing-${modelVersionId}`;
  }),
}));

type ModelVersion = {
  id: string;
  projectId: string;
  sourceFormat: 'GLB' | 'GLTF' | 'MAX' | 'FBX' | 'OBJ';
  status:
    | 'UPLOADING'
    | 'QUEUED'
    | 'CONVERTING'
    | 'OPTIMIZING'
    | 'READY'
    | 'FAILED';
  originalKey: string;
  processedKey: string | null;
  originalSize: number;
  errorMessage: string | null;
  conversionProvider: string | null;
  conversionStartedAt: Date | null;
  conversionFinishedAt: Date | null;
};
type ProcessingJob = {
  id: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  attempts: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  errorMessage: string | null;
  result: unknown;
  metadata: unknown;
  logsKey: string | null;
};
type Project = { id: string; activeModelVersionId: string | null };

function makeFakes() {
  const modelVersion: ModelVersion = {
    id: 'mv-max-1',
    projectId: 'p-max',
    sourceFormat: 'MAX',
    status: 'QUEUED',
    originalKey: 'projects/p-max/versions/mv-max-1/original.max',
    processedKey: null,
    originalSize: 1024 * 1024,
    errorMessage: null,
    conversionProvider: null,
    conversionStartedAt: null,
    conversionFinishedAt: null,
  };
  const processingJob: ProcessingJob = {
    id: 'pj-max-1',
    status: 'QUEUED',
    attempts: 0,
    startedAt: null,
    finishedAt: null,
    errorMessage: null,
    result: null,
    metadata: null,
    logsKey: null,
  };
  const project: Project = { id: 'p-max', activeModelVersionId: null };

  const store = {
    modelVersion,
    processingJob,
    project,
    files: new Map<string, number>(),
  };

  const prisma = {
    modelVersion: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === store.modelVersion.id ? store.modelVersion : null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<ModelVersion> }) => {
        if (where.id !== store.modelVersion.id) throw new Error('not found');
        store.modelVersion = { ...store.modelVersion, ...data } as ModelVersion;
        return store.modelVersion;
      },
    },
    processingJob: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === store.processingJob.id ? store.processingJob : null,
      findFirst: async () => null,
      updateMany: async () => ({ count: 0 }),
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<ProcessingJob> & { attempts?: { increment: number } };
      }) => {
        if (where.id !== store.processingJob.id) throw new Error('not found');
        const { attempts, ...rest } = data;
        store.processingJob = {
          ...store.processingJob,
          ...(rest as Partial<ProcessingJob>),
          attempts: attempts?.increment
            ? store.processingJob.attempts + attempts.increment
            : store.processingJob.attempts,
        } as ProcessingJob;
        return store.processingJob;
      },
    },
    project: {
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<Project>;
      }) => {
        if (where.id !== store.project.id) throw new Error('not found');
        store.project = { ...store.project, ...data };
        return store.project;
      },
    },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };

  const storage = {
    exists: async (key: string) => store.files.has(key),
    get: async (key: string) => {
      if (!store.files.has(key)) throw new Error('not found');
      return {
        body: { destroy() {} } as unknown as NodeJS.ReadableStream,
        size: store.files.get(key) ?? 0,
      };
    },
    put: async ({ key, size }: { key: string; body: unknown; size?: number }) => {
      // We don't really stream — just record the upload happened.
      store.files.set(key, size ?? 1);
      return { key, size: size ?? 1 };
    },
    delete: async (key: string) => {
      store.files.delete(key);
    },
    getPublicUrl: async () => '',
  };

  const job = {
    data: {
      modelVersionId: store.modelVersion.id,
      processingJobId: store.processingJob.id,
    },
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { prisma, storage, job, store } as any;
}

describe('convertMockJob', () => {
  beforeEach(() => {
    queueState.calls = [];
  });

  it('copies the sample GLB, marks converted, and hands off to model-processing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'viewmark-mock-'));
    const samplePath = join(dir, 'sample.glb');
    writeFileSync(samplePath, Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0, 0, 0, 0, 0, 0, 0]));

    const { prisma, storage, job, store } = makeFakes();
    const result = await convertMockJob({
      prisma,
      storage,
      job,
      env: { MAX_CONVERTER_MOCK_GLB_PATH: samplePath } as NodeJS.ProcessEnv,
    });

    expect(result.status).toBe('CONVERTED');
    expect(store.modelVersion.status).toBe('QUEUED');
    expect(store.modelVersion.conversionProvider).toBe('MOCK');
    expect(store.modelVersion.processedKey).toMatch(/processed\.glb$/);
    expect(store.processingJob.status).toBe('COMPLETED');
    expect(store.project.activeModelVersionId).toBeNull();
    expect(store.files.has(store.modelVersion.processedKey!)).toBe(true);
    expect(queueState.calls).toEqual([store.modelVersion.id]);
  });

  it('fails with a clear error when sample GLB is missing', async () => {
    const { prisma, storage, job, store } = makeFakes();

    await expect(
      convertMockJob({
        prisma,
        storage,
        job,
        env: { MAX_CONVERTER_MOCK_GLB_PATH: '/nope/missing.glb' } as NodeJS.ProcessEnv,
      }),
    ).rejects.toThrow(/Mock sample GLB not found/);

    expect(store.modelVersion.status).toBe('FAILED');
    expect(store.modelVersion.errorMessage).toMatch(/Mock sample GLB not found/);
    expect(store.processingJob.status).toBe('FAILED');
  });

  it('is idempotent for an already-READY version', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'viewmark-mock-'));
    const samplePath = join(dir, 'sample.glb');
    writeFileSync(samplePath, Buffer.from([0x67, 0x6c, 0x54, 0x46]));

    const { prisma, storage, job, store } = makeFakes();
    store.modelVersion.status = 'READY';
    store.modelVersion.processedKey = 'projects/p-max/versions/mv-max-1/processed.glb';
    store.files.set(store.modelVersion.processedKey, 4);

    const result = await convertMockJob({
      prisma,
      storage,
      job,
      env: { MAX_CONVERTER_MOCK_GLB_PATH: samplePath } as NodeJS.ProcessEnv,
    });

    expect(result.status).toBe('CONVERTED');
    expect(store.processingJob.status).toBe('COMPLETED');
    expect(store.processingJob.attempts).toBe(0); // not re-run
    expect(queueState.calls).toEqual([]);
  });
});
