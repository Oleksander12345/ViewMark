import { NotFoundException, ServiceUnavailableException, StreamableFile } from '@nestjs/common';
import type { ViewerAssetDto } from '@viewmark/contracts';
import { posix } from 'node:path';

import type { FilesService } from '../files/files.service';

type ModelAssets = {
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

function modelFile(model: ModelAssets) {
  const key = model.processedKey ?? model.originalKey;
  const extension = key && posix.extname(key);
  if (!key || (extension !== '.glb' && extension !== '.gltf')) {
    throw new ServiceUnavailableException(
      'The processed model is unavailable. Re-process this version.',
    );
  }
  return { key, name: `model${extension}` };
}

export async function resolveViewerAssets(
  files: FilesService,
  model: ModelAssets,
  basePath: string,
) {
  const { key, name } = modelFile(model);
  const asset = scenePackage(model.metadata);
  try {
    if (!(await files.exists(key))) {
      throw new ServiceUnavailableException(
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
    if (error instanceof ServiceUnavailableException) throw error;
    throw new ServiceUnavailableException('Model storage is temporarily unavailable.');
  }
}

export async function readViewerAsset(files: FilesService, model: ModelAssets, path: string) {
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
    if (!asset || !relative) throw new NotFoundException('Scene asset not found');
    key =
      relative === 'manifest.json'
        ? asset.manifestKey
        : posix.join(posix.dirname(asset.manifestKey), relative);
  }
  try {
    const { body, size } = await files.read(key);
    return new StreamableFile(body, { length: size });
  } catch (error) {
    const { code, name } = error as { code?: string; name?: string };
    if (code === 'ENOENT' || name === 'NoSuchKey' || name === 'NotFound') {
      throw new NotFoundException('Scene asset not found');
    }
    throw new ServiceUnavailableException('Model storage is temporarily unavailable.');
  }
}
