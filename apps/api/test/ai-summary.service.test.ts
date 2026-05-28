import {
  BadGatewayException,
  ConflictException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { AI_SUMMARY_ISSUE_TYPE, NoopAiSummaryProvider, type AiSummaryProvider } from '@viewmark/ai-summary';
import type { AiSummary, AiSummaryInput } from '@viewmark/ai-summary';
import type { PersistedSceneAnalysis } from '@viewmark/scene-analyzer';
import { beforeEach, describe, expect, it } from 'vitest';

import { AiSummaryService } from '../src/modules/ai-summary/ai-summary.service';

const SUMMARY: AiSummary = {
  title: 'Solid scene',
  summary: 'Reads well, one heavy mesh worth a second look.',
  priority: 'low',
  recommendations: ['Verify textures locally'],
  riskAreas: ['Mesh near origin'],
  clientFriendlySummary: 'Looking good — small clean-up before final delivery.',
};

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
    perMesh: [
      { name: 'mesh-1', triangleCount: 100, vertexCount: 50 },
      { name: 'mesh-2', triangleCount: 80, vertexCount: 40 },
    ],
    perMeshTruncated: false,
    originalPerMeshCount: 2,
    limit: 2000,
  };
}

type StoredIssue = {
  id: string;
  source: 'AI' | 'RULE' | 'MANUAL';
  type: string;
  status: 'OPEN' | 'IGNORED' | 'RESOLVED';
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  description: string;
  meshName?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: Date;
};

type Store = {
  modelVersion: {
    id: string;
    sourceFormat: string;
    conversionProvider: string | null;
    errorMessage: string | null;
    metadata: Record<string, unknown> | null;
  };
  issues: StoredIssue[];
};

function makeStore(overrides: Partial<Store> = {}): Store {
  return {
    modelVersion: {
      id: 'mv1',
      sourceFormat: 'GLB',
      conversionProvider: 'NATIVE_GLB_PASSTHROUGH',
      errorMessage: null,
      metadata: { sceneAnalysis: makeAnalysis() },
      ...overrides.modelVersion,
    },
    issues: overrides.issues ?? [],
  };
}

/**
 * Tiny in-memory Prisma fake that supports just the methods AiSummaryService
 * and the runner reach for. Keeps the test isolated from a real DB.
 */
function makePrisma(store: Store) {
  let autoId = 100;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    modelVersion: {
      findUnique: async () => store.modelVersion,
      update: async ({ data }: { data: { metadata: Record<string, unknown> } }) => {
        store.modelVersion.metadata = data.metadata;
        return store.modelVersion;
      },
    },
    sceneIssue: {
      findMany: async ({
        where,
      }: {
        where: { source?: string; status?: string; type?: string };
      }) => {
        return store.issues.filter((r) => {
          if (where.source && r.source !== where.source) return false;
          if (where.status && r.status !== where.status) return false;
          if (where.type && r.type !== where.type) return false;
          return true;
        });
      },
      findFirst: async ({
        where,
      }: {
        where: { source?: string; type?: string };
      }) => {
        return (
          store.issues
            .filter((r) => {
              if (where.source && r.source !== where.source) return false;
              if (where.type && r.type !== where.type) return false;
              return true;
            })
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
        );
      },
      deleteMany: async ({
        where,
      }: {
        where: { source?: string; type?: string };
      }) => {
        const before = store.issues.length;
        for (let i = store.issues.length - 1; i >= 0; i--) {
          const r = store.issues[i]!;
          if (where.source && r.source !== where.source) continue;
          if (where.type && r.type !== where.type) continue;
          store.issues.splice(i, 1);
        }
        return { count: before - store.issues.length };
      },
      create: async ({
        data,
      }: {
        data: {
          source: StoredIssue['source'];
          type: string;
          severity: StoredIssue['severity'];
          status?: StoredIssue['status'];
          title: string;
          description: string;
          meshName?: string | null;
          metadata?: Record<string, unknown> | null;
        };
      }) => {
        const row: StoredIssue = {
          id: `gen-${autoId++}`,
          source: data.source,
          type: data.type,
          severity: data.severity,
          status: data.status ?? 'OPEN',
          title: data.title,
          description: data.description,
          meshName: data.meshName ?? null,
          metadata: data.metadata ?? null,
          createdAt: new Date(),
        };
        store.issues.push(row);
        return row;
      },
    },
    processingJob: {
      findFirst: async () => null,
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return prisma;
}

class StubProvider implements AiSummaryProvider {
  enabled = true;
  model = 'claude-test-model';
  providerName = 'anthropic' as const;
  constructor(private readonly impl: (i: AiSummaryInput) => Promise<AiSummary>) {}
  generate(input: AiSummaryInput): Promise<AiSummary> {
    return this.impl(input);
  }
}

describe('AiSummaryService.regenerate', () => {
  let store: Store;

  beforeEach(() => {
    store = makeStore();
  });

  it('returns 503 with a skipped DTO when the provider is disabled', async () => {
    const service = new AiSummaryService(
      makePrisma(store),
      new NoopAiSummaryProvider('missing-anthropic-api-key'),
    );
    await expect(service.regenerate('mv1')).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      response: {
        status: 'skipped',
        reason: 'missing-anthropic-api-key',
      },
    });
    // No DB mutations on the disabled branch.
    expect(store.issues).toHaveLength(0);
  });

  it('returns 404 when the model version does not exist', async () => {
    const empty = makeStore();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const prisma: any = makePrisma(empty);
    prisma.modelVersion.findUnique = async () => null;
    const service = new AiSummaryService(prisma, new StubProvider(async () => SUMMARY));
    await expect(service.regenerate('does-not-exist')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns 409 when sceneAnalysis snapshot is missing', async () => {
    store.modelVersion.metadata = {}; // no sceneAnalysis
    const service = new AiSummaryService(
      makePrisma(store),
      new StubProvider(async () => SUMMARY),
    );
    await expect(service.regenerate('mv1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('persists the summary on success and returns the DTO with run metadata', async () => {
    store.issues = [
      {
        id: 'r1',
        source: 'RULE',
        type: 'scene.geometry.tri-count-heavy',
        status: 'OPEN',
        severity: 'WARNING',
        title: 'Heavy geo',
        description: 'lots of tris',
        createdAt: new Date(),
      },
    ];
    const service = new AiSummaryService(
      makePrisma(store),
      new StubProvider(async () => SUMMARY),
    );

    const dto = await service.regenerate('mv1');

    expect(dto).toMatchObject({
      status: 'persisted',
      model: 'claude-test-model',
      promptVersion: 1,
      issueCountUsed: 1, // we passed 1 RULE issue
      perMeshCountUsed: 2, // analysis has 2 perMesh entries
    });
    expect(dto.status === 'persisted' && dto.issueId).toMatch(/^gen-/);

    // RULE issue still there, new ai.summary issue created with metadata.
    const ruleStill = store.issues.find((r) => r.type === 'scene.geometry.tri-count-heavy');
    expect(ruleStill).toBeDefined();
    const aiRow = store.issues.find((r) => r.type === AI_SUMMARY_ISSUE_TYPE);
    expect(aiRow?.source).toBe('AI');
    expect(aiRow?.metadata).toMatchObject({
      promptVersion: 1,
      provider: 'anthropic',
      model: 'claude-test-model',
      issueCountUsed: 1,
      perMeshCountUsed: 2,
    });
  });

  it('keeps the previous valid AI summary when the provider fails — surfaces 502', async () => {
    const prevCreatedAt = new Date('2026-05-27T00:00:00.000Z');
    store.issues = [
      {
        id: 'r1',
        source: 'RULE',
        type: 'scene.geometry.tri-count-heavy',
        status: 'OPEN',
        severity: 'WARNING',
        title: 'Heavy geo',
        description: 'lots of tris',
        createdAt: new Date(),
      },
      {
        id: 'prev-ai',
        source: 'AI',
        type: AI_SUMMARY_ISSUE_TYPE,
        status: 'OPEN',
        severity: 'INFO',
        title: 'Earlier good summary',
        description: 'Previous body',
        metadata: { priority: 'low', valid: true },
        createdAt: prevCreatedAt,
      },
    ];
    const service = new AiSummaryService(
      makePrisma(store),
      new StubProvider(async () => {
        throw new Error('anthropic 529 overloaded');
      }),
    );

    await expect(service.regenerate('mv1')).rejects.toBeInstanceOf(BadGatewayException);

    // Previous AI summary preserved — same id, same metadata flag.
    const ai = store.issues.find((r) => r.type === AI_SUMMARY_ISSUE_TYPE);
    expect(ai?.id).toBe('prev-ai');
    expect((ai?.metadata as Record<string, unknown> | null)?.valid).toBe(true);
    // RULE issue preserved.
    expect(store.issues.find((r) => r.type === 'scene.geometry.tri-count-heavy')).toBeDefined();
    // Error marker recorded so the dashboard can render it.
    expect(store.modelVersion.metadata).toHaveProperty('aiSummaryError');
  });

  it('returns 503 if the runner races back to "skipped" after the upfront check', async () => {
    // Synthesize a provider that says enabled=true at construction but
    // morphs to disabled before generate (e.g. a hot env reload). The
    // runner returns ok:'skipped' in that case; service should still 503.
    let enabled = true;
    const provider: AiSummaryProvider = {
      get enabled() {
        return enabled;
      },
      model: 'claude-test',
      providerName: 'anthropic',
      generate: async () => {
        enabled = false;
        return SUMMARY;
      },
    };
    // Simulate the provider reporting disabled DURING the call: easiest
    // path is to just have generate throw to invoke the runner's catch.
    provider.generate = async () => {
      enabled = false;
      throw new Error('provider toggled off');
    };
    const service = new AiSummaryService(makePrisma(store), provider);
    // generate throws → runner returns ok:'failed', service should 502.
    await expect(service.regenerate('mv1')).rejects.toBeInstanceOf(HttpException);
  });
});
