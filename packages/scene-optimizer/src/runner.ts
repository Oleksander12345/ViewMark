import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';

import type { Prisma, PrismaClient } from '@viewmark/db';
import type { StorageAdapter } from '@viewmark/storage';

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
  /**
   * Opt into the streaming (mesh-by-mesh, read-from-disk) collector — caps peak
   * RAM at ~one merge bucket so 2–5 GB scenes don't blow the box. Falls back to
   * the buffered path for geometry the streaming reader can't handle.
   */
  streaming?: boolean;
  onEvent?: (event: 'success' | 'failure', payload: Record<string, unknown>) => void;
};

export type RunScenePackageResult =
  | {
      ok: true;
      viewerAsset: ViewerAssetMetadata;
      warnings: OptimizerWarning[];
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

      const opts = {
        instance: input.instance === true,
        lod: input.lod === true,
        streaming: input.streaming === true,
        ...(onChunk ? { onChunk } : {}),
      };
      const results: OptimizeResult[] = [];
      for (let i = 0; i < keys.length; i++) {
        const tmpGlb = join(tmpDir, `input-${i}.glb`);
        await streamObjectToFile(input.storage, keys[i]!, tmpGlb);
        results.push(await optimizeGlbFile(tmpGlb, opts));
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

      await mergeViewerAsset(input.prisma, input.modelVersionId, viewerAsset);

      const durationMs = Date.now() - startedAt;
      input.onEvent?.('success', {
        modelVersionId: input.modelVersionId,
        chunkCount: optimized.manifest.chunks.length,
        // `manifest.objects` is now empty (moved to the sidecar); count the
        // real object table off the result.
        objectCount: optimized.objects.length,
        bytesWritten: upload.bytesWritten,
        warningCount: optimized.warnings.length,
        durationMs,
      });
      return { ok: true, viewerAsset, warnings: optimized.warnings, durationMs };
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
): Promise<void> {
  const existing = await readMetadata(prisma, modelVersionId);
  const { viewerAssetError: _drop, ...rest } = existing;
  void _drop;
  const next = { ...rest, viewerAsset };
  await prisma.modelVersion.update({
    where: { id: modelVersionId },
    data: { metadata: next as Prisma.InputJsonValue },
  });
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
