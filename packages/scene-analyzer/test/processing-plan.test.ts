import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import type { ProcessingPlan, SceneMetadataFacts } from '@viewmark/shared';

import { runSceneAnalysis } from '../src/runner';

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
    modelVersion: {
      findUnique: async () => ({ metadata: {} }),
      update: async () => ({}),
    },
    processingJob: {
      findFirst: async () => null,
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return { prisma, created };
}

describe('runSceneAnalysis with processing plan', () => {
  it('does structural-only analysis without buffering the GLB and reports skipped checks', async () => {
    const facts: SceneMetadataFacts = {
      schemaVersion: 1,
      estimateConfidence: 'medium',
      riskSignals: [
        {
          code: 'geometry.sparse_accessors',
          severity: 'warning',
          confidence: 'high',
          message: 'Sparse accessors require buffered decode.',
        },
      ],
    };
    const plan: ProcessingPlan = {
      schemaVersion: 1,
      decision: 'ROUTE_TO_HEAVY_QUEUE',
      optimizerPolicy: 'allow_buffered_if_budget',
      analyzerDepth: 'structural_only',
      workerProfile: 'heavy',
      reasonCodes: ['geometry.sparse_accessors'],
    };
    const body = Readable.from([Buffer.from('this must not be read')]);
    const destroy = vi.spyOn(body, 'destroy');
    const storage = {
      get: vi.fn(async () => ({ body, size: 256 * 1024 * 1024 })),
    };
    const { prisma, created } = makeFakePrisma();
    const events: Array<{ event: string; payload: Record<string, unknown> }> = [];

    const result = await runSceneAnalysis({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prisma as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      modelVersionId: 'mv-plan',
      processedKey: 'processed.glb',
      format: 'GLB',
      metadataFacts: facts,
      processingPlan: plan,
      onEvent: (event, payload) => events.push({ event, payload }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.skipped).toBe(true);
    expect(destroy).toHaveBeenCalled();
    expect(created[0]).toMatchObject({
      type: 'scene.analysis.degraded',
      severity: 'INFO',
    });
    expect(created[0]!.metadata).toMatchObject({
      plannedAnalyzerDepth: 'structural_only',
      actualAnalyzerDepth: 'structural_only',
      skippedChecks: expect.arrayContaining(['full-gltf-transform-analysis']),
      skipReasons: ['geometry.sparse_accessors'],
    });
    expect(events[0]).toMatchObject({
      event: 'skipped',
      payload: {
        plannedAnalyzerDepth: 'structural_only',
        actualAnalyzerDepth: 'structural_only',
      },
    });
  });
});
