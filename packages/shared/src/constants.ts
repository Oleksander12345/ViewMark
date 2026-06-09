import type { ModelSourceFormat } from './enums';

/**
 * File extensions we recognize at the API boundary. Recognition is not the
 * same as full support — see SUPPORTED_UPLOAD_FORMATS in enums.ts for what
 * the API actually accepts at this point in time.
 *
 * `.zip` resolves to `MAX_ARCHIVE` only — RAR is intentionally absent
 * (no safe pure-JS dependency we trust today; see
 * docs/max-archive-upload.md).
 */
export const MODEL_EXTENSION_TO_FORMAT: Record<string, ModelSourceFormat> = {
  '.glb': 'GLB',
  '.gltf': 'GLTF',
  '.max': 'MAX',
  '.zip': 'MAX_ARCHIVE',
  '.fbx': 'FBX',
  '.obj': 'OBJ',
};

export const ALLOWED_MODEL_EXTENSIONS = Object.keys(MODEL_EXTENSION_TO_FORMAT) as readonly string[];

export const ALLOWED_MODEL_MIME_TYPES = [
  'model/gltf-binary',
  'model/gltf+json',
  'application/octet-stream',
  'application/x-max', // 3ds Max files arrive as a generic octet-stream most of the time
  'application/octet-stream;charset=binary',
  'application/zip',
  'application/x-zip-compressed',
] as const;

/**
 * Default cap on upload size for the SINGLE-FILE path (.glb / .gltf / .max).
 * Set to 5 GB so 2-5 GB single .max / .glb uploads work out of the box for the
 * north-star. This is also the practical ceiling of the single presigned-PUT
 * upload path (S3/MinIO cap a single PUT at 5 GB) — going beyond it needs a
 * multipart upload, not just a bigger number here.
 *
 * Still env-overridable: the API reads `MAX_MODEL_UPLOAD_BYTES` at runtime
 * (clamped to a 50 GB ceiling), falling back to this — ops can lower it for
 * cheaper tiers or raise it once multipart upload lands, without a redeploy.
 * Archive uploads have their own cap because a .zip bundles geometry + multi-GB
 * texture sets — see {@link MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT}.
 */
export const MAX_MODEL_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB

/**
 * Defaults for MAX archive uploads. These are floor values; the API
 * reads `MAX_ARCHIVE_UPLOAD_BYTES`, `MAX_ARCHIVE_UNCOMPRESSED_BYTES`,
 * and `MAX_ARCHIVE_MAX_FILES` from env at runtime, falling back to
 * these. Keeping them here makes the limits visible from the client
 * side (so the dashboard can render the right error before a 5 GB upload
 * even starts).
 */
export const MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT = 5 * 1024 * 1024 * 1024; // 5 GB compressed
export const MAX_ARCHIVE_UNCOMPRESSED_BYTES_DEFAULT = 25 * 1024 * 1024 * 1024; // 25 GB
export const MAX_ARCHIVE_MAX_FILES_DEFAULT = 10_000;

/**
 * Texture extensions extracted from a MAX archive and offered to the
 * MAXScript relink scan. Kept tight on purpose — `.dds` and friends
 * exist but the Autodesk glTF exporter usually drops them anyway.
 */
export const SUPPORTED_TEXTURE_EXTENSIONS = [
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.bmp',
  '.tga',
  '.tif',
  '.tiff',
] as const;
export type SupportedTextureExtension = (typeof SUPPORTED_TEXTURE_EXTENSIONS)[number];
