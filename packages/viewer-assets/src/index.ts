import type { ViewerAssetDto } from '@viewmark/contracts';
import { posix } from 'node:path';
import { pipeline, type Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { createGzip } from 'node:zlib';

export interface ViewerAssetStorage {
  exists(key: string): Promise<boolean>;
  read(key: string): Promise<{ body: Readable; size: number }>;
}

export type ViewerAssetEncoding = 'identity' | 'gzip';

export type ViewerAssetResponse = {
  body: Readable;
  encoding: ViewerAssetEncoding;
  length: number;
};

export class ViewerAssetError extends Error {
  constructor(
    readonly kind: 'not-found' | 'unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'ViewerAssetError';
  }
}

const GZIP_MIN_BYTES = 1024 ** 2;
const GZIP_MAX_BYTES = 16 * 1024 ** 2;

function viewerGzipKey(sourceKey: string): string {
  return `${sourceKey}.viewer.gz`;
}

export async function prepareViewerGzip(
  read: ViewerAssetStorage['read'],
  write: (key: string, content: Buffer) => Promise<unknown>,
  sourceKey: string,
): Promise<string | null> {
  if (posix.extname(sourceKey) !== '.glb') return null;
  const { body, size } = await read(sourceKey);
  if (size < GZIP_MIN_BYTES || size > GZIP_MAX_BYTES) {
    body.destroy();
    return null;
  }

  const gzip = createGzip({ level: 6 });
  pipeline(body, gzip, () => undefined);
  const compressed = await buffer(gzip);
  if (compressed.length >= size) return null;
  await write(viewerGzipKey(sourceKey), compressed);
  return sourceKey;
}

export type ViewerAssetModel = {
  processedKey: string | null;
  originalKey: string | null;
  metadata: unknown;
};

function scenePackage(metadata: unknown) {
  const asset = (metadata as { viewerAsset?: unknown } | null)?.viewerAsset;
  if (!asset || typeof asset !== 'object') return null;
  const { type, version, manifestKey } = asset as Record<string, unknown>;
  if (
    type !== 'viewmark-scene-package' ||
    typeof version !== 'number' ||
    typeof manifestKey !== 'string'
  ) {
    return null;
  }
  return { type, version, manifestKey } as const;
}

function modelFile(model: ViewerAssetModel) {
  const key = model.processedKey ?? model.originalKey;
  const extension = key && posix.extname(key);
  if (!key || (extension !== '.glb' && extension !== '.gltf')) {
    throw new ViewerAssetError(
      'unavailable',
      'The processed model is unavailable. Re-process this version.',
    );
  }
  return { key, name: `model${extension}` };
}

export async function resolveViewerAssets(
  files: ViewerAssetStorage,
  model: ViewerAssetModel,
  basePath: string,
) {
  const { key, name } = modelFile(model);
  const asset = scenePackage(model.metadata);
  try {
    if (!(await files.exists(key))) {
      throw new ViewerAssetError(
        'unavailable',
        'The processed model is missing. Re-process this version.',
      );
    }
    const viewerAsset: ViewerAssetDto | null =
      asset && (await files.exists(asset.manifestKey))
        ? {
            type: asset.type,
            version: asset.version,
            manifestUrl: `${basePath}/scene/manifest.json`,
          }
        : null;
    return { modelUrl: `${basePath}/${name}`, viewerAsset };
  } catch (error) {
    if (error instanceof ViewerAssetError) throw error;
    throw new ViewerAssetError('unavailable', 'Model storage is temporarily unavailable.');
  }
}

export async function readViewerAsset(
  files: ViewerAssetStorage,
  model: ViewerAssetModel,
  path: string,
  preferredEncoding: ViewerAssetEncoding = 'identity',
): Promise<ViewerAssetResponse> {
  const file = modelFile(model);
  let key: string;
  if (path === file.name) {
    key = file.key;
  } else {
    const asset = scenePackage(model.metadata);
    // Only the worker's scene-package artifacts are served under this path.
    const relative =
      /^scene\/(manifest\.json|objects\.(?:bin|json)|chunks\/[\w-]+\.bin|textures\/[\w-]+\.(?:png|jpe?g|ktx2|webp))$/.exec(
        path,
      )?.[1];
    if (!asset || !relative) throw new ViewerAssetError('not-found', 'Scene asset not found');
    key =
      relative === 'manifest.json'
        ? asset.manifestKey
        : posix.join(posix.dirname(asset.manifestKey), relative);
  }
  const gzipSource = (model.metadata as { viewerGzipSource?: unknown } | null)?.viewerGzipSource;
  if (preferredEncoding === 'gzip' && path === 'model.glb' && gzipSource === key) {
    try {
      const { body, size } = await files.read(viewerGzipKey(key));
      return { body, encoding: 'gzip', length: size };
    } catch {
      // The variant is optional. Older or partially restored storage still serves the original.
    }
  }

  try {
    const { body, size } = await files.read(key);
    return { body, encoding: 'identity', length: size };
  } catch (error) {
    const storageError =
      error && typeof error === 'object' ? (error as { code?: string; name?: string }) : {};
    const { code, name } = storageError;
    if (code === 'ENOENT' || name === 'NoSuchKey' || name === 'NotFound') {
      throw new ViewerAssetError('not-found', 'Scene asset not found');
    }
    throw new ViewerAssetError('unavailable', 'Model storage is temporarily unavailable.');
  }
}
