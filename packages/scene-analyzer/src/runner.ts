import type { PrismaClient } from '@viewmark/db';
import {
  buildProcessingPlan,
  extractSceneMetadataFacts,
  type AnalyzerDepth,
  type ProcessingPlan,
  type SceneMetadataFacts,
} from '@viewmark/shared';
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
  metadataFacts?: SceneMetadataFacts;
  processingPlan?: ProcessingPlan;
  /**
   * Optional callback for structured logging from the calling worker.
   * Receives a short event name plus a payload — never secrets.
   */
  onEvent?: (event: 'success' | 'failure' | 'skipped', payload: Record<string, unknown>) => void;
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
  | {
      ok: false;
      error: string;
      /** True when analysis was size-gated, not broken — see SCENE_ANALYSIS_MAX_BYTES. */
      skipped?: boolean;
    };

/**
 * Default size gate for analysis. The analyzer buffers the WHOLE GLB plus a
 * gltf-transform Document on top (~3× the file), so on a 16 GB node a 2 GB
 * GLB would exhaust the machine before the (streaming-capable) optimizer even
 * runs. Analysis is best-effort QA that must never block READY — past the
 * gate we skip it with a visible INFO issue instead of OOMing the host.
 */
export const DEFAULT_ANALYSIS_MAX_BYTES = 1024 * 1024 * 1024; // 1 GB

/** Resolve `SCENE_ANALYSIS_MAX_BYTES`: 0/negative disables the gate; garbage → default. */
export function analysisSizeLimitBytes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SCENE_ANALYSIS_MAX_BYTES;
  if (raw === undefined || raw === '') return DEFAULT_ANALYSIS_MAX_BYTES;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_ANALYSIS_MAX_BYTES;
  return Math.max(0, Math.floor(n));
}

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
    // Size gate BEFORE buffering: the GLB lands fully in RAM below (plus a
    // gltf-transform Document on top), so for very large scenes skipping is
    // the difference between "no QA report" and "the host runs out of memory".
    const metadataFacts = input.metadataFacts ?? (await readMetadataFacts(input));
    const processingPlan =
      input.processingPlan ?? (metadataFacts ? buildProcessingPlan(metadataFacts) : undefined);
    if (processingPlan && processingPlan.analyzerDepth !== 'full') {
      const obj = await input.storage.get(input.processedKey);
      obj.body.destroy();
      return await skipPlannedDegradedAnalysis(input, obj.size, processingPlan, metadataFacts);
    }

    const limitBytes = analysisSizeLimitBytes();
    const obj = await input.storage.get(input.processedKey);
    if (limitBytes > 0 && obj.size > limitBytes) {
      obj.body.destroy();
      return await skipOversizedAnalysis(input, obj.size, limitBytes);
    }
    const buffer = await collectBody(obj.body);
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

async function readMetadataFacts(
  input: RunSceneAnalysisInput,
): Promise<SceneMetadataFacts | undefined> {
  try {
    const head = await input.storage.get(input.processedKey);
    head.body.destroy();
    return await extractSceneMetadataFacts({
      getRange: (start, length) => input.storage.getRange(input.processedKey, start, length),
      source: {
        storageKey: input.processedKey,
        sizeBytes: head.size,
        format: input.format === 'GLTF' ? 'gltf' : 'glb',
      },
    });
  } catch {
    return undefined;
  }
}

/**
 * Record a size-gated skip: one INFO issue so the dashboard explains why
 * there is no QA report, a structured `skipped` event for worker logs, and
 * an `ok: false, skipped: true` result so callers gate AI summary etc. the
 * same way they do for failures. Deliberately does NOT write
 * `sceneAnalysisError` metadata — nothing failed.
 */
async function skipOversizedAnalysis(
  input: RunSceneAnalysisInput,
  sizeBytes: number,
  limitBytes: number,
): Promise<RunSceneAnalysisResult> {
  const sizeMb = Math.round(sizeBytes / 1024 / 1024);
  const limitMb = Math.round(limitBytes / 1024 / 1024);
  const message =
    `Scene analysis skipped: the GLB is ${sizeMb} MB, over the ${limitMb} MB analysis limit ` +
    `(SCENE_ANALYSIS_MAX_BYTES). The model is still fully viewable.`;
  try {
    await persistRuleIssues(input.prisma, input.modelVersionId, [
      {
        type: 'scene.analysis.skipped',
        severity: 'INFO',
        title: 'Scene analysis skipped (model too large)',
        description: message,
        metadata: { sizeBytes, limitBytes },
      },
    ]);
  } catch {
    // Best effort — the skip itself must never become a failure.
  }
  input.onEvent?.('skipped', {
    modelVersionId: input.modelVersionId,
    processedKey: input.processedKey,
    sizeBytes,
    limitBytes,
  });
  return { ok: false, error: message, skipped: true };
}

async function skipPlannedDegradedAnalysis(
  input: RunSceneAnalysisInput,
  sizeBytes: number,
  processingPlan: ProcessingPlan,
  metadataFacts: SceneMetadataFacts | undefined,
): Promise<RunSceneAnalysisResult> {
  const skippedChecks = skippedChecksForDepth(processingPlan.analyzerDepth);
  const skipReasons =
    processingPlan.reasonCodes.length > 0
      ? processingPlan.reasonCodes
      : ['processing-plan.degraded-analysis'];
  const message =
    `Scene analysis ran in ${processingPlan.analyzerDepth} mode; skipped ${skippedChecks.join(', ')}.`;
  const metadata = {
    plannedAnalyzerDepth: processingPlan.analyzerDepth,
    actualAnalyzerDepth: processingPlan.analyzerDepth,
    skippedChecks,
    skipReasons,
    sizeBytes,
    metadataSummary: {
      estimateConfidence: metadataFacts?.estimateConfidence ?? 'low',
      riskSignals: metadataFacts?.riskSignals ?? [],
    },
  };
  try {
    await persistRuleIssues(input.prisma, input.modelVersionId, [
      {
        type: 'scene.analysis.degraded',
        severity: 'INFO',
        title: 'Scene analysis ran in degraded mode',
        description: message,
        metadata,
      },
    ]);
  } catch {
    // Best effort — degraded analysis must not become a processing failure.
  }
  input.onEvent?.('skipped', {
    modelVersionId: input.modelVersionId,
    processedKey: input.processedKey,
    plannedAnalyzerDepth: processingPlan.analyzerDepth,
    actualAnalyzerDepth: processingPlan.analyzerDepth,
    skippedChecks,
    skipReasons,
    metadataSummary: metadata.metadataSummary,
  });
  return { ok: false, error: message, skipped: true };
}

function skippedChecksForDepth(depth: AnalyzerDepth): string[] {
  if (depth === 'full') return [];
  if (depth === 'lightweight') return ['expensive-geometry-checks'];
  if (depth === 'skip_expensive_geometry_checks') return ['expensive-geometry-checks'];
  return ['full-gltf-transform-analysis'];
}

async function collectBody(body: AsyncIterable<unknown>): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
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
