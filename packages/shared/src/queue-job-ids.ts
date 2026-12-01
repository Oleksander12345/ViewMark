import type { ProcessingJobType } from './enums';

/**
 * Deterministic BullMQ job ids.
 *
 * The id is derived purely from (job type, modelVersionId), so it is:
 *  - stable across a Redis wipe / restart — the reconciler can recompute it
 *    from a PostgreSQL row and re-enqueue the exact same job,
 *  - idempotent at the BullMQ layer — a second `add` with the same id while the
 *    job exists is a no-op, so concurrent producers/reconciler can't duplicate,
 *  - usable as a DB uniqueness key — it is stored in `ProcessingJob.jobId`
 *    (which is `@unique`), so at most one *active* job per (modelVersionId,type)
 *    can hold it. A terminal row releases it (jobId set to null) before requeue.
 *
 * MUST NOT contain ':' — older BullMQ rejects custom ids with a colon.
 */
const QUEUE_JOB_ID_PREFIX: Record<ProcessingJobType, string> = {
  MODEL_PROCESSING: 'model-processing',
  MAX_CONVERSION: 'max-conversion',
  DCC_CONVERSION: 'dcc-conversion',
};

export function processingQueueJobId(type: ProcessingJobType, modelVersionId: string): string {
  return `${QUEUE_JOB_ID_PREFIX[type]}-${modelVersionId}`;
}

/** Back-compat alias — the MODEL_PROCESSING handoff id used by converter workers. */
export function modelProcessingQueueJobId(modelVersionId: string): string {
  return processingQueueJobId('MODEL_PROCESSING', modelVersionId);
}
