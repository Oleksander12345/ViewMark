import type { PrismaClient } from '@viewmark/db';

import type { AiSummary } from './types';

export const AI_SUMMARY_ISSUE_TYPE = 'ai.summary' as const;

export type AiSummaryPersistOptions = {
  /** Free-form provenance tag for the dashboard ("claude-opus-4-7"). */
  model: string;
};

export type AiSummaryPersistResult = {
  deleted: number;
  created: number;
};

/**
 * Replace the previous AI-summary issue for this model version, leaving all
 * other issues untouched.
 *
 * Dedup contract:
 *  - Deletes only rows with `source='AI' AND type='ai.summary'`. RULE and
 *    MANUAL issues stay. Other AI issue types stay.
 *  - Runs in a single transaction so partial state (deleted but not yet
 *    re-created) is never visible to dashboard reads.
 */
export async function persistAiSummary(
  prisma: PrismaClient,
  modelVersionId: string,
  summary: AiSummary,
  opts: AiSummaryPersistOptions,
): Promise<AiSummaryPersistResult> {
  return prisma.$transaction(async (tx) => {
    const deleted = await tx.sceneIssue.deleteMany({
      where: {
        modelVersionId,
        source: 'AI',
        type: AI_SUMMARY_ISSUE_TYPE,
      },
    });

    await tx.sceneIssue.create({
      data: {
        modelVersionId,
        type: AI_SUMMARY_ISSUE_TYPE,
        severity: 'INFO',
        status: 'OPEN',
        source: 'AI',
        title: summary.title,
        description: summary.summary,
        meshName: null,
        // positionJson omitted — Prisma's nullable Json field requires
        // either omission or `Prisma.JsonNull`; the column defaults to NULL.
        metadata: {
          priority: summary.priority,
          recommendations: summary.recommendations,
          riskAreas: summary.riskAreas,
          clientFriendlySummary: summary.clientFriendlySummary,
          model: opts.model,
          generatedAt: new Date().toISOString(),
        },
      },
    });

    return { deleted: deleted.count, created: 1 };
  });
}
