import type { PrismaClient, Prisma } from '@viewmark/db';

export const MAX_AI_SUMMARY_ERROR_MESSAGE = 500;

export type AiSummaryErrorRecord = {
  message: string;
  generatedAt: string;
  model: string | null;
};

/**
 * Write an `aiSummaryError` marker into `ModelVersion.metadata` without
 * clobbering existing keys (sceneAnalysis, runResult, etc.).
 *
 * The worker has already written its own runResult into metadata, and the
 * scene-analyzer has its own snapshot there — we only touch the single
 * field. The truncation cap matches scene-analyzer's `redactPossiblePaths`
 * (rough belt-and-braces against host paths in upstream error strings).
 */
export async function recordAiSummaryError(
  prisma: PrismaClient,
  modelVersionId: string,
  message: string,
  model: string | null,
): Promise<void> {
  const existing = await readMetadata(prisma, modelVersionId);
  const next: Record<string, unknown> = {
    ...existing,
    aiSummaryError: {
      message: truncate(message, MAX_AI_SUMMARY_ERROR_MESSAGE),
      generatedAt: new Date().toISOString(),
      model,
    } satisfies AiSummaryErrorRecord,
  };
  await prisma.modelVersion.update({
    where: { id: modelVersionId },
    data: { metadata: next as Prisma.InputJsonValue },
  });
}

/**
 * Clear the marker after a subsequent run succeeds. Called from the runner
 * on success so the dashboard stops showing stale failure state.
 */
export async function clearAiSummaryError(
  prisma: PrismaClient,
  modelVersionId: string,
): Promise<void> {
  const existing = await readMetadata(prisma, modelVersionId);
  if (!('aiSummaryError' in existing)) return;
  const { aiSummaryError: _drop, ...rest } = existing;
  void _drop;
  await prisma.modelVersion.update({
    where: { id: modelVersionId },
    data: { metadata: rest as Prisma.InputJsonValue },
  });
}

async function readMetadata(
  prisma: PrismaClient,
  modelVersionId: string,
): Promise<Record<string, unknown>> {
  const row = await prisma.modelVersion.findUnique({
    where: { id: modelVersionId },
    select: { metadata: true },
  });
  if (
    !row ||
    row.metadata == null ||
    typeof row.metadata !== 'object' ||
    Array.isArray(row.metadata)
  ) {
    return {};
  }
  return row.metadata as Record<string, unknown>;
}

function truncate(input: string, max: number): string {
  if (input.length <= max) return input;
  return input.slice(0, max - 1) + '…';
}
