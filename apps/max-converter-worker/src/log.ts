/**
 * Single-line JSON logger for the max-converter-worker.
 *
 * One event per line so the logs are ingestible by any log shipper later
 * without parsing free-form strings. Tag is always set to make grep-friendly
 * filtering trivial (e.g. `grep '"tag":"max-converter"' worker.log`).
 *
 * Never log secrets: env vars holding passwords, presigned URLs, or storage
 * credentials must not enter this stream. The fields here are explicitly
 * whitelisted; callers cannot accidentally splat a config object.
 */
export type JobLogFields = {
  event:
    | 'job.start'
    | 'job.skipped'
    | 'job.success'
    | 'job.failed'
    | 'job.attempt'
    | 'job.attempt-failed'
    | 'job.warning'
    | 'doctor.run';
  modelVersionId?: string;
  processingJobId?: string;
  sourceFormat?: string;
  conversionProvider?: string;
  projectId?: string;
  workerName?: string;
  queueName?: string;
  bullmqJobId?: string;
  step?: string;
  attempt?: number;
  status?: string;
  errorCode?: string;
  errorMessage?: string;
  mode?: string;
  // Fidelity-first split policy diagnostics (per-attempt).
  splitStrategy?: string;
  effectiveStrategy?: string;
  batchSize?: number;
  fallbackTrigger?: string;
  exitCode?: number;
  originalKey?: string;
  processedKey?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  reason?: string;
  message?: string;
};

export function logJob(fields: JobLogFields): void {
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      tag: 'max-converter',
      ...fields,
    }),
  );
}
