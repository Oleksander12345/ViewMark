import { runAiSummary, type AiSummaryProvider } from '@viewmark/ai-summary';
import { recordProcessingEvent, type PrismaClient } from '@viewmark/db';
import type { TraceCarrier } from '@viewmark/observability';
import { parseManifest } from '@viewmark/scene';
import { runSceneAnalysis } from '@viewmark/scene-analyzer';
import { runScenePackageBuild } from '@viewmark/scene-optimizer';
import {
  buildProcessingPlan,
  checkRuntimeMemorySafety,
  extractSceneMetadataFacts,
  memoryClassOf,
  MODEL_PROCESSING_HEAVY_QUEUE,
  QUEUE_NAMES,
  resolveProcessingRoute,
  type MemoryClass,
  type ProcessingPlan,
  type ProcessingRoute,
  type SceneMetadataFacts,
} from '@viewmark/shared';
import type { StorageAdapter } from '@viewmark/storage';
import { prepareViewerGzip } from '@viewmark/viewer-assets';
import type { Job } from 'bullmq';
import { posix as pathPosix } from 'node:path';

import {
  isMemoryRecheckEnabled,
  readMemoryAdmissionContext,
  readProcessingRouteFlags,
} from '../memory-context';
import { startProcessingMemoryWatchdog, type ProcessingMemoryWatchdog } from '../memory-watchdog';
import { prepareGltfArchive } from './gltf-archive';

export type ModelProcessingJobData = {
  modelVersionId: string;
  processingJobId: string;
  processId?: string;
  actorCorrelationId?: string;
  traceContext?: TraceCarrier;
};

/** Which lane this worker runs in. The normal lane hands heavy jobs off to the
 *  heavy queue; the heavy lane processes them inline (no re-hand-off). */
export type ProcessModelLane = 'normal' | 'heavy';

export type ProcessModelJobDeps = {
  job: Job<ModelProcessingJobData>;
  prisma: PrismaClient;
  storage: StorageAdapter;
  aiSummary: AiSummaryProvider;
  /** Defaults to 'normal'. */
  lane?: ProcessModelLane;
  /** Producer to hand a heavy job to the heavy queue (normal lane only). */
  enqueueToHeavyLane?: (data: ModelProcessingJobData) => Promise<void>;
};

export type ProcessModelResult =
  | { status: 'READY'; processedKey: string; skipped?: boolean }
  | { status: 'REQUIRES_ATTENTION'; reason: string }
  | { status: 'HANDED_OFF'; queueName?: string }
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
  lane = 'normal',
  enqueueToHeavyLane,
}: ProcessModelJobDeps): Promise<ProcessModelResult> {
  const { modelVersionId, processingJobId } = job.data;
  let watchdog: ProcessingMemoryWatchdog | null = null;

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
    const viewerReady = stillThere
      ? await verifyViewerPackage(storage, mv.metadata)
          .then(() => true)
          .catch(() => false)
      : false;
    if (stillThere && viewerReady) {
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
  await recordProcessingEvent(prisma, {
    processingJobId,
    modelVersionId,
    projectId: mv.projectId,
    eventType: 'started',
    workerName: 'model-processing-worker',
    queueName: 'model-processing',
    bullmqJobId: job.id ? String(job.id) : null,
    step: 'optimize',
    attempt: job.attemptsMade,
    status: 'RUNNING',
  });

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
    const metadataFacts = await readMetadataFacts(storage, glbKey, glbObject.size);
    // Admission decision with a real RAM snapshot taken at job start. The plan
    // chooses fast in-memory vs (future) external merge by ESTIMATED PEAK vs
    // available budget — never by file size alone.
    const processingPlan = metadataFacts
      ? buildProcessingPlan(metadataFacts, readMemoryAdmissionContext(process.env))
      : undefined;
    if (processingPlan?.decision === 'REJECT') {
      throw new Error(
        `Processing plan rejected the scene: ${processingPlan.reasonCodes.join(', ') || 'invalid metadata'}`,
      );
    }
    // C3 — turn the admission decision into a runtime action.
    const routeFlags = readProcessingRouteFlags(process.env);
    let processingRoute: ProcessingRoute | undefined;
    if (processingPlan) {
      processingRoute = resolveProcessingRoute(processingPlan, routeFlags);
      // >5GB/manual is out of the supported envelope, and external-merge with no
      // executor enabled → controlled REQUIRES_ATTENTION, never the old RAM-heavy
      // in-memory path. (REJECT was already thrown above.)
      if (processingRoute.action === 'requires_attention') {
        await markRequiresAttention(prisma, {
          modelVersionId,
          processingJobId,
          projectId: mv.projectId,
          attempt: job.attemptsMade,
          reason: processingRoute.reason,
          plan: processingPlan,
          queueName: processingRoute.queueName,
          memoryClass: processingRoute.memoryClass,
        });
        return { status: 'REQUIRES_ATTENTION', reason: processingRoute.reason };
      }

      // Heavy lane hand-off: the NORMAL worker re-enqueues a heavy job onto the
      // serialized heavy queue (concurrency 1) and stops, so it never runs heavy
      // bounded-memory work inline and never blocks normal throughput. The heavy
      // worker (lane='heavy') processes it inline. The queue name is persisted so
      // the C1 reconciler re-enqueues to the heavy lane, not the default.
      if (processingRoute.action === 'process_heavy' && lane === 'normal' && enqueueToHeavyLane) {
        const heavyQueueName = processingRoute.queueName ?? MODEL_PROCESSING_HEAVY_QUEUE;
        await handOffToHeavyLane(prisma, {
          modelVersionId,
          processingJobId,
          projectId: mv.projectId,
          attempt: job.attemptsMade,
          queueName: heavyQueueName,
        });
        try {
          await enqueueToHeavyLane(job.data);
        } catch {
          // DB row is QUEUED with queueName=heavy → the reconciler re-enqueues it
          // to the heavy lane. Don't fail the job over a transient enqueue error.
        }
        return { status: 'HANDED_OFF', queueName: heavyQueueName };
      }
    }

    // External Merge (Phase 6): bounded-memory multi-part merge for RAM-risky
    // scenes, when enabled. Its peak is bounded by one part — NOT by the plan's
    // estimatedPeak — so it deliberately bypasses the fast-path recheck below.
    const useExternalMerge =
      routeFlags.externalMergeEnabled &&
      processingPlan?.optimizerPolicy === 'require_external_merge';

    // Worker-side capacity recheck (fast in-memory path only): re-confirm the
    // job's estimated peak fits the worker's budget (total RAM − floor, or a
    // configured budget) before the expensive step. Live free-RAM pressure is
    // guarded separately by the runtime watchdog, not here.
    if (
      !useExternalMerge &&
      processingPlan?.estimatedPeakMemoryMb !== undefined &&
      isMemoryRecheckEnabled(process.env)
    ) {
      const recheck = checkRuntimeMemorySafety(
        processingPlan.estimatedPeakMemoryMb,
        readMemoryAdmissionContext(process.env),
      );
      if (!recheck.safe) {
        await markRequiresAttention(prisma, {
          modelVersionId,
          processingJobId,
          projectId: mv.projectId,
          attempt: job.attemptsMade,
          reason: recheck.reason,
          plan: processingPlan,
          queueName: processingRoute?.queueName,
          memoryClass: processingRoute?.memoryClass ?? memoryClassOf(processingPlan),
        });
        return { status: 'REQUIRES_ATTENTION', reason: recheck.reason };
      }
    }

    // The GLB is the processed asset (native upload) or the converter's output
    // (MAX / the archive pre-step). The scene package is built from it below.
    const processedKey = glbKey;

    const result = {
      bytesIn: mv.originalSize,
      bytesOut: glbObject.size,
      optimizationsApplied: [] as string[],
      ...(metadataFacts
        ? {
            metadataFacts: {
              estimateConfidence: metadataFacts.estimateConfidence,
              riskSignals: metadataFacts.riskSignals ?? [],
            },
          }
        : {}),
      ...(processingPlan
        ? {
            processingPlan: {
              decision: processingPlan.decision,
              optimizerPolicy: processingPlan.optimizerPolicy,
              analyzerDepth: processingPlan.analyzerDepth,
              workerProfile: processingPlan.workerProfile,
              // C3 admission diagnostics — persisted so a later C1 reconciler can
              // re-enqueue onto the same lane/strategy instead of the default.
              selectedProcessingPath: processingPlan.selectedProcessingPath,
              estimatedPeakMemoryMb: processingPlan.estimatedPeakMemoryMb,
              effectiveBudgetMb: processingPlan.effectiveBudgetMb,
              memoryAssessment: processingPlan.memoryAssessment,
              reasonCodes: processingPlan.reasonCodes,
              // Lane chosen at runtime — a C1 reconciler must re-enqueue onto
              // this queue, not the default, once the heavy lane carries traffic.
              queueName: processingRoute?.queueName ?? QUEUE_NAMES.MODEL_PROCESSING,
              memoryClass: processingRoute?.memoryClass ?? memoryClassOf(processingPlan),
            },
          }
        : {}),
      ...(gltfArchiveDiagnostics ? { gltfArchive: gltfArchiveDiagnostics } : {}),
    };

    await prisma.modelVersion.update({
      where: { id: modelVersionId },
      data: {
        processedKey,
        metadata: {
          ...readMetadataRecord(mv.metadata),
          ...result,
          internalProcessingStage: 'PACKAGING',
        } as never,
        errorMessage: null,
        // Native GLB/GLTF is a passthrough; for converted formats keep the
        // provider the converter already recorded (e.g. MAXSCRIPT_3DSMAXBATCH).
        // GLTF_ARCHIVE is native glTF content we packed ourselves.
        ...(isNative || isGltfArchive
          ? { conversionProvider: 'NATIVE_GLB_PASSTHROUGH' as const }
          : {}),
      },
    });

    // Non-fatal: a failure here is logged and stored as a single INFO issue.
    // The model version stays READY either way.
    await recordProcessingEvent(prisma, {
      processingJobId,
      modelVersionId,
      projectId: mv.projectId,
      eventType: 'analysis_started',
      workerName: 'model-processing-worker',
      queueName: 'model-processing',
      bullmqJobId: job.id ? String(job.id) : null,
      step: 'analysis',
      attempt: job.attemptsMade,
      status: 'RUNNING',
    });
    // Heavy-path memory watchdog: a graceful guard before host OOM. RSS cap =
    // the safe budget (off-heap Buffers are invisible to --max-old-space-size);
    // free-RAM floor protects co-located PG/Redis/MinIO/API. It detects a breach
    // and we fail gracefully at the next boundary; the OS-level limit + C1
    // reconciler are the hard backstop for a true mid-step spike.
    const watchdogFloorMb = readMemoryAdmissionContext(process.env).systemFloorMb ?? 8192;
    watchdog = startProcessingMemoryWatchdog({
      thresholds: {
        ...(processingPlan?.effectiveBudgetMb !== undefined
          ? { maxRssMb: processingPlan.effectiveBudgetMb }
          : {}),
        minFreeMb: watchdogFloorMb,
      },
      onBreach: (reason) => {
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            tag: 'glb-worker',
            event: 'memory-watchdog.breach',
            modelVersionId,
            reason,
          }),
        );
      },
    });

    const analysisStartedAt = Date.now();
    const sceneResult = await runSceneAnalysis({
      prisma,
      storage,
      modelVersionId,
      processedKey,
      format: mv.sourceFormat === 'GLTF' ? 'GLTF' : 'GLB',
      metadataFacts,
      processingPlan,
      onEvent: (event, payload) => {
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            tag: 'glb-worker',
            event: `scene-analysis.${event}`,
            ...payload,
          }),
        );
      },
    });
    await recordProcessingEvent(prisma, {
      processingJobId,
      modelVersionId,
      projectId: mv.projectId,
      eventType: sceneResult.ok ? 'analysis_completed' : 'analysis_failed',
      workerName: 'model-processing-worker',
      queueName: 'model-processing',
      bullmqJobId: job.id ? String(job.id) : null,
      step: 'analysis',
      attempt: job.attemptsMade,
      status: sceneResult.ok ? 'COMPLETED' : 'FAILED',
      durationMs: Date.now() - analysisStartedAt,
      errorMessage: sceneResult.ok ? null : sceneResult.error,
    });

    // Build the WebGPU-native scene package (manifest + chunks). This is the
    // VIEWABLE asset and is INDEPENDENT of QA analysis — a scene-analysis
    // failure (e.g. an unsupported extension) must not leave the model without
    // a viewable package. Best-effort: failures set `viewerAssetError` and
    // don't block READY.
    // Split-export MAX: the converter wrote each part's key onto metadata.
    // Optimize every part and merge their packages. Absent → single processedKey.
    const conversionParts = readConversionParts(mv.metadata);

    await recordProcessingEvent(prisma, {
      processingJobId,
      modelVersionId,
      projectId: mv.projectId,
      eventType: 'package_started',
      workerName: 'model-processing-worker',
      queueName: 'model-processing',
      bullmqJobId: job.id ? String(job.id) : null,
      step: 'package',
      attempt: job.attemptsMade,
      status: 'RUNNING',
    });
    // If the watchdog tripped during analysis, stop before the heaviest step
    // (package build) and fail gracefully into REQUIRES_ATTENTION.
    const watchdogBreach = watchdog?.breach() ?? null;
    if (watchdogBreach) {
      watchdog?.stop();
      const reason = `memory_watchdog: ${watchdogBreach}`;
      await markRequiresAttention(prisma, {
        modelVersionId,
        processingJobId,
        projectId: mv.projectId,
        attempt: job.attemptsMade,
        reason,
        plan: processingPlan ?? undefined,
        queueName: processingRoute?.queueName,
        memoryClass: processingRoute?.memoryClass ?? 'unknown',
      });
      return { status: 'REQUIRES_ATTENTION', reason };
    }

    const packageStartedAt = Date.now();
    const packageResult = await runScenePackageBuild({
      prisma,
      storage,
      modelVersionId,
      processedKey,
      ...(conversionParts.length > 0 ? { processedKeys: conversionParts } : {}),
      metadataFacts,
      processingPlan,
      externalMerge: useExternalMerge,
      jobId: job.id,
      attempt: job.attemptsMade,
      // streaming omitted → runScenePackageBuild auto-resolves per part from
      // VIEWMARK_STREAMING + on-disk size: large GLBs stream (flat RAM), small
      // ones stay buffered (weld-optimal). Falls back to buffered for geometry
      // the streaming reader can't handle.
      onEvent: (event, payload) => {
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
    if (!packageResult.ok) {
      await recordProcessingEvent(prisma, {
        processingJobId,
        modelVersionId,
        projectId: mv.projectId,
        eventType: 'package_failed',
        workerName: 'model-processing-worker',
        queueName: 'model-processing',
        bullmqJobId: job.id ? String(job.id) : null,
        step: 'package',
        attempt: job.attemptsMade,
        status: 'FAILED',
        durationMs: Date.now() - packageStartedAt,
        errorMessage: packageResult.error ?? 'unknown error',
      });
      throw new Error(`Scene package build failed: ${packageResult.error ?? 'unknown error'}`);
    }
    await recordProcessingEvent(prisma, {
      processingJobId,
      modelVersionId,
      projectId: mv.projectId,
      eventType: 'package_completed',
      workerName: 'model-processing-worker',
      queueName: 'model-processing',
      bullmqJobId: job.id ? String(job.id) : null,
      step: 'package',
      attempt: job.attemptsMade,
      status: 'COMPLETED',
      durationMs: Date.now() - packageStartedAt,
    });

    const packagedMv = await prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
    if (!packagedMv) {
      throw new Error(`ModelVersion ${modelVersionId} disappeared after packaging`);
    }
    await verifyViewerPackage(storage, packagedMv.metadata);

    let viewerGzipSource: string | null = null;
    try {
      viewerGzipSource = await prepareViewerGzip(
        (key) => storage.get(key),
        (key, body) =>
          storage.put({ key, body, size: body.length, contentType: 'application/gzip' }),
        processedKey,
      );
    } catch (error) {
      console.warn(
        JSON.stringify({
          tag: 'glb-worker',
          event: 'viewer-gzip.unavailable',
          modelVersionId,
          error: error instanceof Error ? error.name : 'unknown',
        }),
      );
    }
    watchdog?.stop();

    const finalMetadata = {
      ...readMetadataRecord(packagedMv.metadata),
      internalProcessingStage: 'READY',
      viewerGzipSource,
    };

    await prisma.$transaction([
      prisma.modelVersion.update({
        where: { id: modelVersionId },
        data: {
          status: 'READY',
          processedKey,
          metadata: finalMetadata as never,
          errorMessage: null,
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
    await recordProcessingEvent(prisma, {
      processingJobId,
      modelVersionId,
      projectId: mv.projectId,
      eventType: 'ready',
      workerName: 'model-processing-worker',
      queueName: 'model-processing',
      bullmqJobId: job.id ? String(job.id) : null,
      step: 'ready',
      attempt: job.attemptsMade,
      status: 'READY',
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
    watchdog?.stop();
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
    await recordProcessingEvent(prisma, {
      processingJobId,
      modelVersionId,
      projectId: mv.projectId,
      eventType: 'failed',
      workerName: 'model-processing-worker',
      queueName: 'model-processing',
      bullmqJobId: job.id ? String(job.id) : null,
      step: 'model-processing',
      attempt: job.attemptsMade,
      status: 'FAILED',
      errorMessage: message,
    });
    throw err;
  }
}

async function readMetadataFacts(
  storage: StorageAdapter,
  key: string,
  sizeBytes: number,
): Promise<SceneMetadataFacts | undefined> {
  try {
    return await extractSceneMetadataFacts({
      getRange: (start, length) => storage.getRange(key, start, length),
      source: {
        storageKey: key,
        sizeBytes,
        format: key.toLowerCase().endsWith('.gltf') ? 'gltf' : 'glb',
      },
    });
  } catch (err) {
    // Metadata is advisory; the existing optimizer/analyzer error paths remain
    // authoritative if a storage backend cannot serve range reads.

    console.warn(
      JSON.stringify({
        ts: new Date().toISOString(),
        tag: 'glb-worker',
        event: 'metadata-facts.skipped',
        key,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return undefined;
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

function readMetadataRecord(metadata: unknown): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  return metadata as Record<string, unknown>;
}

/**
 * Hand a heavy job to the heavy lane: reset the row to QUEUED, persist the
 * heavy queue name on ProcessingJob.metadata (so the C1 reconciler re-enqueues
 * it to the heavy lane, not the default), and record the transition. The
 * caller then enqueues onto the heavy queue.
 */
async function handOffToHeavyLane(
  prisma: PrismaClient,
  args: {
    modelVersionId: string;
    processingJobId: string;
    projectId?: string | null;
    attempt?: number;
    queueName: string;
  },
): Promise<void> {
  const existing = await prisma.processingJob.findUnique({
    where: { id: args.processingJobId },
    select: { metadata: true },
  });
  const metadata = {
    ...readMetadataRecord(existing?.metadata),
    queueName: args.queueName,
    lane: 'heavy',
  };
  await prisma.$transaction([
    prisma.processingJob.update({
      where: { id: args.processingJobId },
      data: { status: 'QUEUED', startedAt: null, errorMessage: null, metadata: metadata as never },
    }),
    prisma.modelVersion.update({
      where: { id: args.modelVersionId },
      data: { status: 'QUEUED' },
    }),
  ]);
  await recordProcessingEvent(prisma, {
    processingJobId: args.processingJobId,
    modelVersionId: args.modelVersionId,
    projectId: args.projectId ?? null,
    eventType: 'handed_off',
    workerName: 'model-processing-worker',
    queueName: args.queueName,
    step: 'admission',
    attempt: args.attempt ?? null,
    status: 'QUEUED',
    errorCode: 'handed_off_to_heavy',
  });
}

/**
 * Controlled REQUIRES_ATTENTION transition (no retry, no unsafe processing):
 * ProcessingJob → REQUIRES_ATTENTION, ModelVersion → FAILED + a durable
 * `requiresAttention` flag and the chosen processing strategy. The strategy
 * block is what a later C1 reconciler reads to re-enqueue onto the right lane
 * instead of the default queue.
 */
async function markRequiresAttention(
  prisma: PrismaClient,
  args: {
    modelVersionId: string;
    processingJobId: string;
    projectId?: string | null;
    attempt?: number;
    reason: string;
    plan?: ProcessingPlan;
    queueName?: string;
    memoryClass: MemoryClass;
  },
): Promise<void> {
  const message = `Requires attention: ${args.reason}`;
  const existing = await prisma.modelVersion.findUnique({
    where: { id: args.modelVersionId },
    select: { metadata: true },
  });
  const processingStrategy = {
    selectedProcessingPath: args.plan?.selectedProcessingPath ?? null,
    optimizerPolicy: args.plan?.optimizerPolicy ?? null,
    workerProfile: args.plan?.workerProfile ?? null,
    queueName: args.queueName ?? null,
    memoryClass: args.memoryClass,
    estimatedPeakMemoryMb: args.plan?.estimatedPeakMemoryMb ?? null,
    effectiveBudgetMb: args.plan?.effectiveBudgetMb ?? null,
    reasonCodes: args.plan?.reasonCodes ?? [],
  };
  const metadata = {
    ...readMetadataRecord(existing?.metadata),
    requiresAttention: true,
    requiresAttentionReason: args.reason,
    processingStrategy,
  };
  await prisma.$transaction([
    prisma.processingJob.update({
      where: { id: args.processingJobId },
      data: {
        status: 'REQUIRES_ATTENTION',
        finishedAt: new Date(),
        errorMessage: message,
        result: { requiresAttention: true, reason: args.reason, processingStrategy } as never,
      },
    }),
    prisma.modelVersion.update({
      where: { id: args.modelVersionId },
      data: { status: 'FAILED', errorMessage: message, metadata: metadata as never },
    }),
  ]);
  await recordProcessingEvent(prisma, {
    processingJobId: args.processingJobId,
    modelVersionId: args.modelVersionId,
    projectId: args.projectId ?? null,
    eventType: 'requires_attention',
    workerName: 'model-processing-worker',
    queueName: args.queueName ?? QUEUE_NAMES.MODEL_PROCESSING,
    step: 'admission',
    attempt: args.attempt ?? null,
    status: 'REQUIRES_ATTENTION',
    errorCode: args.reason.slice(0, 80),
    errorMessage: message,
  });
}

async function verifyViewerPackage(storage: StorageAdapter, metadata: unknown): Promise<void> {
  const viewerAsset = readMetadataRecord(metadata).viewerAsset;
  if (!viewerAsset || typeof viewerAsset !== 'object' || Array.isArray(viewerAsset)) {
    throw new Error('Viewer package is missing metadata.viewerAsset');
  }

  const manifestKey = (viewerAsset as Record<string, unknown>).manifestKey;
  if (typeof manifestKey !== 'string' || manifestKey.length === 0) {
    throw new Error('Viewer package is missing metadata.viewerAsset.manifestKey');
  }
  if (!(await storage.exists(manifestKey))) {
    throw new Error(`Viewer package manifest is missing from storage: ${manifestKey}`);
  }

  const manifestObject = await storage.get(manifestKey);
  const manifestText = await collectText(manifestObject.body, 2 * 1024 * 1024);
  const manifest = parseManifest(JSON.parse(manifestText) as unknown);

  await Promise.all(
    manifest.chunks.map(async (chunk) => {
      const key = resolvePackageKey(manifestKey, chunk.uri);
      if (!(await storage.exists(key))) {
        throw new Error(`Viewer package chunk is missing from storage: ${key}`);
      }
    }),
  );

  const textureUris = manifest.materials
    .map((material) => material.baseColorTextureUri)
    .filter((uri): uri is string => typeof uri === 'string' && uri.length > 0);
  await Promise.all(
    textureUris.map(async (uri) => {
      if (/^https?:\/\//i.test(uri)) return;
      const key = resolvePackageKey(manifestKey, uri);
      if (!(await storage.exists(key))) {
        throw new Error(`Viewer package texture is missing from storage: ${key}`);
      }
    }),
  );
}

function resolvePackageKey(manifestKey: string, relativeUri: string): string {
  if (/^https?:\/\//i.test(relativeUri)) return relativeUri;
  const base = manifestKey.includes('/') ? manifestKey.slice(0, manifestKey.lastIndexOf('/')) : '';
  return pathPosix.normalize(pathPosix.join(base, relativeUri));
}

async function collectText(stream: NodeJS.ReadableStream, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream as AsyncIterable<Buffer | string>) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error(`Viewer package manifest exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}
