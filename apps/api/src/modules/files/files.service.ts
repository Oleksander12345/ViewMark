import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  ALLOWED_MODEL_EXTENSIONS,
  MAX_MODEL_UPLOAD_BYTES,
  MODEL_EXTENSION_TO_FORMAT,
  SUPPORTED_UPLOAD_FORMATS,
  type ModelSourceFormat,
} from '@viewmark/shared';
import type { StorageAdapter } from '@viewmark/storage';
import { extname } from 'node:path';

import { STORAGE } from '../storage/storage.module';

export type UploadedModelFile = {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  size: number;
};

@Injectable()
export class FilesService {
  constructor(@Inject(STORAGE) private readonly storage: StorageAdapter) {}

  /**
   * Validate an uploaded model file and resolve its source format.
   *
   * Recognized but not yet supported (.fbx/.obj) return a clean
   * "coming soon" error rather than a generic 400.
   */
  validateModelUpload(file: UploadedModelFile): {
    sourceFormat: ModelSourceFormat;
    extension: string;
  } {
    if (file.size > MAX_MODEL_UPLOAD_BYTES) {
      throw new BadRequestException(
        `File too large. Max ${Math.round(MAX_MODEL_UPLOAD_BYTES / 1024 / 1024)} MB.`,
      );
    }

    const ext = extname(file.originalName).toLowerCase();
    if (!ALLOWED_MODEL_EXTENSIONS.includes(ext)) {
      throw new BadRequestException(
        `Unsupported file type "${ext}". Allowed: ${ALLOWED_MODEL_EXTENSIONS.join(', ')}.`,
      );
    }

    const sourceFormat = MODEL_EXTENSION_TO_FORMAT[ext];
    if (!sourceFormat) {
      throw new BadRequestException(`Unknown extension "${ext}".`);
    }
    if (!SUPPORTED_UPLOAD_FORMATS.includes(sourceFormat)) {
      throw new BadRequestException(
        `${sourceFormat} upload is coming soon. Use .glb, .gltf, or .max for now.`,
      );
    }

    return { sourceFormat, extension: ext };
  }

  buildOriginalKey(projectId: string, modelVersionId: string, extension: string): string {
    return `projects/${projectId}/versions/${modelVersionId}/original${extension}`;
  }

  /**
   * Build the processed (viewer-ready) storage key.
   *
   * For native GLB/GLTF this is the same as the original key.
   * For converted formats (.max etc.) this points at a `.glb` produced by
   * the conversion pipeline.
   */
  buildProcessedKey(
    projectId: string,
    modelVersionId: string,
    sourceFormat: ModelSourceFormat,
    originalExtension: string,
  ): string {
    const targetExt = sourceFormat === 'GLTF' ? originalExtension : '.glb';
    return `projects/${projectId}/versions/${modelVersionId}/processed${targetExt}`;
  }

  async storeOriginal(key: string, file: UploadedModelFile): Promise<void> {
    await this.storage.put({
      key,
      body: file.buffer,
      contentType: file.mimeType,
      size: file.size,
    });
  }

  async exists(key: string): Promise<boolean> {
    return this.storage.exists(key);
  }

  async getPublicUrl(key: string): Promise<string> {
    return this.storage.getPublicUrl(key);
  }
}
