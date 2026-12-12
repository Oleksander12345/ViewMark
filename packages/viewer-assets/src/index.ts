import type { ViewerAssetDto } from '@viewmark/contracts';
import { posix } from 'node:path';
import { pipeline, type Readable } from 'node:stream';
import { constants, createGzip } from 'node:zlib';

export interface ViewerAssetStorage {
  exists(key: string): Promise<boolean>;
  read(key: string): Promise<{ body: Readable; size: number }>;
}

export type ViewerAssetEncoding = 'identity' | 'gzip';

export type ViewerAssetResponse =
  | { body: Readable; encoding: 'gzip' }
  | { body: Readable; encoding: 'identity'; length: number };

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
  try {
    const { body, size } = await files.read(key);
    if (
      preferredEncoding === 'gzip' &&
      path === 'model.glb' &&
      size >= GZIP_MIN_BYTES &&
      size <= GZIP_MAX_BYTES
    ) {
      const gzip = createGzip({ level: constants.Z_BEST_SPEED });
      // Closing the output also stops the storage read.
      pipeline(body, gzip, () => undefined);
      return { body: gzip, encoding: 'gzip' };
    }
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
