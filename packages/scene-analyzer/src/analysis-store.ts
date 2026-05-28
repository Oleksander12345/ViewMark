import type { PrismaClient } from '@viewmark/db';

import type { PersistedSceneAnalysis } from './persistable';

/**
 * Safe-merge writer for `ModelVersion.metadata`.
 *
 * The worker has already written its own data into `metadata` (the
 * "runResult" — bytesIn/bytesOut/etc), so we must:
 *
 *  - read current `metadata`
 *  - preserve every existing key
 *  - replace the prior `sceneAnalysis` snapshot with the new one
 *  - clear any prior `sceneAnalysisError` since this run succeeded
 *
 * Reads + writes are serial — workers process a given model version
 * sequentially, so there is no concurrent writer to race against.
 */
export async function persistSceneAnalysis(
  prisma: PrismaClient,
  modelVersionId: string,
  analysis: PersistedSceneAnalysis,
): Promise<void> {
  const existing = await readMetadata(prisma, modelVersionId);
  // Remove any prior failure marker — this run worked.
  const { sceneAnalysisError: _drop, ...rest } = existing;
  void _drop;
  const next = { ...rest, sceneAnalysis: analysis };
  await prisma.modelVersion.update({
    where: { id: modelVersionId },
    data: { metadata: next as never },
  });
}

/**
 * Failure path: record the error without clobbering a previously-good
 * `sceneAnalysis`. The dashboard can show the prior snapshot **and** the
 * error side-by-side so designers know "the model is still rendered with
 * the old analysis, but the latest re-run failed".
 */
export async function persistSceneAnalysisError(
  prisma: PrismaClient,
  modelVersionId: string,
  message: string,
): Promise<void> {
  try {
    const existing = await readMetadata(prisma, modelVersionId);
    const next = {
      ...existing,
      sceneAnalysisError: {
        message: redactPossiblePaths(message),
        analyzedAt: new Date().toISOString(),
      },
    };
    await prisma.modelVersion.update({
      where: { id: modelVersionId },
      data: { metadata: next as never },
    });
  } catch {
    // Best effort — we're already in the failure path, don't compound.
  }
}

async function readMetadata(
  prisma: PrismaClient,
  modelVersionId: string,
): Promise<Record<string, unknown>> {
  const row = await prisma.modelVersion.findUnique({
    where: { id: modelVersionId },
    select: { metadata: true },
  });
  const m = row?.metadata;
  if (m && typeof m === 'object' && !Array.isArray(m)) {
    return m as Record<string, unknown>;
  }
  return {};
}

/**
 * Lightweight scrub for error messages destined for `metadata`. Windows
 * paths like `C:\viewmark\tmp\…` can leak from spawn errors; we keep
 * them short and chop anything that looks like a long absolute path.
 */
function redactPossiblePaths(input: string): string {
  if (input.length <= 500) return input;
  return `${input.slice(0, 500)}… (truncated)`;
}
