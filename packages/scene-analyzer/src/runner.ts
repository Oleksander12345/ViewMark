import type { PrismaClient } from '@viewmark/db';
import type { StorageAdapter } from '@viewmark/storage';

import { analyzeBuffer } from './analyzer';
import { persistRuleIssues } from './persist';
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
    const issues = runRules(analysis);
    const persisted = await persistRuleIssues(input.prisma, input.modelVersionId, issues);

    input.onEvent?.('success', {
      modelVersionId: input.modelVersionId,
      processedKey: input.processedKey,
      meshes: analysis.meshCount,
      renderableMeshes: analysis.renderableMeshCount,
      triangles: analysis.triangleCount,
      materials: analysis.materialCount,
      textures: analysis.textureCount,
      issues: issues.length,
      ruleIssuesPersisted: persisted.created,
      ruleIssuesReplaced: persisted.deleted,
    });

    return { ok: true, analysis, issues, persisted };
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
