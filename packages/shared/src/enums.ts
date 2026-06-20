// Single source of truth for cross-app enums. Mirrors the Prisma enums so a
// rename here is enforced by typescript across api, worker and web.

export const MODEL_SOURCE_FORMATS = [
  'GLB',
  'GLTF',
  'MAX',
  'MAX_ARCHIVE',
  // .zip bundle: scene.gltf/.glb + .bin/texture sidecars. Never chosen at
  // upload time (.zip arrives as MAX_ARCHIVE) — the API inspects the ZIP's
  // central directory at `complete` and reclassifies (see zip-inspect.ts).
  'GLTF_ARCHIVE',
  // .zip bundle: one .obj scene + .mtl/texture sidecars. Reclassified from
  // MAX_ARCHIVE at upload-complete, then handled by dcc-converter-worker.
  'OBJ_ARCHIVE',
  'FBX',
  'OBJ',
] as const;
export type ModelSourceFormat = (typeof MODEL_SOURCE_FORMATS)[number];

/**
 * Formats currently accepted at upload time. `.zip` enters as MAX_ARCHIVE and
 * is classified at upload-complete time: max archives stay on MAX_CONVERSION,
 * glTF bundles become GLTF_ARCHIVE and go straight to model-processing,
 * OBJ bundles become OBJ_ARCHIVE and go through dcc-conversion.
 * `.fbx`/`.obj` are recognized for future support but rejected for now.
 */
export const SUPPORTED_UPLOAD_FORMATS: readonly ModelSourceFormat[] = [
  'GLB',
  'GLTF',
  'MAX',
  'MAX_ARCHIVE',
];

/**
 * Pipeline status seen by both the API and the dashboard.
 *
 *  UPLOADING  — bytes are landing into storage (rare, transient)
 *  QUEUED     — pending in a BullMQ queue (model-processing or max-conversion)
 *  CONVERTING — max-converter-worker is actively converting .max → .glb
 *  OPTIMIZING — model-processing worker is running gltf optimizations
 *  READY      — processed asset is available, viewer can load it
 *  FAILED     — processing failed; errorMessage is set
 */
export const MODEL_VERSION_STATUSES = [
  'UPLOADING',
  'QUEUED',
  'CONVERTING',
  'OPTIMIZING',
  'READY',
  'FAILED',
] as const;
export type ModelVersionStatus = (typeof MODEL_VERSION_STATUSES)[number];

export const IN_PROGRESS_STATUSES: readonly ModelVersionStatus[] = [
  'UPLOADING',
  'QUEUED',
  'CONVERTING',
  'OPTIMIZING',
];

export const PROCESSING_JOB_TYPES = [
  'MODEL_PROCESSING',
  'MAX_CONVERSION',
  // Generic CLI-based DCC conversion (FBX/OBJ/… → GLB) — apps/dcc-converter-worker.
  'DCC_CONVERSION',
] as const;
export type ProcessingJobType = (typeof PROCESSING_JOB_TYPES)[number];

export const PROCESSING_JOB_STATUSES = [
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  // Reconciler exhausted its recovery budget — needs operator attention.
  'REQUIRES_ATTENTION',
] as const;
export type ProcessingJobStatus = (typeof PROCESSING_JOB_STATUSES)[number];

/** Job states that still expect a live BullMQ job (reconciler watches these). */
export const ACTIVE_PROCESSING_JOB_STATUSES: readonly ProcessingJobStatus[] = ['QUEUED', 'RUNNING'];

/**
 * Tracks who produced the processed asset. Useful for UI hints
 * (dashboard shows a "mock conversion" notice when MOCK).
 */
export const CONVERSION_PROVIDERS = [
  'NATIVE_GLB_PASSTHROUGH',
  'MOCK',
  'MAXSCRIPT_3DSMAXBATCH',
  'MAXSCRIPT_3DSMAX',
  // DCC-converter-worker CLI toolchains.
  'BLENDER_HEADLESS',
  'FBX2GLTF',
  'ASSIMP',
] as const;
export type ConversionProvider = (typeof CONVERSION_PROVIDERS)[number];

/** Operating mode of the max-converter-worker. */
export const CONVERSION_MODES = ['mock', 'windows-local'] as const;
export type ConversionMode = (typeof CONVERSION_MODES)[number];

/** Queue names — shared by api and workers. */
export const QUEUE_NAMES = {
  MODEL_PROCESSING: 'model-processing',
  MAX_CONVERSION: 'max-conversion',
  DCC_CONVERSION: 'dcc-conversion',
} as const;

/**
 * C3 heavy lane (Phase 4). Kept OUT of QUEUE_NAMES on purpose so the API
 * capacity sweep (ALL_QUEUE_NAMES) and the format→queue routing table are
 * unaffected. It is inert until a safe heavy executor (External Merge, Phase 6)
 * exists and VIEWMARK_HEAVY_LANE_ENABLED is on — see resolveProcessingRoute.
 */
export const MODEL_PROCESSING_HEAVY_QUEUE = 'model-processing-heavy';

/** BullMQ job names — keep stable, workers match on these. */
export const JOB_NAMES = {
  PROCESS_MODEL: 'process-model',
  CONVERT_MAX: 'convert-max',
  CONVERT_DCC: 'convert-dcc',
} as const;
