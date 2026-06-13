import {
  JOB_NAMES,
  QUEUE_NAMES,
  type ModelSourceFormat,
  type ProcessingJobType,
} from './enums';

/**
 * Single source of truth for "which pipeline does a source format take".
 *
 * The architecture is a modular monolith with converter workers behind
 * queues: native formats go straight to optimization (model-processing);
 * everything else first visits a converter worker that produces a GLB and
 * re-enqueues the version into model-processing. Adding a format =
 * one entry in {@link FORMAT_JOB_TYPE} (+ a converter that serves the
 * queue) — the API's producer code never changes again.
 */

export type ConversionRoute = {
  jobType: ProcessingJobType;
  /** BullMQ queue the job lands in. */
  queue: (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
  /** BullMQ job name — workers match on this. */
  jobName: (typeof JOB_NAMES)[keyof typeof JOB_NAMES];
  /** Producer-side retry policy. Conversions are heavy → fewer retries. */
  attempts: number;
  backoffDelayMs: number;
};

/** Per-job-type queue + retry policy. */
export const JOB_TYPE_ROUTES: Record<ProcessingJobType, ConversionRoute> = {
  MODEL_PROCESSING: {
    jobType: 'MODEL_PROCESSING',
    queue: QUEUE_NAMES.MODEL_PROCESSING,
    jobName: JOB_NAMES.PROCESS_MODEL,
    attempts: 3,
    backoffDelayMs: 5_000,
  },
  MAX_CONVERSION: {
    jobType: 'MAX_CONVERSION',
    queue: QUEUE_NAMES.MAX_CONVERSION,
    jobName: JOB_NAMES.CONVERT_MAX,
    attempts: 2,
    backoffDelayMs: 15_000,
  },
  DCC_CONVERSION: {
    jobType: 'DCC_CONVERSION',
    queue: QUEUE_NAMES.DCC_CONVERSION,
    jobName: JOB_NAMES.CONVERT_DCC,
    attempts: 2,
    backoffDelayMs: 15_000,
  },
};

/**
 * Which job type handles each source format. Formats not yet accepted at
 * upload time (see SUPPORTED_UPLOAD_FORMATS) are still routed here so the
 * route exists the moment the upload gate opens.
 */
export const FORMAT_JOB_TYPE: Record<ModelSourceFormat, ProcessingJobType> = {
  GLB: 'MODEL_PROCESSING',
  GLTF: 'MODEL_PROCESSING',
  MAX: 'MAX_CONVERSION',
  MAX_ARCHIVE: 'MAX_CONVERSION',
  // The model-processing worker extracts the zip + packs the glTF into a
  // self-contained GLB before optimizing — no converter host needed.
  GLTF_ARCHIVE: 'MODEL_PROCESSING',
  OBJ_ARCHIVE: 'DCC_CONVERSION',
  FBX: 'DCC_CONVERSION',
  OBJ: 'DCC_CONVERSION',
};

/** Resolve the full route for a source format. */
export function routeForFormat(format: ModelSourceFormat): ConversionRoute {
  return JOB_TYPE_ROUTES[FORMAT_JOB_TYPE[format]];
}

/** Every queue the system uses — capacity checks iterate this. */
export const ALL_QUEUE_NAMES: readonly string[] = Object.values(QUEUE_NAMES);
