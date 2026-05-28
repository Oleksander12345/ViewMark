import { describe, expect, it } from 'vitest';

import { persistRuleIssues } from '../src/persist';
import type { RuleIssueCandidate } from '../src/types';

/**
 * Tiny in-memory Prisma fake — just enough to exercise the
 * delete-then-create-RULE-issues flow.
 */
function makeFakePrisma(initial: Array<{ id: string; source: 'RULE' | 'AI' | 'MANUAL' }>) {
  const store = initial.map((i) => ({ ...i }));
  let autoId = 100;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    sceneIssue: {
      deleteMany: async ({ where }: { where: { modelVersionId: string; source: string } }) => {
        const before = store.length;
        for (let i = store.length - 1; i >= 0; i--) {
          if (store[i]!.source === where.source) store.splice(i, 1);
        }
        return { count: before - store.length };
      },
      createMany: async ({ data }: { data: Array<{ source: 'RULE' | 'AI' | 'MANUAL' }> }) => {
        for (const row of data) {
          store.push({ id: `mv-${autoId++}`, source: row.source });
        }
        return { count: data.length };
      },
    },
    $transaction: async (
      fn: (tx: unknown) => Promise<{ deleted: number; created: number }>,
    ) => fn(prisma),
  };
  return { prisma, store };
}

const candidate: RuleIssueCandidate = {
  type: 'scene.geometry.tri-count-heavy',
  severity: 'WARNING',
  title: 'Heavy geometry',
  description: 'too many tris',
};

describe('persistRuleIssues', () => {
  it('replaces existing RULE issues only — MANUAL and AI survive', async () => {
    const { prisma, store } = makeFakePrisma([
      { id: 'old-rule', source: 'RULE' },
      { id: 'manual', source: 'MANUAL' },
      { id: 'ai', source: 'AI' },
    ]);

    const res = await persistRuleIssues(prisma, 'mv1', [candidate, { ...candidate, type: 'scene.materials.none', severity: 'INFO' }]);

    expect(res).toEqual({ deleted: 1, created: 2 });
    const sources = store.map((s) => s.source).sort();
    expect(sources).toEqual(['AI', 'MANUAL', 'RULE', 'RULE']);
  });

  it('deletes prior RULE issues even when the new batch is empty', async () => {
    const { prisma, store } = makeFakePrisma([
      { id: 'r1', source: 'RULE' },
      { id: 'r2', source: 'RULE' },
      { id: 'manual', source: 'MANUAL' },
    ]);

    const res = await persistRuleIssues(prisma, 'mv1', []);

    expect(res).toEqual({ deleted: 2, created: 0 });
    expect(store).toEqual([{ id: 'manual', source: 'MANUAL' }]);
  });
});
