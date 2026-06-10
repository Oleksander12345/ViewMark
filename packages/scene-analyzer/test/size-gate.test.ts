import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_ANALYSIS_MAX_BYTES,
  analysisSizeLimitBytes,
  runSceneAnalysis,
} from '../src/runner';

/**
 * The size gate keeps the (fully-buffered) analyzer from exhausting host RAM
 * on multi-GB GLBs: past the limit the analysis is SKIPPED — one INFO issue,
 * a `skipped` event, `ok: false` + `skipped: true` — and the version stays
 * viewable. These tests pin the env resolution and the skip path with fakes.
 */

describe('analysisSizeLimitBytes', () => {
  it('defaults to 1 GB when unset', () => {
    expect(analysisSizeLimitBytes({})).toBe(DEFAULT_ANALYSIS_MAX_BYTES);
  });

  it('reads an explicit byte limit', () => {
    expect(analysisSizeLimitBytes({ SCENE_ANALYSIS_MAX_BYTES: '52428800' })).toBe(52428800);
  });

  it('0 disables the gate', () => {
    expect(analysisSizeLimitBytes({ SCENE_ANALYSIS_MAX_BYTES: '0' })).toBe(0);
  });

  it('garbage falls back to the default, never to disabled', () => {
    expect(analysisSizeLimitBytes({ SCENE_ANALYSIS_MAX_BYTES: 'huge' })).toBe(
      DEFAULT_ANALYSIS_MAX_BYTES,
    );
  });
});

/** Prisma fake covering exactly what the skip path touches. */
function makeFakePrisma() {
  const created: Array<Record<string, unknown>> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    sceneIssue: {
      deleteMany: async () => ({ count: 0 }),
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
        created.push(...data);
        return { count: data.length };
      },
    },
    // The genuine-failure path records the error on ModelVersion.metadata.
    modelVersion: {
      findUnique: async () => ({ metadata: {} }),
      update: async () => ({}),
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return { prisma, created };
}

function makeFakeStorage(sizeBytes: number) {
  const body = Readable.from([]);
  const destroy = vi.spyOn(body, 'destroy');
  const storage = {
    get: vi.fn(async () => ({ body, size: sizeBytes })),
  };
  return { storage, destroy };
}

describe('runSceneAnalysis — size gate', () => {
  beforeEach(() => {
    delete process.env.SCENE_ANALYSIS_MAX_BYTES;
  });
  afterEach(() => {
    delete process.env.SCENE_ANALYSIS_MAX_BYTES;
  });

  it('skips an oversized GLB: no buffering, INFO issue, skipped event', async () => {
    process.env.SCENE_ANALYSIS_MAX_BYTES = String(100 * 1024 * 1024); // 100 MB
    const { prisma, created } = makeFakePrisma();
    const { storage, destroy } = makeFakeStorage(2 * 1024 ** 3); // 2 GB GLB
    const events: Array<{ event: string; payload: Record<string, unknown> }> = [];

    const result = await runSceneAnalysis({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      modelVersionId: 'mv1',
      processedKey: 'projects/p/versions/v/processed.glb',
      format: 'GLB',
      onEvent: (event, payload) => events.push({ event, payload }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.skipped).toBe(true);
      expect(result.error).toMatch(/skipped/i);
    }
    // The stream was closed without buffering the GLB.
    expect(destroy).toHaveBeenCalled();
    // The dashboard gets one INFO issue explaining the missing report.
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ type: 'scene.analysis.skipped', severity: 'INFO' });
    // The worker log sees a structured `skipped` event, not a failure.
    expect(events).toHaveLength(1);
    expect(events[0]!.event).toBe('skipped');
    expect(events[0]!.payload).toMatchObject({ modelVersionId: 'mv1' });
  });

  it('does not gate when the limit is disabled (0) — proceeds to real analysis', async () => {
    process.env.SCENE_ANALYSIS_MAX_BYTES = '0';
    const { prisma } = makeFakePrisma();
    const { storage } = makeFakeStorage(2 * 1024 ** 3);

    const result = await runSceneAnalysis({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      modelVersionId: 'mv1',
      processedKey: 'k',
      format: 'GLB',
    });

    // The empty fake body is not a valid GLB, so analysis itself fails —
    // but as a FAILURE (the gate stayed out of the way), not a skip.
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.skipped).toBeUndefined();
  });
});
