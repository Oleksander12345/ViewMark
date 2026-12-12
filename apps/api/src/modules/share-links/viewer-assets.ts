import { NotFoundException, ServiceUnavailableException, StreamableFile } from '@nestjs/common';
import {
  readViewerAsset as readAsset,
  resolveViewerAssets as resolveAssets,
  ViewerAssetError,
  type ViewerAssetEncoding,
  type ViewerAssetModel,
  type ViewerAssetStorage,
} from '@viewmark/viewer-assets';

function throwHttpAssetError(error: unknown): never {
  if (!(error instanceof ViewerAssetError)) throw error;
  if (error.kind === 'not-found') throw new NotFoundException(error.message);
  throw new ServiceUnavailableException(error.message);
}

export async function resolveViewerAssets(
  files: ViewerAssetStorage,
  model: ViewerAssetModel,
  basePath: string,
) {
  try {
    return await resolveAssets(files, model, basePath);
  } catch (error) {
    throwHttpAssetError(error);
  }
}

export async function readViewerAsset(
  files: ViewerAssetStorage,
  model: ViewerAssetModel,
  path: string,
  encoding: ViewerAssetEncoding = 'identity',
) {
  try {
    const asset = await readAsset(files, model, path, encoding);
    const options = asset.encoding === 'identity' ? { length: asset.length } : undefined;
    return { file: new StreamableFile(asset.body, options), encoding: asset.encoding };
  } catch (error) {
    throwHttpAssetError(error);
  }
}
