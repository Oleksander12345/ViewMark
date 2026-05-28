import type { PrismaClient } from '@viewmark/db';

import type { RuleIssueCandidate } from './types';

/**
 * Idempotent: deletes existing RULE-sourced issues for this model version
 * before inserting the new batch. MANUAL and AI issues are untouched so
 * designer-flagged notes survive a reprocess.
 */
export async function persistRuleIssues(
  prisma: PrismaClient,
  modelVersionId: string,
  candidates: RuleIssueCandidate[],
): Promise<{ deleted: number; created: number }> {
  const result = await prisma.$transaction(async (tx) => {
    const deleted = await tx.sceneIssue.deleteMany({
      where: { modelVersionId, source: 'RULE' },
    });
    if (candidates.length === 0) {
      return { deleted: deleted.count, created: 0 };
    }
    const created = await tx.sceneIssue.createMany({
      data: candidates.map((c) => ({
        modelVersionId,
        type: c.type,
        severity: c.severity,
        title: c.title,
        description: c.description,
        meshName: c.meshName ?? null,
        positionJson: c.position
          ? { x: c.position.x, y: c.position.y, z: c.position.z }
          : undefined,
        metadata: (c.metadata ?? undefined) as never,
        source: 'RULE',
      })),
    });
    return { deleted: deleted.count, created: created.count };
  });

  return result;
}
