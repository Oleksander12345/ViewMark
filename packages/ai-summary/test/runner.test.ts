import { describe, expect, it } from 'vitest';

import type { PersistedSceneAnalysis } from '@viewmark/scene-analyzer';

import { NoopAiSummaryProvider } from '../src/noop-provider';
import type { AiSummaryProvider } from '../src/provider';
import { runAiSummary } from '../src/runner';
import type { AiSummary, AiSummaryInput } from '../src/types';

function makeAnalysis(): PersistedSceneAnalysis {
  return {
    version: 1,
    analyzedAt: '2026-05-28T00:00:00.000Z',
    source: 'scene-analyzer',
    summary: {
      meshCount: 5,
      renderableMeshCount: 5,
      materialCount: 2,
      textureCount: 1,
      vertexCount: 100,
      triangleCount: 200,
      rootNodeCount: 1,
      sceneCount: 1,
      fileSize: 1024,
      bounds: null,
      performance: 'good',
    },
    perMesh: [],
    perMeshTruncated: false,
    originalPerMeshCount: 0,
    limit: 2000,
  };
}

const SUMMARY: AiSummary = {
  title: 'Looks fine',
  summary: 'No critical issues spotted in the analysis output.',
  priority: 'low',
  recommendations: ['Verify textures locally'],
  riskAreas: ['Floor placement'],
  clientFriendlySummary: 'Scene reviewed and looks ready for client preview.',
};

type Store = {
  issues: Array<{ source: string; type: string; metadata?: unknown }>;
  metadata: Record<string, unknown>;
};

function makePrisma(store: Store) {
  let autoId = 1;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    sceneIssue: {
      deleteMany: async ({ where }: { where: { source?: string; type?: string } }) => {
        const before = store.issues.length;
        for (let i = store.issues.length - 1; i >= 0; i--) {
          const r = store.issues[i]!;
          if (where.source && r.source !== where.source) continue;
          if (where.type && r.type !== where.type) continue;
          store.issues.splice(i, 1);
        }
        return { count: before - store.issues.length };
      },
      create: async ({ data }: { data: { source: string; type: string; metadata?: unknown } }) => {
        const row = { id: `gen-${autoId++}`, ...data };
        store.issues.push(row);
        return row;
      },
    },
    modelVersion: {
      findUnique: async () => ({ metadata: store.metadata }),
      update: async ({ data }: { data: { metadata: Record<string, unknown> } }) => {
        store.metadata = data.metadata;
      },
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return prisma;
}

class StubProvider implements AiSummaryProvider {
  enabled = true;
  model = 'stub-model';
  providerName = 'anthropic' as const;
  constructor(private readonly impl: (i: AiSummaryInput) => Promise<AiSummary>) {}
  generate(input: AiSummaryInput): Promise<AiSummary> {
    return this.impl(input);
  }
}

describe('runAiSummary', () => {
  it('skips cleanly when provider is disabled', async () => {
    const store: Store = { issues: [], metadata: { sceneAnalysis: 'preserved' } };
    const events: unknown[] = [];

    const result = await runAiSummary({
      prisma: makePrisma(store),
      provider: new NoopAiSummaryProvider('test'),
      modelVersionId: 'mv1',
      sourceFormat: 'GLB',
      conversionProvider: null,
      conversionErrorMessage: null,
      analysis: makeAnalysis(),
      issues: [],
      missingTextureSamples: [],
      missingTextureCount: null,
      onEvent: (e) => events.push(e),
    });

    expect(result).toEqual({ ok: 'skipped', reason: 'test' });
    expect(store.issues).toHaveLength(0);
    expect(store.metadata).toEqual({ sceneAnalysis: 'preserved' });
    expect(events[0]).toMatchObject({ kind: 'skipped', reason: 'test' });
  });

  it('persists the summary and clears any prior error marker on success', async () => {
    const store: Store = {
      issues: [{ source: 'RULE', type: 'scene.geometry.tri-count-heavy' }],
      metadata: { aiSummaryError: { message: 'old', generatedAt: 'x' } },
    };
    const events: unknown[] = [];

    const result = await runAiSummary({
      prisma: makePrisma(store),
      provider: new StubProvider(async () => SUMMARY),
      modelVersionId: 'mv1',
      sourceFormat: 'GLB',
      conversionProvider: null,
      conversionErrorMessage: null,
      analysis: makeAnalysis(),
      issues: [],
      missingTextureSamples: [],
      missingTextureCount: null,
      onEvent: (e) => events.push(e),
    });

    expect(result).toMatchObject({ ok: 'persisted' });
    // RULE issue untouched, new AI summary issue created with run metadata.
    const summary = store.issues.find((r) => r.type === 'ai.summary');
    expect(summary?.source).toBe('AI');
    expect(summary?.metadata).toMatchObject({
      promptVersion: 1,
      provider: 'anthropic',
      model: 'stub-model',
    });
    expect(store.metadata).not.toHaveProperty('aiSummaryError');
    expect(events[0]).toMatchObject({ kind: 'success' });
  });

  it('preserves the previous valid AI summary when regeneration fails', async () => {
    // Existing valid AI summary from an earlier run.
    const store: Store = {
      issues: [
        { source: 'AI', type: 'ai.summary', metadata: { priority: 'low', stale: false } },
        { source: 'RULE', type: 'scene.geometry.tri-count-heavy' },
      ],
      metadata: {},
    };

    const result = await runAiSummary({
      prisma: makePrisma(store),
      provider: new StubProvider(async () => {
        throw new Error('anthropic 529 overloaded');
      }),
      modelVersionId: 'mv1',
      sourceFormat: 'GLB',
      conversionProvider: null,
      conversionErrorMessage: null,
      analysis: makeAnalysis(),
      issues: [],
      missingTextureSamples: [],
      missingTextureCount: null,
    });

    expect(result).toMatchObject({ ok: 'failed' });
    // Previous summary still there.
    const summary = store.issues.find((r) => r.type === 'ai.summary');
    expect(summary).toBeDefined();
    expect((summary?.metadata as Record<string, unknown> | undefined)?.stale).toBe(false);
    // Error marker recorded so dashboard can show it.
    expect(store.metadata).toHaveProperty('aiSummaryError');
  });

  it('records an error marker without throwing when the provider fails', async () => {
    const store: Store = { issues: [], metadata: {} };
    const events: unknown[] = [];

    const result = await runAiSummary({
      prisma: makePrisma(store),
      provider: new StubProvider(async () => {
        throw new Error('upstream timeout');
      }),
      modelVersionId: 'mv1',
      sourceFormat: 'GLB',
      conversionProvider: null,
      conversionErrorMessage: null,
      analysis: makeAnalysis(),
      issues: [],
      missingTextureSamples: [],
      missingTextureCount: null,
      onEvent: (e) => events.push(e),
    });

    expect(result).toEqual({ ok: 'failed', error: 'upstream timeout' });
    expect(store.metadata).toHaveProperty('aiSummaryError');
    const recorded = store.metadata.aiSummaryError as { message: string };
    expect(recorded.message).toContain('upstream timeout');
    expect(store.issues).toHaveLength(0);
    expect(events[0]).toMatchObject({ kind: 'failure', message: 'upstream timeout' });
  });
});
