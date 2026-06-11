import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  ALLOWED_MODEL_EXTENSIONS,
  classifyArchiveEntries,
  listZipEntryNames,
  MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT,
  MAX_MODEL_UPLOAD_BYTES,
  MODEL_EXTENSION_TO_FORMAT,
  SUPPORTED_UPLOAD_FORMATS,
  ZipInspectError,
  type ArchiveKind,
  type ModelSourceFormat,
} from '@viewmark/shared';
import type { SignedUpload, StorageAdapter } from '@viewmark/storage';
import { extname } from 'node:path';

import { STORAGE } from '../storage/storage.module';

/** Hard ceiling for either env-tunable upload limit — a typo can't disable the cap. */
const UPLOAD_LIMIT_CEILING_BYTES = 50 * 1024 ** 3; // 50 GB

/**
 * Read the `MAX_MODEL_UPLOAD_BYTES` env knob for the SINGLE-FILE path
 * (.glb / .gltf / .max), falling back to the compiled-in default. This is the
 * #1 blocker knob for the 2-5 GB north-star: ops raise it to admit large
 * single .max/.glb files without a redeploy. The presigned-init schema already
 * admits up to the (looser) archive ceiling, so this is the real per-format gate.
 */
function modelUploadLimit(): number {
  const raw = process.env.MAX_MODEL_UPLOAD_BYTES;
  if (!raw) return MAX_MODEL_UPLOAD_BYTES;
  const n = Number(raw);
  // Guardrail: positive + finite, capped at the ceiling. A bad value falls
  // back to the default rather than silently disabling the limit.
  if (!Number.isFinite(n) || n <= 0) return MAX_MODEL_UPLOAD_BYTES;
  return Math.min(n, UPLOAD_LIMIT_CEILING_BYTES);
}

/** Read the `MAX_ARCHIVE_UPLOAD_BYTES` env knob with a clamped default. */
function archiveUploadLimit(): number {
  const raw = process.env.MAX_ARCHIVE_UPLOAD_BYTES;
  if (!raw) return MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT;
  const n = Number(raw);
  // Guardrail: never silently drop below the single-file cap, never silently
  // exceed the ceiling. Operators can still raise it by editing the constant.
  if (!Number.isFinite(n) || n <= 0) return MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT;
  return Math.min(Math.max(n, modelUploadLimit()), UPLOAD_LIMIT_CEILING_BYTES);
}

/** Cheap MB rounder for human-readable error messages. */
function mb(n: number): number {
  return Math.round(n / 1024 / 1024);
}

/**
 * Just the fields needed to validate an upload and pick a storage key.
 * Shared by the legacy multipart path (which also carries a buffer) and the
 * presigned-init path (metadata only — bytes go straight to storage).
 */
export type ModelUploadMetadata = {
  originalName: string;
  size: number;
  mimeType?: string;
};

export type UploadedModelFile = ModelUploadMetadata & {
  buffer: Buffer;
  mimeType: string;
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
  validateModelUpload(file: ModelUploadMetadata): {
    sourceFormat: ModelSourceFormat;
    extension: string;
  } {
    const ext = extname(file.originalName).toLowerCase();

    // `.rar` and other archive formats get a clear "use ZIP" message instead
    // of the generic "unsupported file type" so the user understands the
    // workaround. RAR support is intentionally not on the roadmap (no safe
    // pure-JS decoder we trust today).
    if (ext === '.rar' || ext === '.7z') {
      throw new BadRequestException(
        `${ext} archives are not supported. Re-pack as .zip and re-upload.`,
      );
    }

    if (!ALLOWED_MODEL_EXTENSIONS.includes(ext)) {
      throw new BadRequestException(
        `Unsupported file type "${ext}". Allowed: ${ALLOWED_MODEL_EXTENSIONS.join(', ')}.`,
      );
    }

    const sourceFormat = MODEL_EXTENSION_TO_FORMAT[ext];
    if (!sourceFormat) {
      throw new BadRequestException(`Unknown extension "${ext}".`);
    }

    // MAX_ARCHIVE is gated by an env flag — when off, surface the same
    // "coming soon" 400 used by .fbx/.obj instead of leaking the gate.
    if (sourceFormat === 'MAX_ARCHIVE' && process.env.ENABLE_MAX_ARCHIVE_UPLOAD !== 'true') {
      throw new BadRequestException(
        '.zip MAX archive uploads are not enabled on this server.',
      );
    }

    if (!SUPPORTED_UPLOAD_FORMATS.includes(sourceFormat)) {
      throw new BadRequestException(
        `${sourceFormat} upload is coming soon. Use .glb, .gltf, or .max for now.`,
      );
    }

    // Per-format size cap. Archives carry geometry + textures and can be
    // several GB, so they get their own limit — the API doesn't buffer the
    // bytes either way (presigned upload), but the cap protects downstream
    // worker disks.
    const limit = sourceFormat === 'MAX_ARCHIVE' ? archiveUploadLimit() : modelUploadLimit();
    if (file.size > limit) {
      throw new BadRequestException(
        sourceFormat === 'MAX_ARCHIVE'
          ? `Archive too large. Max ${mb(limit)} MB.`
          : `File too large. Max ${mb(limit)} MB.`,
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

  /**
   * Classify an uploaded `.zip` without downloading it: read the ZIP's
   * central directory via ranged reads and look at the entry names.
   *
   *  - 'max'     → a 3ds Max archive (scene.max + textures) → max-conversion
   *  - 'gltf'    → a multi-file glTF bundle → model-processing packs it
   *  - 'unknown' → neither; the caller should fail fast with a clear message
   *
   * Throws BadRequestException when the object isn't a readable ZIP at all
   * (corrupt / truncated upload) — better to fail at complete-time with a
   * precise message than to ship a broken archive to a converter worker.
   */
  async classifyUploadedArchive(key: string): Promise<ArchiveKind> {
    const obj = await this.storage.get(key);
    obj.body.destroy(); // size only — the ranged reads below fetch the bytes
    try {
      const entries = await listZipEntryNames(
        (start, length) => this.storage.getRange(key, start, length),
        obj.size,
      );
      return classifyArchiveEntries(entries);
    } catch (err) {
      if (err instanceof ZipInspectError) {
        throw new BadRequestException(
          `Uploaded .zip could not be read (${err.message}) — re-pack the archive and retry.`,
        );
      }
      throw err;
    }
  }

  async getPublicUrl(key: string): Promise<string> {
    return this.storage.getPublicUrl(key);
  }

  /**
   * Mint a direct-to-storage upload instruction for the browser. The bytes
   * never traverse the API process — they go straight to S3/MinIO (or, in
   * local dev, to the `/local-upload` proxy route).
   */
  async getSignedUploadUrl(key: string, contentType?: string): Promise<SignedUpload> {
    return this.storage.getSignedUploadUrl({
      key,
      // A concrete content-type makes the S3 signature deterministic and is
      // echoed back so the browser sends exactly this header.
      contentType: contentType?.trim() || 'application/octet-stream',
    });
  }
}
