import { runAiSummary, type AiSummaryProvider } from '@viewmark/ai-summary';
import type { PrismaClient } from '@viewmark/db';
import { runSceneAnalysis } from '@viewmark/scene-analyzer';
import { runScenePackageBuild } from '@viewmark/scene-optimizer';
import type { StorageAdapter } from '@viewmark/storage';
import type { Job } from 'bullmq';

import { prepareGltfArchive } from './gltf-archive';

export type ModelProcessingJobData = {
  modelVersionId: string;
  processingJobId: string;
};

export type ProcessModelJobDeps = {
  job: Job<ModelProcessingJobData>;
  prisma: PrismaClient;
  storage: StorageAdapter;
  aiSummary: AiSummaryProvider;
};

export type ProcessModelResult =
  | { status: 'READY'; processedKey: string; skipped?: boolean }
  | { status: 'FAILED'; error: string };

/**
 * Process a native GLB/GLTF model.
 *
 * MAX uploads are routed to apps/max-converter-worker — if one slips into
 * this queue we no-op with a FAILED state instead of crashing.
 *
 * Guarantees:
 *  - Idempotent: re-enqueueing a READY version is a no-op.
 *  - Failure persists errorMessage on both ModelVersion and ProcessingJob.
 *  - READY is only flipped after we've verified the processed asset exists.
 *
 * The future glTF optimization pipeline (gltf-transform, meshopt, Draco,
 * KTX2) slots in between the existence check and the final READY transition.
 */
export async function processModelJob({
  job,
  prisma,
  storage,
  aiSummary,
}: ProcessModelJobDeps): Promise<ProcessModelResult> {
  const { modelVersionId, processingJobId } = job.data;

  const mv = await prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
  if (!mv) {
    const error = `ModelVersion ${modelVersionId} not found`;
    await prisma.processingJob
      .update({
        where: { id: processingJobId },
        data: { status: 'FAILED', finishedAt: new Date(), errorMessage: error },
      })
      .catch(() => {});
    throw new Error(error);
  }

  // Locate the GLB to optimize. Native GLB/GLTF uploads ARE the GLB
  // (`originalKey`); converted formats (MAX) carry their GLB at `processedKey`,
  // written by the max-converter before it hands the version off to this queue.
  // GLTF_ARCHIVE zips are packed into a GLB by a pre-step below.
  // A MAX version with no `processedKey` reached us before conversion — fail.
  const isNative = mv.sourceFormat === 'GLB' || mv.sourceFormat === 'GLTF';
  const isGltfArchive = mv.sourceFormat === 'GLTF_ARCHIVE';
  let glbKey = isNative ? mv.originalKey : mv.processedKey;
  if (!glbKey && !isGltfArchive) {
    const error = `No GLB to optimize for ${mv.sourceFormat} (processedKey missing — not converted yet?)`;
    await prisma.$transaction([
      prisma.modelVersion.update({
        where: { id: modelVersionId },
        data: { status: 'FAILED', errorMessage: error },
      }),
      prisma.processingJob.update({
        where: { id: processingJobId },
        data: { status: 'FAILED', finishedAt: new Date(), errorMessage: error },
      }),
    ]);
    throw new Error(error);
  }

  // Idempotency: already READY and the asset is still present → no-op.
  if (mv.status === 'READY' && mv.processedKey) {
    const stillThere = await storage.exists(mv.processedKey);
    if (stillThere) {
      await prisma.processingJob.update({
        where: { id: processingJobId },
        data: {
          status: 'COMPLETED',
          finishedAt: new Date(),
          result: { skipped: true, reason: 'already-ready' },
        },
      });
      return { status: 'READY', processedKey: mv.processedKey, skipped: true };
    }
  }

  await prisma.$transaction([
    prisma.processingJob.update({
      where: { id: processingJobId },
      data: {
        status: 'RUNNING',
        startedAt: new Date(),
        attempts: { increment: 1 },
        errorMessage: null,
      },
    }),
    prisma.modelVersion.update({
      where: { id: modelVersionId },
      data: { status: 'OPTIMIZING', errorMessage: null },
    }),
  ]);

  try {
    // GLTF_ARCHIVE pre-step: extract the zip + pack scene.gltf/.glb + sidecars
    // into one self-contained GLB at the canonical processed key. From here on
    // the pipeline treats it exactly like a converted upload.
    let gltfArchiveDiagnostics:
      | {
          sceneEntry: string;
          archiveFileCount: number;
          rejectedEntries: number;
          processedSize: number;
        }
      | undefined;
    if (isGltfArchive && !glbKey) {
      const packed = await prepareGltfArchive({
        storage,
        originalKey: mv.originalKey,
        projectId: mv.projectId,
        modelVersionId,
        env: process.env,
      });
      glbKey = packed.processedKey;
      gltfArchiveDiagnostics = { ...packed.diagnostics, processedSize: packed.processedSize };
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          tag: 'glb-worker',
          event: 'gltf-archive.packed',
          modelVersionId,
          ...gltfArchiveDiagnostics,
        }),
      );
    }
    if (!glbKey) {
      throw new Error(`No GLB to optimize for ${mv.sourceFormat}`);
    }

    const glbExists = await storage.exists(glbKey);
    if (!glbExists) {
      throw new Error(`GLB missing in storage: ${glbKey}`);
    }
    const glbObject = await storage.get(glbKey);
    if (!glbObject.size) {
      throw new Error(`GLB is empty: ${glbKey}`);
    }
    glbObject.body.destroy();

    // The GLB is the processed asset (native upload) or the converter's output
    // (MAX / the archive pre-step). The scene package is built from it below.
    const processedKey = glbKey;

    const result = {
      bytesIn: mv.originalSize,
      bytesOut: glbObject.size,
      optimizationsApplied: [] as string[],
      ...(gltfArchiveDiagnostics ? { gltfArchive: gltfArchiveDiagnostics } : {}),
    };

    await prisma.$transaction([
      prisma.modelVersion.update({
        where: { id: modelVersionId },
        data: {
          status: 'READY',
          processedKey,
          metadata: result,
          errorMessage: null,
          // Native GLB/GLTF is a passthrough; for converted formats keep the
          // provider the converter already recorded (e.g. MAXSCRIPT_3DSMAXBATCH).
          // GLTF_ARCHIVE is native glTF content we packed ourselves.
          ...(isNative || isGltfArchive
            ? { conversionProvider: 'NATIVE_GLB_PASSTHROUGH' as const }
            : {}),
        },
      }),
      prisma.processingJob.update({
        where: { id: processingJobId },
        data: { status: 'COMPLETED', finishedAt: new Date(), result, errorMessage: null },
      }),
      prisma.project.update({
        where: { id: mv.projectId },
        data: { activeModelVersionId: modelVersionId },
      }),
    ]);

    // Non-fatal: a failure here is logged and stored as a single INFO issue.
    // The model version stays READY either way.
    const sceneResult = await runSceneAnalysis({
      prisma,
      storage,
      modelVersionId,
      processedKey,
      format: mv.sourceFormat === 'GLTF' ? 'GLTF' : 'GLB',
      onEvent: (event, payload) => {
        // eslint-disable-next-line no-console
        console.log(JSON.stringify({ ts: new Date().toISOString(), tag: 'glb-worker', event: `scene-analysis.${event}`, ...payload }));
      },
    });

    // Build the WebGPU-native scene package (manifest + chunks). This is the
    // VIEWABLE asset and is INDEPENDENT of QA analysis — a scene-analysis
    // failure (e.g. an unsupported extension) must not leave the model without
    // a viewable package. Best-effort: failures set `viewerAssetError` and
    // don't block READY.
    // Split-export MAX: the converter wrote each part's key onto metadata.
    // Optimize every part and merge their packages. Absent → single processedKey.
    const conversionParts = readConversionParts(mv.metadata);

    await runScenePackageBuild({
      prisma,
      storage,
      modelVersionId,
      processedKey,
      ...(conversionParts.length > 0 ? { processedKeys: conversionParts } : {}),
      // streaming omitted → runScenePackageBuild auto-resolves per part from
      // VIEWMARK_STREAMING + on-disk size: large GLBs stream (flat RAM), small
      // ones stay buffered (weld-optimal). Falls back to buffered for geometry
      // the streaming reader can't handle.
      onEvent: (event, payload) => {
        // eslint-disable-next-line no-console
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            tag: 'glb-worker',
            event: `scene-package.${event}`,
            ...payload,
          }),
        );
      },
    });

    // AI summary needs the analysis output, so it only runs when analysis
    // succeeded. Best-effort: never throws; skipped cleanly when disabled.
    if (sceneResult.ok) {
      await runAiSummary({
        prisma,
        provider: aiSummary,
        modelVersionId,
        sourceFormat: mv.sourceFormat,
        conversionProvider: 'NATIVE_GLB_PASSTHROUGH',
        conversionErrorMessage: null,
        analysis: sceneResult.persistable,
        issues: sceneResult.issues,
        missingTextureSamples: sceneResult.missingTextures ?? [],
        missingTextureCount: sceneResult.missingTextures?.length ?? null,
        onEvent: (event) => {
          // eslint-disable-next-line no-console
          console.log(
            JSON.stringify({
              ts: new Date().toISOString(),
              tag: 'glb-worker',
              event: `ai-summary.${event.kind}`,
              modelVersionId,
              ...event,
            }),
          );
        },
      });
    }

    return { status: 'READY', processedKey };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.$transaction([
      prisma.modelVersion.update({
        where: { id: modelVersionId },
        data: { status: 'FAILED', errorMessage: message },
      }),
      prisma.processingJob.update({
        where: { id: processingJobId },
        data: { status: 'FAILED', finishedAt: new Date(), errorMessage: message },
      }),
    ]);
    throw err;
  }
}

/**
 * Read split-export part keys off ModelVersion.metadata (written by the
 * max-converter as `conversionParts`). Returns [] when absent/invalid so the
 * caller falls back to the single `processedKey`.
 */
function readConversionParts(metadata: unknown): string[] {
  if (!metadata || typeof metadata !== 'object') return [];
  const raw = (metadata as Record<string, unknown>).conversionParts;
  if (!Array.isArray(raw)) return [];
  return raw.filter((k): k is string => typeof k === 'string' && k.length > 0);
}
