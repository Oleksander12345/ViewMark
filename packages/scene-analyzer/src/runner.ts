import type { PrismaClient } from '@viewmark/db';
import type { StorageAdapter } from '@viewmark/storage';

import { analyzeBuffer } from './analyzer';
import { persistSceneAnalysis, persistSceneAnalysisError } from './analysis-store';
import { persistRuleIssues } from './persist';
import { buildPersistableAnalysis, type PersistedSceneAnalysis } from './persistable';
import { runRules } from './rules';
import type { RuleIssueCandidate, SceneAnalysisResult } from './types';

export type RunSceneAnalysisInput = {
  prisma: PrismaClient;
  storage: StorageAdapter;
  modelVersionId: string;
  processedKey: string;
  /** GLB for converted assets and most native uploads; GLTF for .gltf passthroughs. */
  format: 'GLB' | 'GLTF';
  /**
   * Optional callback for structured logging from the calling worker.
   * Receives a short event name plus a payload — never secrets.
   */
  onEvent?: (event: 'success' | 'failure', payload: Record<string, unknown>) => void;
};

export type RunSceneAnalysisResult =
  | {
      ok: true;
      analysis: SceneAnalysisResult;
      /** Capped, dashboard-safe snapshot — what we wrote to ModelVersion.metadata. */
      persistable: PersistedSceneAnalysis;
      /** Side-channel missing-texture list as seen from the latest ProcessingJob. */
      missingTextures: string[] | null;
      issues: RuleIssueCandidate[];
      persisted: { deleted: number; created: number };
    }
  | { ok: false; error: string };

/**
 * Top-level entry point used by both workers (apps/worker for native GLB
 * and apps/max-converter-worker for converted .max).
 *
 * Failure mode is non-fatal: a thrown error becomes an `ok: false` result,
 * the caller logs it and may persist a single INFO `scene.analysis.failed`
 * issue. The ModelVersion stays READY either way.
 */
export async function runSceneAnalysis(
  input: RunSceneAnalysisInput,
): Promise<RunSceneAnalysisResult> {
  try {
    const buffer = await readObjectBuffer(input.storage, input.processedKey);
    const analysis = await analyzeBuffer(buffer, {
      fileSize: buffer.byteLength,
      format: input.format,
    });
    // Side-channel data the analyzer can't extract from the GLB: today
    // just the missing-texture list from the MAXScript report.
    const missingTextures = await readMissingTextures(
      input.prisma,
      input.modelVersionId,
    );
    // Run rules against the FULL in-memory analysis, then persist the
    // sanitized (possibly capped) snapshot separately. This means the
    // dashboard's `metadata.sceneAnalysis` can be capped without ever
    // affecting which issues land in DB.
    const issues = runRules(analysis, { missingTextures });
    const persisted = await persistRuleIssues(input.prisma, input.modelVersionId, issues);
    const persistable = buildPersistableAnalysis(analysis);
    await persistSceneAnalysis(input.prisma, input.modelVersionId, persistable);

    input.onEvent?.('success', {
      modelVersionId: input.modelVersionId,
      processedKey: input.processedKey,
      meshes: analysis.meshCount,
      renderableMeshes: analysis.renderableMeshCount,
      triangles: analysis.triangleCount,
      materials: analysis.materialCount,
      textures: analysis.textureCount,
      perMeshEntries: analysis.perMesh.length,
      perMeshPersisted: persistable.perMesh.length,
      perMeshTruncated: persistable.perMeshTruncated,
      performance: persistable.summary.performance,
      missingTextures: missingTextures?.length ?? 0,
      issues: issues.length,
      ruleIssuesPersisted: persisted.created,
      ruleIssuesReplaced: persisted.deleted,
    });

    return { ok: true, analysis, persistable, missingTextures, issues, persisted };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    input.onEvent?.('failure', {
      modelVersionId: input.modelVersionId,
      processedKey: input.processedKey,
      message,
    });

    // Persist a single "analysis failed" issue so the dashboard surfaces it.
    // We don't fail the model version itself.
    try {
      await persistRuleIssues(input.prisma, input.modelVersionId, [
        {
          type: 'scene.analysis.failed',
          severity: 'INFO',
          title: 'Scene analysis failed',
          description: `The automatic scene checks could not run on this model. Reason: ${message}`,
          metadata: { message },
        },
      ]);
    } catch {
      // Best effort — we already failed once, don't compound the error.
    }

    // Record the failure on ModelVersion.metadata WITHOUT clobbering any
    // prior good snapshot. The dashboard then shows "last successful
    // analysis: X" plus "latest re-run failed: <reason>".
    await persistSceneAnalysisError(input.prisma, input.modelVersionId, message);

    return { ok: false, error: message };
  }
}

async function readObjectBuffer(storage: StorageAdapter, key: string): Promise<Uint8Array> {
  const obj = await storage.get(key);
  const chunks: Buffer[] = [];
  for await (const chunk of obj.body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Look at the most recent ProcessingJob for this model version. The
 * MAXScript export records `missingTextures` under `metadata.notes` when
 * running in windows-local mode; we fall back to the older
 * `metadata.report.missingTextures` shape and to `metadata.missingTextures`
 * so the rule survives layout drift.
 *
 * Returns `null` (not `[]`) when the field isn't present at all, so the
 * rule engine can distinguish "no MAXScript report" from "report ran,
 * no textures missing".
 */
export async function readMissingTextures(
  prisma: PrismaClient,
  modelVersionId: string,
): Promise<string[] | null> {
  try {
    const job = await prisma.processingJob.findFirst({
      where: { modelVersionId },
      orderBy: { createdAt: 'desc' },
      select: { metadata: true },
    });
    if (!job?.metadata || typeof job.metadata !== 'object' || Array.isArray(job.metadata)) {
      return null;
    }
    return extractMissingTextures(job.metadata as Record<string, unknown>);
  } catch {
    return null;
  }
}

function extractMissingTextures(meta: Record<string, unknown>): string[] | null {
  const candidates: unknown[] = [];

  // metadata.notes.missingTextures — current MAXScript shape.
  const notes = meta.notes;
  if (notes && typeof notes === 'object' && !Array.isArray(notes)) {
    const v = (notes as Record<string, unknown>).missingTextures;
    if (Array.isArray(v)) candidates.push(...v);
  }
  // metadata.report.missingTextures — alternate older shape.
  const report = meta.report;
  if (report && typeof report === 'object' && !Array.isArray(report)) {
    const v = (report as Record<string, unknown>).missingTextures;
    if (Array.isArray(v)) candidates.push(...v);
  }
  // metadata.missingTextures — defensive fallback.
  if (Array.isArray(meta.missingTextures)) {
    candidates.push(...(meta.missingTextures as unknown[]));
  }

  const strings = candidates.filter((v): v is string => typeof v === 'string' && v.length > 0);
  // Deduplicate (different shapes can list the same texture).
  const unique = Array.from(new Set(strings));
  return unique.length === candidates.length || unique.length > 0 ? unique : null;
}
