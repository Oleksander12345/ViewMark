import { describe, expect, it } from 'vitest';

import { AI_SUMMARY_ISSUE_TYPE, persistAiSummary } from '../src/persist';
import type { AiSummary } from '../src/types';

type Row = {
  id: string;
  source: 'RULE' | 'AI' | 'MANUAL';
  type: string;
  metadata?: Record<string, unknown> | null;
};

function makeFakePrisma(initial: Row[]) {
  const store: Row[] = initial.map((r) => ({ ...r }));
  let autoId = 100;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    sceneIssue: {
      deleteMany: async ({
        where,
      }: {
        where: { modelVersionId?: string; source?: string; type?: string };
      }) => {
        const before = store.length;
        for (let i = store.length - 1; i >= 0; i--) {
          const row = store[i]!;
          if (where.source && row.source !== where.source) continue;
          if (where.type && row.type !== where.type) continue;
          store.splice(i, 1);
        }
        return { count: before - store.length };
      },
      create: async ({
        data,
      }: {
        data: { source: Row['source']; type: string; metadata?: Record<string, unknown> | null };
      }) => {
        const row: Row = {
          id: `ai-${autoId++}`,
          source: data.source,
          type: data.type,
          metadata: data.metadata ?? null,
        };
        store.push(row);
        return row;
      },
    },
    $transaction: async (
      fn: (tx: unknown) => Promise<{ deleted: number; created: number }>,
    ) => fn(prisma),
  };
  return { prisma, store };
}

const SUMMARY: AiSummary = {
  title: 'Solid scene',
  summary: 'Looks fine.',
  priority: 'low',
  recommendations: ['Re-export with metric units'],
  riskAreas: ['Mesh near origin'],
  clientFriendlySummary: 'Looking good — small clean-up before final delivery.',
};

describe('persistAiSummary', () => {
  it('replaces only previous ai.summary AI issues', async () => {
    const { prisma, store } = makeFakePrisma([
      { id: 'rule-1', source: 'RULE', type: 'scene.geometry.tri-count-heavy' },
      { id: 'manual-1', source: 'MANUAL', type: 'designer.note' },
      { id: 'ai-old', source: 'AI', type: AI_SUMMARY_ISSUE_TYPE, metadata: { stale: true } },
      // Pretend we one day add a second AI issue type — it must survive.
      { id: 'ai-other', source: 'AI', type: 'ai.compliance-hint' },
    ]);

    const result = await persistAiSummary(prisma, 'mv1', SUMMARY, { model: 'claude-opus-4-7' });

    expect(result).toEqual({ deleted: 1, created: 1 });
    const survived = store.map((r) => `${r.source}:${r.type}`).sort();
    expect(survived).toEqual([
      'AI:ai.compliance-hint',
      'AI:ai.summary',
      'MANUAL:designer.note',
      'RULE:scene.geometry.tri-count-heavy',
    ]);

    const aiSummaryRow = store.find((r) => r.type === AI_SUMMARY_ISSUE_TYPE && r.source === 'AI');
    expect(aiSummaryRow?.metadata).toMatchObject({
      priority: 'low',
      recommendations: SUMMARY.recommendations,
      model: 'claude-opus-4-7',
    });
  });

  it('inserts cleanly when no prior AI summary exists', async () => {
    const { prisma, store } = makeFakePrisma([
      { id: 'rule-1', source: 'RULE', type: 'scene.geometry.tri-count-heavy' },
    ]);

    const result = await persistAiSummary(prisma, 'mv1', SUMMARY, { model: 'claude-opus-4-7' });
    expect(result).toEqual({ deleted: 0, created: 1 });
    expect(store).toHaveLength(2);
  });
});
