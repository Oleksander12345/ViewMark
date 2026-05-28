import type { PrismaClient } from '@viewmark/db';

import type { AiProviderName } from './provider';
import type { AiSummary } from './types';

export const AI_SUMMARY_ISSUE_TYPE = 'ai.summary' as const;

export type AiSummaryPersistOptions = {
  /** Vendor model id ("claude-opus-4-7"). Stored on the issue for provenance. */
  model: string;
  /** Provider tag — 'anthropic' today; reserved so swaps can be tracked later. */
  provider: AiProviderName;
  /** Version of the prompt + input shape that produced this summary. */
  promptVersion: number;
  /** Number of rule/manual issues fed to the AI. Lets us audit summary depth. */
  issueCountUsed: number;
  /** Number of perMesh entries fed to the AI (post-truncation cap). */
  perMeshCountUsed: number;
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
 *    re-created) is never visible to dashboard reads. If the create fails
 *    for any reason, the delete rolls back — the previous valid summary
 *    is preserved.
 *
 * Metadata privacy contract:
 *  - Never stores the rendered prompt, the user message, or any input the
 *    AI was shown. Only the structured outputs + run metadata land here.
 *  - Never stores API keys or any provider secret.
 *  - Never stores absolute paths; the prompt builder is the only place
 *    where path strings appear, and `runAiSummary` does not pass them in.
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
          provider: opts.provider,
          promptVersion: opts.promptVersion,
          issueCountUsed: opts.issueCountUsed,
          perMeshCountUsed: opts.perMeshCountUsed,
          generatedAt: new Date().toISOString(),
        },
      },
    });

    return { deleted: deleted.count, created: 1 };
  });
}
