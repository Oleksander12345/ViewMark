import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';

import type { Prisma, PrismaClient } from '@viewmark/db';
import {
  buildProcessingPlan,
  createRuntimeProcessingReport,
  extractSceneMetadataFacts,
  type OptimizerFallbackEvent,
  type ProcessingPlan,
  type RuntimeProcessingReport,
  type SceneMetadataFacts,
} from '@viewmark/shared';
import type { StorageAdapter } from '@viewmark/storage';

import { ExternalPackageMerger } from './external-merge';
import { mergeScenePackages } from './merge-packages';
import { optimizeGlbFile } from './optimize';
import {
  buildViewerAssetMetadata,
  uploadScenePackage,
  type ViewerAssetMetadata,
} from './persist';
import type { OptimizeResult, OptimizerWarning } from './optimize';

/**
 * High-level worker entry point: read the processed GLB from storage,
 * run `optimizeGlb`, upload the resulting Scene Package, and merge a
 * `viewerAsset` pointer onto `ModelVersion.metadata`. Used by both the
 * native GLB worker and the .max converter — kept in one place so the
 * two paths can't drift.
 *
 * Failure isolation: never throws. A failure writes
 * `metadata.viewerAssetError` with a redacted reason; the public viewer
 * route then falls back to the (dev-only) Babylon GLB path.
 */
export type RunScenePackageInput = {
  prisma: PrismaClient;
  storage: StorageAdapter;
  modelVersionId: string;
  /** Storage key of the processed GLB to consume. */
  processedKey: string;
  /**
   * Split-export parts: storage keys of the GLBs a single source was exported
   * to (to bound 3ds Max's peak RAM). When set & non-empty, each part is
   * optimized independently and the resulting scene packages are merged into
   * one. When absent, `processedKey` is used as the sole part.
   */
  processedKeys?: string[];
  /** Storage prefix where the optimized package lands. Defaults to `<dir>/scene`. */
  scenePackageBaseKey?: string;
  /**
   * Opt into GPU instancing (collapse identical local geometry into instanced
   * chunks). Off by default; the production pipeline keeps the baked path until
   * instancing graduates. Used by the reoptimize script to rebuild a test scene.
   */
  instance?: boolean;
  /** Opt into per-chunk LOD index buffers (coarser levels for distant geometry). */
  lod?: boolean;
  metadataFacts?: SceneMetadataFacts;
  processingPlan?: ProcessingPlan;
  jobId?: string;
  attempt?: number;
  /**
   * Streaming (mesh-by-mesh, read-from-disk) collector — caps peak RAM at ~one
   * merge bucket so 2–5 GB scenes don't blow the box. Falls back to the buffered
   * path for geometry the streaming reader can't handle.
   *
   * `true`/`false` force the decision; **`undefined` (the default) resolves it
   * per part** from `VIEWMARK_STREAMING` + the part's on-disk size — see
   * {@link resolvePartStreaming}. Small scenes stay on the (weld-optimal)
   * buffered path; only large inputs, where RAM is the constraint, stream.
   */
  streaming?: boolean;
  /**
   * C3 External Merge (bounded-memory): when true AND the scene is multi-part,
   * fold parts into the package incrementally (write-as-you-go) instead of
   * holding every part's OptimizeResult in RAM for `mergeScenePackages`. Driven
   * by the analyzer's RAM-risk decision (require_external_merge), never by size.
   */
  externalMerge?: boolean;
  onEvent?: (event: 'success' | 'failure' | 'fallback', payload: Record<string, unknown>) => void;
};

export type RunScenePackageResult =
  | {
      ok: true;
      viewerAsset: ViewerAssetMetadata;
      warnings: OptimizerWarning[];
      runtimeReport: RuntimeProcessingReport;
      durationMs: number;
    }
  | { ok: false; error: string };

export async function runScenePackageBuild(
  input: RunScenePackageInput,
): Promise<RunScenePackageResult> {
  const startedAt = Date.now();
  try {
    // Stream the processed GLB straight to a temp file instead of buffering the
    // whole thing in RAM (Buffer.concat). The optimizer then reads it from disk,
    // so we never hold a full-GLB copy alive during the heavy optimize stage —
    // the single biggest RAM term for 2–5 GB scenes. Cleaned up in `finally`.
    const tmpDir = await mkdtemp(join(tmpdir(), 'vm-opt-'));
    try {
      const keys =
        input.processedKeys && input.processedKeys.length > 0
          ? input.processedKeys
          : [input.processedKey];
      const basePath = input.scenePackageBaseKey ?? defaultScenePackageBase(input.processedKey);
      const metadataFacts = input.metadataFacts ?? (await readMetadataFacts(input));
      const processingPlan =
        input.processingPlan ?? (metadataFacts ? buildProcessingPlan(metadataFacts) : undefined);

      // External Merge (bounded-memory) for multi-part RAM-risky scenes: consume
      // each part as it's produced and write chunks/textures to storage
      // incrementally, never holding all parts in RAM. Single-part scenes keep
      // the streaming onChunk path below (already flat-RAM), so this only
      // changes the multi-part accumulation that previously OOM'd.
      if (input.externalMerge && keys.length > 1) {
        const merger = new ExternalPackageMerger(input.storage, basePath);
        const externalFallbackEvents: OptimizerFallbackEvent[] = [];
        let externalStreamedPartCount = 0;
        for (let i = 0; i < keys.length; i++) {
          const tmpGlb = join(tmpDir, `input-${i}.glb`);
          await streamObjectToFile(input.storage, keys[i]!, tmpGlb);
          const { size } = await stat(tmpGlb);
          const streaming = resolvePartStreaming(input.streaming, size);
          if (streaming) externalStreamedPartCount += 1;
          const part = await optimizeGlbFile(tmpGlb, {
            instance: input.instance === true,
            lod: input.lod === true,
            streaming,
            metadataFacts,
            processingPlan,
            modelVersionId: input.modelVersionId,
            jobId: input.jobId,
            attempt: input.attempt,
            onFallbackEvent: (event) => {
              externalFallbackEvents.push(event);
              input.onEvent?.('fallback', event as unknown as Record<string, unknown>);
            },
          });
          await merger.addPart(part);
          // One part on disk at a time; release it before fetching the next.
          await rm(tmpGlb, { force: true });
        }
        const { manifest, upload } = await merger.finalize({});
        const viewerAsset = buildViewerAssetMetadata(manifest, upload);
        const mem = process.memoryUsage();
        const runtimeReport = createRuntimeProcessingReport({
          metadataFacts,
          processingPlan,
          optimizer: {
            plannedMode: 'buffered',
            actualMode: 'buffered',
            fallbackOccurred: externalFallbackEvents.length > 0,
            fallbackEvents: externalFallbackEvents,
          },
          memory: { heapUsedMb: bytesToMb(mem.heapUsed) },
          warnings: manifest.warnings.map((w) => `${w.code}: ${w.message}`),
        });
        await mergeViewerAsset(input.prisma, input.modelVersionId, viewerAsset, runtimeReport);
        const durationMs = Date.now() - startedAt;
        input.onEvent?.('success', {
          modelVersionId: input.modelVersionId,
          mode: 'external_merge',
          chunkCount: manifest.chunks.length,
          objectCount: manifest.stats.objectCount,
          bytesWritten: upload.bytesWritten,
          warningCount: manifest.warnings.length,
          partCount: keys.length,
          streamedPartCount: externalStreamedPartCount,
          optimizerFallbackCount: externalFallbackEvents.length,
          durationMs,
        });
        return { ok: true, viewerAsset, warnings: manifest.warnings, runtimeReport, durationMs };
      }

      // Single-part: stream each encoded chunk straight to storage (gzip +
      // upload) so the output set never accumulates in RAM — the streaming
      // collector's last proportional term, keeping peak RAM flat with scene
      // size. Multi-part can't use this: mergeScenePackages renumbers chunk ids,
      // so chunks must be held in memory until the merge.
      let streamedChunkBytes = 0;
      const onChunk =
        keys.length === 1
          ? async (id: string, bytes: Uint8Array): Promise<void> => {
              const buf = gzipSync(
                Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
                { level: 9 },
              );
              await input.storage.put({
                key: `${basePath}/chunks/${id}.bin`,
                body: buf,
                contentType: 'application/octet-stream',
                size: buf.byteLength,
              });
              streamedChunkBytes += buf.byteLength;
            }
          : undefined;

      const baseOpts = {
        instance: input.instance === true,
        lod: input.lod === true,
        ...(onChunk ? { onChunk } : {}),
      };
      const results: OptimizeResult[] = [];
      let streamedPartCount = 0;
      const fallbackEvents: OptimizerFallbackEvent[] = [];
      let plannedMode: 'streaming' | 'buffered' | 'unknown' = 'unknown';
      for (let i = 0; i < keys.length; i++) {
        const tmpGlb = join(tmpDir, `input-${i}.glb`);
        await streamObjectToFile(input.storage, keys[i]!, tmpGlb);
        // Resolve streaming per part now that the GLB is on disk and we know its
        // size — auto mode streams only large parts, where RAM is the constraint.
        const { size } = await stat(tmpGlb);
        const streaming = resolvePartStreaming(input.streaming, size);
        plannedMode = streaming ? 'streaming' : 'buffered';
        if (streaming) streamedPartCount += 1;
        results.push(
          await optimizeGlbFile(tmpGlb, {
            ...baseOpts,
            streaming,
            metadataFacts,
            processingPlan,
            modelVersionId: input.modelVersionId,
            jobId: input.jobId,
            attempt: input.attempt,
            onFallbackEvent: (event) => {
              fallbackEvents.push(event);
              input.onEvent?.('fallback', event as unknown as Record<string, unknown>);
            },
          }),
        );
        // Free each part's temp GLB as we go (only one part on disk at a time).
        await rm(tmpGlb, { force: true });
      }
      const optimized = results.length === 1 ? results[0]! : mergeScenePackages(results);
      const upload = await uploadScenePackage(input.storage, {
        basePath,
        result: optimized,
      });
      // Chunks streamed via the sink aren't in `optimized.chunks` (so
      // uploadScenePackage didn't count them) — add their bytes back.
      upload.bytesWritten += streamedChunkBytes;
      const viewerAsset = buildViewerAssetMetadata(optimized.manifest, upload);
      const mem = process.memoryUsage();
      const runtimeReport = createRuntimeProcessingReport({
        metadataFacts,
        processingPlan,
        optimizer: {
          plannedMode,
          actualMode: fallbackEvents.length > 0 ? 'buffered' : plannedMode,
          fallbackOccurred: fallbackEvents.length > 0,
          fallbackEvents,
        },
        memory: {
          heapUsedMb: bytesToMb(mem.heapUsed),
          bytesBufferedEstimate: metadataFacts?.source?.sizeBytes
            ? metadataFacts.source.sizeBytes * 6
            : metadataFacts?.geometry?.estimatedDecodedGeometryBytes,
        },
        warnings: optimized.warnings.map((w) => `${w.code}: ${w.message}`),
      });

      await mergeViewerAsset(input.prisma, input.modelVersionId, viewerAsset, runtimeReport);

      const durationMs = Date.now() - startedAt;
      input.onEvent?.('success', {
        modelVersionId: input.modelVersionId,
        chunkCount: optimized.manifest.chunks.length,
        // `manifest.objects` is now empty (moved to the sidecar); count the
        // real object table off the result.
        objectCount: optimized.objects.length,
        bytesWritten: upload.bytesWritten,
        warningCount: optimized.warnings.length,
        // Ops visibility: how many parts took the flat-RAM streaming path.
        partCount: results.length,
        streamedPartCount,
        optimizerFallbackCount: fallbackEvents.length,
        durationMs,
      });
      return { ok: true, viewerAsset, warnings: optimized.warnings, runtimeReport, durationMs };
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    input.onEvent?.('failure', { modelVersionId: input.modelVersionId, message });
    try {
      await mergeViewerAssetError(input.prisma, input.modelVersionId, message);
    } catch {
      // best-effort; never throw out of the worker hook
    }
    return { ok: false, error: message };
  }
}

async function readMetadataFacts(
  input: RunScenePackageInput,
): Promise<SceneMetadataFacts | undefined> {
  try {
    const obj = await input.storage.get(input.processedKey);
    obj.body.destroy();
    return await extractSceneMetadataFacts({
      getRange: (start, length) => input.storage.getRange(input.processedKey, start, length),
      source: {
        storageKey: input.processedKey,
        sizeBytes: obj.size,
        format: 'glb',
      },
    });
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Streaming-path resolution
// ---------------------------------------------------------------------------

/** Default auto-stream threshold: GLBs at/over this size take the streaming path. */
export const DEFAULT_STREAM_AUTO_BYTES = 512 * 1024 * 1024; // 512 MB

/**
 * Read the `VIEWMARK_STREAMING_AUTO_BYTES` env knob (the auto-mode threshold),
 * falling back to {@link DEFAULT_STREAM_AUTO_BYTES}. Garbage / non-positive
 * values fall back rather than disabling the threshold.
 */
function autoStreamThresholdBytes(): number {
  const raw = process.env.VIEWMARK_STREAMING_AUTO_BYTES;
  if (!raw) return DEFAULT_STREAM_AUTO_BYTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_STREAM_AUTO_BYTES;
  return n;
}

/**
 * Decide whether one part takes the streaming path.
 *
 * - An explicit boolean (`input.streaming`) always wins — programmatic callers
 *   (reoptimize with a forced env, profiling, tests) get exactly what they ask.
 * - Otherwise resolve from `VIEWMARK_STREAMING`:
 *     `1|on|force|true`  → always stream
 *     `0|off|false`      → never stream (buffered, weld-optimal)
 *     unset / `auto`     → **auto**: stream only when the GLB is large enough
 *                          that buffered RAM (≈5.8× input) is the real risk.
 *
 * Auto is the production default: small scenes keep the buffered path's
 * global weld; only big files pay the minor per-bucket-seam cost to gain flat
 * RAM — the lever the 2–5 GB north-star needs.
 */
export function resolvePartStreaming(explicit: boolean | undefined, fileBytes: number): boolean {
  if (explicit !== undefined) return explicit;
  const mode = (process.env.VIEWMARK_STREAMING ?? '').trim().toLowerCase();
  if (mode === '1' || mode === 'on' || mode === 'force' || mode === 'true') return true;
  if (mode === '0' || mode === 'off' || mode === 'false') return false;
  return fileBytes >= autoStreamThresholdBytes();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function defaultScenePackageBase(processedKey: string): string {
  // .../versions/<id>/processed.glb → .../versions/<id>/scene
  const lastSlash = processedKey.lastIndexOf('/');
  const dir = lastSlash > 0 ? processedKey.slice(0, lastSlash) : '';
  return dir ? `${dir}/scene` : 'scene';
}

async function streamObjectToFile(
  storage: StorageAdapter,
  key: string,
  destPath: string,
): Promise<void> {
  const obj = await storage.get(key);
  await pipeline(obj.body, createWriteStream(destPath));
}

async function mergeViewerAsset(
  prisma: PrismaClient,
  modelVersionId: string,
  viewerAsset: ViewerAssetMetadata,
  runtimeProcessingReport: RuntimeProcessingReport,
): Promise<void> {
  const existing = await readMetadata(prisma, modelVersionId);
  const { viewerAssetError: _drop, ...rest } = existing;
  void _drop;
  const next = { ...rest, viewerAsset, runtimeProcessingReport };
  await prisma.modelVersion.update({
    where: { id: modelVersionId },
    data: { metadata: next as Prisma.InputJsonValue },
  });
}

function bytesToMb(bytes: number): number {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

async function mergeViewerAssetError(
  prisma: PrismaClient,
  modelVersionId: string,
  message: string,
): Promise<void> {
  const existing = await readMetadata(prisma, modelVersionId);
  const next: Record<string, unknown> = {
    ...existing,
    viewerAssetError: {
      message: message.slice(0, 500),
      generatedAt: new Date().toISOString(),
    },
  };
  await prisma.modelVersion.update({
    where: { id: modelVersionId },
    data: { metadata: next as Prisma.InputJsonValue },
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
