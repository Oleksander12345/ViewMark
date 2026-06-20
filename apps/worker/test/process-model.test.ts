import { beforeEach, describe, expect, it, vi } from 'vitest';

import { processModelJob } from '../src/jobs/process-model';

const scenePackageState = vi.hoisted(() => ({
  result: { ok: true } as { ok: boolean; error?: string },
  calls: 0,
}));

vi.mock('@viewmark/scene-analyzer', () => ({
  runSceneAnalysis: vi.fn(async () => ({ ok: false })),
}));

vi.mock('@viewmark/scene-optimizer', () => ({
  runScenePackageBuild: vi.fn(async (input: { prisma: typeof fakePrismaShape; modelVersionId: string }) => {
    scenePackageState.calls += 1;
    if (!scenePackageState.result.ok) return scenePackageState.result;
    await input.prisma.modelVersion.update({
      where: { id: input.modelVersionId },
      data: {
        metadata: {
          viewerAsset: {
            type: 'viewmark-scene-package',
            version: 1,
            manifestKey: 'projects/p1/versions/mv1/scene/manifest.json',
          },
        },
      },
    });
    return scenePackageState.result;
  }),
}));

const fakePrismaShape = undefined as never;

type ModelVersion = {
  id: string;
  projectId: string;
  status: 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';
  originalKey: string;
  processedKey: string | null;
  originalSize: number;
  errorMessage: string | null;
  metadata?: unknown;
};
type ProcessingJob = {
  id: string;
  modelVersionId: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  attempts: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  errorMessage: string | null;
  result: unknown;
};
type Project = {
  id: string;
  activeModelVersionId: string | null;
};

/**
 * In-memory fakes — enough surface to exercise the job's state machine.
 * We assert on the final stored state, not on call counts.
 */
function makeFakes(opts: {
  modelVersion: ModelVersion;
  processingJob: ProcessingJob;
  project: Project;
  filesInStorage: Set<string>;
  fileSizes?: Record<string, number>;
  fileBodies?: Record<string, string>;
}) {
  const store = {
    modelVersion: { ...opts.modelVersion },
    processingJob: { ...opts.processingJob },
    project: { ...opts.project },
    files: new Set(opts.filesInStorage),
    sizes: { ...(opts.fileSizes ?? {}) },
    bodies: { ...(opts.fileBodies ?? {}) },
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
      const size = store.sizes[key] ?? 100;
      return {
        body: {
          destroy() {},
          async *[Symbol.asyncIterator]() {
            yield Buffer.from(store.bodies[key] ?? '');
          },
        } as unknown as NodeJS.ReadableStream,
        size,
      };
    },
    // Unused by the job but required by the type.
    put: async () => ({ key: '', size: 0 }),
    delete: async () => {},
    getPublicUrl: async () => '',
  };

  // Job stub — only `data` is read.
  const job = {
    data: {
      modelVersionId: store.modelVersion.id,
      processingJobId: store.processingJob.id,
    },
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { prisma, storage, job, store } as any;
}

const baseFixtures = {
  modelVersion: {
    id: 'mv1',
    projectId: 'p1',
    sourceFormat: 'GLB' as const,
    status: 'QUEUED' as const,
    originalKey: 'projects/p1/versions/mv1/original.glb',
    processedKey: null,
    originalSize: 1024,
    errorMessage: null,
  },
  processingJob: {
    id: 'pj1',
    modelVersionId: 'mv1',
    status: 'QUEUED' as const,
    attempts: 0,
    startedAt: null,
    finishedAt: null,
    errorMessage: null,
    result: null,
  },
  project: { id: 'p1', activeModelVersionId: null },
};

describe('processModelJob', () => {
  beforeEach(() => {
    scenePackageState.result = { ok: true };
    scenePackageState.calls = 0;
  });

  const manifestKey = 'projects/p1/versions/mv1/scene/manifest.json';
  const chunkKey = 'projects/p1/versions/mv1/scene/chunks/chunk-a.bin';
  const manifestBody = JSON.stringify({
    version: 1,
    generatedAt: '2026-06-14T00:00:00.000Z',
    units: 'meters',
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 1, z: 1 },
      center: { x: 0.5, y: 0.5, z: 0.5 },
      size: { x: 1, y: 1, z: 1 },
      diagonal: 1.732,
    },
    chunks: [
      {
        id: 'chunk-a',
        uri: 'chunks/chunk-a.bin',
        bounds: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 1, y: 1, z: 1 },
          center: { x: 0.5, y: 0.5, z: 0.5 },
          size: { x: 1, y: 1, z: 1 },
          diagonal: 1.732,
        },
        vertexCount: 3,
        triangleCount: 1,
      },
    ],
    materials: [],
    objects: [],
    stats: {
      objectCount: 0,
      meshCount: 1,
      triangleCount: 1,
      vertexCount: 3,
      materialCount: 0,
      textureCount: 0,
    },
    warnings: [],
  });

  it('marks the version READY only after scene package artifacts verify', async () => {
    const { prisma, storage, job, store } = makeFakes({
      ...baseFixtures,
      filesInStorage: new Set([baseFixtures.modelVersion.originalKey, manifestKey, chunkKey]),
      fileBodies: { [manifestKey]: manifestBody },
    });

    const result = await processModelJob({ prisma, storage, job });

    expect(result.status).toBe('READY');
    expect(store.modelVersion.status).toBe('READY');
    expect(store.modelVersion.processedKey).toBe(baseFixtures.modelVersion.originalKey);
    expect(store.modelVersion.errorMessage).toBeNull();
    expect(store.processingJob.status).toBe('COMPLETED');
    expect(store.processingJob.attempts).toBe(1);
    expect(store.processingJob.errorMessage).toBeNull();
    expect(store.project.activeModelVersionId).toBe('mv1');
  });

  it('fails the job when scene package build fails instead of setting READY', async () => {
    scenePackageState.result = { ok: false, error: 'packaging failed' };
    const { prisma, storage, job, store } = makeFakes({
      ...baseFixtures,
      filesInStorage: new Set([baseFixtures.modelVersion.originalKey]),
    });

    await expect(processModelJob({ prisma, storage, job })).rejects.toThrow(/packaging failed/);

    expect(store.modelVersion.status).toBe('FAILED');
    expect(store.processingJob.status).toBe('FAILED');
    expect(store.project.activeModelVersionId).toBeNull();
  });

  it('marks the version FAILED and stores the error when original is missing', async () => {
    const { prisma, storage, job, store } = makeFakes({
      ...baseFixtures,
      filesInStorage: new Set(),
    });

    await expect(processModelJob({ prisma, storage, job })).rejects.toThrow(/GLB missing/);

    expect(store.modelVersion.status).toBe('FAILED');
    expect(store.modelVersion.errorMessage).toMatch(/GLB missing/);
    expect(store.processingJob.status).toBe('FAILED');
    expect(store.processingJob.errorMessage).toMatch(/GLB missing/);
    expect(store.project.activeModelVersionId).toBeNull();
  });

  it('is idempotent only when an already-READY version has a valid viewer package', async () => {
    const { prisma, storage, job, store } = makeFakes({
      ...baseFixtures,
      modelVersion: {
        ...baseFixtures.modelVersion,
        status: 'READY',
        processedKey: baseFixtures.modelVersion.originalKey,
        metadata: {
          viewerAsset: {
            type: 'viewmark-scene-package',
            version: 1,
            manifestKey,
          },
        },
      },
      filesInStorage: new Set([baseFixtures.modelVersion.originalKey, manifestKey, chunkKey]),
      fileBodies: { [manifestKey]: manifestBody },
    });

    const result = await processModelJob({ prisma, storage, job });

    expect(result).toEqual(
      expect.objectContaining({ status: 'READY', skipped: true }),
    );
    expect(store.processingJob.status).toBe('COMPLETED');
    expect(store.processingJob.attempts).toBe(0);
    // Active version is not touched by the no-op path.
    expect(store.project.activeModelVersionId).toBeNull();
    expect(scenePackageState.calls).toBe(0);
  });

  it('does not skip READY idempotency when viewer package metadata is missing', async () => {
    const { prisma, storage, job } = makeFakes({
      ...baseFixtures,
      modelVersion: {
        ...baseFixtures.modelVersion,
        status: 'READY',
        processedKey: baseFixtures.modelVersion.originalKey,
      },
      filesInStorage: new Set([baseFixtures.modelVersion.originalKey, manifestKey, chunkKey]),
      fileBodies: { [manifestKey]: manifestBody },
    });

    const result = await processModelJob({ prisma, storage, job });

    expect(result.status).toBe('READY');
    expect(scenePackageState.calls).toBe(1);
  });

  it('fails a MAX version that has not been converted yet (no processedKey)', async () => {
    const { prisma, storage, job, store } = makeFakes({
      ...baseFixtures,
      modelVersion: { ...baseFixtures.modelVersion, sourceFormat: 'MAX' as const, processedKey: null },
      filesInStorage: new Set([baseFixtures.modelVersion.originalKey]),
    });

    await expect(processModelJob({ prisma, storage, job })).rejects.toThrow(/No GLB to optimize/);
    expect(store.modelVersion.status).toBe('FAILED');
    expect(store.modelVersion.errorMessage).toMatch(/processedKey missing/);
    expect(store.project.activeModelVersionId).toBeNull();
  });

  it('processes a CONVERTED MAX version using the GLB at processedKey', async () => {
    // The gap fix: after the max-converter writes processedKey and hands off to
    // this queue, we optimize the converted GLB and finalize READY — instead of
    // rejecting MAX outright (which left converted models with no scene package).
    const processedKey = 'projects/p1/versions/mv1/processed.glb';
    const { prisma, storage, job, store } = makeFakes({
      ...baseFixtures,
      modelVersion: {
        ...baseFixtures.modelVersion,
        sourceFormat: 'MAX' as const,
        processedKey,
        conversionProvider: 'MAXSCRIPT_3DSMAXBATCH' as const,
      },
      filesInStorage: new Set([processedKey, manifestKey, chunkKey]),
      fileBodies: { [manifestKey]: manifestBody },
    });

    const result = await processModelJob({ prisma, storage, job });

    expect(result.status).toBe('READY');
    expect(store.modelVersion.status).toBe('READY');
    expect(store.modelVersion.processedKey).toBe(processedKey);
    // The converter's provider is preserved (not overwritten with the native one).
    expect(store.modelVersion.conversionProvider).toBe('MAXSCRIPT_3DSMAXBATCH');
    expect(store.project.activeModelVersionId).toBe('mv1');
  });

  it('marks FAILED when the original file is zero bytes', async () => {
    const key = baseFixtures.modelVersion.originalKey;
    const { prisma, storage, job, store } = makeFakes({
      ...baseFixtures,
      filesInStorage: new Set([key]),
      fileSizes: { [key]: 0 },
    });

    await expect(processModelJob({ prisma, storage, job })).rejects.toThrow(/empty/);
    expect(store.modelVersion.status).toBe('FAILED');
    expect(store.modelVersion.errorMessage).toMatch(/empty/);
  });
});
