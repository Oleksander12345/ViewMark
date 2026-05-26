import type { ModelSourceFormat } from './enums';

/**
 * File extensions we recognize at the API boundary. Recognition is not the
 * same as full support — see SUPPORTED_UPLOAD_FORMATS in enums.ts for what
 * the API actually accepts at this point in time.
 */
export const MODEL_EXTENSION_TO_FORMAT: Record<string, ModelSourceFormat> = {
  '.glb': 'GLB',
  '.gltf': 'GLTF',
  '.max': 'MAX',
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
] as const;

// Hard cap on upload size at the API boundary. .max files are usually 50-500MB.
// Tune later for paid tiers.
export const MAX_MODEL_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GB
