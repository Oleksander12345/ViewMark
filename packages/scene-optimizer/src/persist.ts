import type { OptimizeResult, OptimizerWarning } from './optimize';
import type { SceneManifest } from '@viewmark/scene';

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
  /** Storage prefix under which `manifest.json` + `chunks/*` will live. */
  basePath: string;
  result: Pick<OptimizeResult, 'manifest' | 'chunks'>;
};

export type UploadScenePackageResult = {
  /** Object-storage key of the uploaded manifest. */
  manifestKey: string;
  /** Per-chunk keys, indexed by chunk id. */
  chunkKeys: Record<string, string>;
  /** Total bytes written across chunks + manifest. */
  bytesWritten: number;
};

/**
 * Upload a scene package to object storage. The caller decides where to
 * store the metadata pointer on `ModelVersion.metadata.viewerAsset`; we
 * just return the keys so the persistence path stays one shared helper
 * across the GLB worker and the .max converter.
 */
export async function uploadScenePackage(
  storage: ScenePackageStorage,
  input: UploadScenePackageInput,
): Promise<UploadScenePackageResult> {
  const base = trimSlashes(input.basePath);
  const manifestKey = `${base}/manifest.json`;
  const chunkKeys: Record<string, string> = {};

  let bytesWritten = 0;
  for (const [id, bin] of input.result.chunks) {
    const key = `${base}/chunks/${id}.bin`;
    const buf = Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength);
    await storage.put({
      key,
      body: buf,
      contentType: 'application/octet-stream',
      size: buf.byteLength,
    });
    chunkKeys[id] = key;
    bytesWritten += buf.byteLength;
  }

  const manifestBody = Buffer.from(JSON.stringify(input.result.manifest), 'utf8');
  await storage.put({
    key: manifestKey,
    body: manifestBody,
    contentType: 'application/json',
    size: manifestBody.byteLength,
  });
  bytesWritten += manifestBody.byteLength;

  return { manifestKey, chunkKeys, bytesWritten };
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
};

export function buildViewerAssetMetadata(
  manifest: SceneManifest,
  upload: UploadScenePackageResult,
): ViewerAssetMetadata {
  return {
    type: 'viewmark-scene-package',
    version: manifest.version,
    manifestKey: upload.manifestKey,
    createdAt: manifest.generatedAt,
    stats: manifest.stats,
    warnings: manifest.warnings,
    bytesWritten: upload.bytesWritten,
  };
}

function trimSlashes(s: string): string {
  return s.replace(/^\/+|\/+$/g, '');
}
