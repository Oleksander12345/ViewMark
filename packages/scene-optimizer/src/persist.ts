import { gzipSync } from 'node:zlib';

import { OBJECTS_SIDECAR_FILENAME, encodeObjectsTable, type SceneManifest } from '@viewmark/scene';

import type { OptimizeResult, OptimizerWarning } from './optimize';

/**
 * Storage adapter shape used by `uploadScenePackage`. Declared locally
 * (rather than importing `@viewmark/storage`) so this module stays free
 * of workspace coupling — tests and callers pass in any object that
 * implements the three methods.
 */
export interface ScenePackageStorage {
  put(input: {
    key: string;
    body: Buffer;
    contentType?: string;
    size?: number;
  }): Promise<unknown>;
}

export type UploadScenePackageInput = {
  /** Storage prefix under which `manifest.json` + `chunks/*` + `textures/*` will live. */
  basePath: string;
  result: Pick<OptimizeResult, 'manifest' | 'chunks' | 'textures' | 'objects'>;
};

export type UploadScenePackageResult = {
  /** Object-storage key of the uploaded manifest. */
  manifestKey: string;
  /** Object-storage key of the objects sidecar, or null for inline/legacy. */
  objectsKey: string | null;
  /** Per-chunk keys, indexed by chunk id. */
  chunkKeys: Record<string, string>;
  /** Per-texture keys, indexed by texture id. */
  textureKeys: Record<string, string>;
  /** Total bytes written across chunks + textures + objects + manifest. */
  bytesWritten: number;
};

/**
 * Upload a scene package to object storage. The caller decides where to
 * store the metadata pointer on `ModelVersion.metadata.viewerAsset`; we
 * just return the keys so the persistence path stays one shared helper
 * across the GLB worker and the .max converter.
 *
 * Manifest is uploaded **last** so the viewer can never observe a
 * partially-published package (a manifest pointing at chunk/texture
 * URIs that aren't yet readable).
 */
export async function uploadScenePackage(
  storage: ScenePackageStorage,
  input: UploadScenePackageInput,
): Promise<UploadScenePackageResult> {
  const base = trimSlashes(input.basePath);
  const manifestKey = `${base}/manifest.json`;
  const chunkKeys: Record<string, string> = {};
  const textureKeys: Record<string, string> = {};
  let objectsKey: string | null = null;

  let bytesWritten = 0;

  for (const [id, bin] of input.result.chunks) {
    const key = `${base}/chunks/${id}.bin`;
    // gzip the chunk for transport: quantised positions + indices compress
    // well (~40–60%). The loader auto-detects the gzip magic (0x1f 0x8b) and
    // inflates before decode, so uncompressed legacy chunks (which start with
    // the "VMCHUNK1" magic) still load. Level 9 — conversion is one-shot.
    const raw = Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength);
    const buf = gzipSync(raw, { level: 9 });
    await storage.put({
      key,
      body: buf,
      contentType: 'application/octet-stream',
      size: buf.byteLength,
    });
    chunkKeys[id] = key;
    bytesWritten += buf.byteLength;
    // Release this chunk's buffer as soon as it's uploaded so we never hold the
    // whole chunk set in memory at once — critical headroom for large scenes.
    // (The caller reads counts off the manifest, not this Map, after upload.)
    input.result.chunks.delete(id);
  }

  for (const [id, tex] of input.result.textures) {
    const key = `${base}/textures/${id}.${tex.ext}`;
    const buf = Buffer.from(tex.bytes.buffer, tex.bytes.byteOffset, tex.bytes.byteLength);
    await storage.put({
      key,
      body: buf,
      contentType: tex.mimeType,
      size: buf.byteLength,
    });
    textureKeys[id] = key;
    bytesWritten += buf.byteLength;
  }

  // Objects sidecar — written BEFORE the manifest so the viewer can never
  // observe a manifest whose `objectsUri` points at a not-yet-readable file.
  // Phase 4: binary format (objects.bin) instead of JSON — 75% smaller,
  // no JSON.parse / Zod cost on the read side.
  if (input.result.manifest.objectsUri) {
    objectsKey = `${base}/${OBJECTS_SIDECAR_FILENAME}`;
    const encoded    = encodeObjectsTable(input.result.objects);
    // gzip the sidecar for transport (the loader inflates via maybeGunzip).
    const objectsBody = gzipSync(
      Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength),
      { level: 9 },
    );
    await storage.put({
      key: objectsKey,
      body: objectsBody,
      contentType: 'application/octet-stream',
      size: objectsBody.byteLength,
    });
    bytesWritten += objectsBody.byteLength;
  }

  const manifestBody = Buffer.from(JSON.stringify(input.result.manifest), 'utf8');
  await storage.put({
    key: manifestKey,
    body: manifestBody,
    contentType: 'application/json',
    size: manifestBody.byteLength,
  });
  bytesWritten += manifestBody.byteLength;

  return { manifestKey, objectsKey, chunkKeys, textureKeys, bytesWritten };
}

/**
 * Shape persisted into `ModelVersion.metadata.viewerAsset`. Held here so
 * scenes, viewers, contracts, and worker code all read the same source
 * of truth.
 */
export type ViewerAssetMetadata = {
  type: 'viewmark-scene-package';
  version: number;
  manifestKey: string;
  createdAt: string;
  stats: SceneManifest['stats'];
  warnings: OptimizerWarning[];
  bytesWritten: number;
  /** How many textures the optimizer actually packaged. */
  extractedTextures: number;
  /** How many textures were referenced but skipped (warning per case). */
  skippedTextures: number;
};

export function buildViewerAssetMetadata(
  manifest: SceneManifest,
  upload: UploadScenePackageResult,
): ViewerAssetMetadata {
  const textureWarnings = manifest.warnings.filter((w) => w.code.startsWith('texture.'));
  return {
    type: 'viewmark-scene-package',
    version: manifest.version,
    manifestKey: upload.manifestKey,
    createdAt: manifest.generatedAt,
    stats: manifest.stats,
    warnings: manifest.warnings,
    bytesWritten: upload.bytesWritten,
    extractedTextures: Object.keys(upload.textureKeys).length,
    skippedTextures: textureWarnings.length,
  };
}

function trimSlashes(s: string): string {
  return s.replace(/^\/+|\/+$/g, '');
}
