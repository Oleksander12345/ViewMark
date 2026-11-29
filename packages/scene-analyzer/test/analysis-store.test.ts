import { describe, expect, it } from 'vitest';

import { persistSceneAnalysis, persistSceneAnalysisError } from '../src/analysis-store';
import { buildPersistableAnalysis } from '../src/persistable';
import type { SceneAnalysisResult } from '../src/types';

function makeFakePrisma(initialMetadata: unknown = null) {
  const store = { metadata: initialMetadata as unknown };
  const calls: Array<{ data: { metadata: unknown } }> = [];

  const prisma: any = {
    modelVersion: {
      findUnique: async () => ({ metadata: store.metadata }),
      update: async ({ data }: { data: { metadata: unknown } }) => {
        calls.push({ data });
        store.metadata = data.metadata;
        return { metadata: data.metadata };
      },
    },
  };
  return { prisma, store, calls };
}

function fakeAnalysis(): SceneAnalysisResult {
  return {
    meshCount: 1,
    renderableMeshCount: 1,
    materialCount: 0,
    textureCount: 0,
    vertexCount: 8,
    triangleCount: 2,
    rootNodeCount: 1,
    sceneCount: 1,
    fileSize: 100,
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 1, z: 1 },
      size: { x: 1, y: 1, z: 1 },
      diagonal: Math.sqrt(3),
    },
    perMesh: [],
  };
}

describe('persistSceneAnalysis', () => {
  it('preserves existing metadata fields when writing sceneAnalysis', async () => {
    const { prisma, store } = makeFakePrisma({
      bytesIn: 1234,
      bytesOut: 1234,
      optimizationsApplied: [],
      provider: 'MOCK',
    });

    await persistSceneAnalysis(prisma, 'mv1', buildPersistableAnalysis(fakeAnalysis()));

    const written = store.metadata as Record<string, unknown>;
    expect(written.bytesIn).toBe(1234);
    expect(written.bytesOut).toBe(1234);
    expect(written.provider).toBe('MOCK');
    expect(written.sceneAnalysis).toBeDefined();
    expect((written.sceneAnalysis as { source: string }).source).toBe('scene-analyzer');
  });

  it('overwrites a previous sceneAnalysis on a fresh successful run', async () => {
    const { prisma, store } = makeFakePrisma({
      sceneAnalysis: {
        version: 1,
        source: 'scene-analyzer',
        summary: { triangleCount: 99 },
        analyzedAt: 'old',
      },
    });

    const fresh = buildPersistableAnalysis(fakeAnalysis(), {
      analyzedAt: new Date('2026-05-28T12:00:00Z'),
    });
    await persistSceneAnalysis(prisma, 'mv1', fresh);

    const written = store.metadata as Record<string, unknown>;
    expect((written.sceneAnalysis as { analyzedAt: string }).analyzedAt).toBe(
      '2026-05-28T12:00:00.000Z',
    );
  });

  it('clears a prior sceneAnalysisError when the next run succeeds', async () => {
    const { prisma, store } = makeFakePrisma({
      bytesIn: 42,
      sceneAnalysisError: { message: 'old fail', analyzedAt: 'whenever' },
    });

    await persistSceneAnalysis(prisma, 'mv1', buildPersistableAnalysis(fakeAnalysis()));

    const written = store.metadata as Record<string, unknown>;
    expect(written.sceneAnalysisError).toBeUndefined();
    expect(written.bytesIn).toBe(42);
    expect(written.sceneAnalysis).toBeDefined();
  });

  it('treats array / scalar metadata as empty (defensive)', async () => {
    const { prisma, store } = makeFakePrisma(['not', 'an', 'object']);
    await persistSceneAnalysis(prisma, 'mv1', buildPersistableAnalysis(fakeAnalysis()));
    const written = store.metadata as Record<string, unknown>;
    expect(written.sceneAnalysis).toBeDefined();
    expect(Array.isArray(written)).toBe(false);
  });
});

describe('persistSceneAnalysisError', () => {
  it('records the failure marker without touching an existing sceneAnalysis', async () => {
    const existingAnalysis = {
      version: 1,
      source: 'scene-analyzer',
      summary: { triangleCount: 5 },
      analyzedAt: '2026-05-27T10:00:00.000Z',
    };
    const { prisma, store } = makeFakePrisma({
      bytesIn: 99,
      sceneAnalysis: existingAnalysis,
    });

    await persistSceneAnalysisError(prisma, 'mv1', 'something broke');

    const written = store.metadata as Record<string, unknown>;
    expect(written.bytesIn).toBe(99);
    expect(written.sceneAnalysis).toEqual(existingAnalysis);
    expect((written.sceneAnalysisError as { message: string }).message).toBe('something broke');
    expect(typeof (written.sceneAnalysisError as { analyzedAt: string }).analyzedAt).toBe('string');
  });

  it('truncates an oversized error message for safety', async () => {
    const { prisma, store } = makeFakePrisma({});
    const huge = 'x'.repeat(2000);
    await persistSceneAnalysisError(prisma, 'mv1', huge);
    const written = (store.metadata as Record<string, unknown>).sceneAnalysisError as {
      message: string;
    };
    expect(written.message.length).toBeLessThanOrEqual(520);
    expect(written.message).toMatch(/truncated/);
  });
});
