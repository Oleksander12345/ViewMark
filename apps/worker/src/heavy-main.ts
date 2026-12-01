import 'dotenv/config';

import { MODEL_PROCESSING_HEAVY_QUEUE } from '@viewmark/shared';

import { startModelProcessingWorker } from './run-worker';

/**
 * Heavy lane worker — consumes `model-processing-heavy` (the queue the normal
 * worker hands External-Merge jobs to) at concurrency 1 by default, so heavy
 * bounded-memory work is serialized and isolated from normal-job throughput on
 * the single shared server. Runs the same processModelJob with lane='heavy', so
 * it processes inline (never re-hands-off).
 *
 * Run as its OWN process so it can be placed under a scoped OS memory limit
 * (systemd MemoryMax / Docker mem_limit) — see docs/heavy-worker-memory-limits.md.
 * Only meaningful when VIEWMARK_HEAVY_LANE_ENABLED=true (else the normal worker
 * runs External Merge inline and nothing is handed to this queue).
 */
startModelProcessingWorker({
  queueName: MODEL_PROCESSING_HEAVY_QUEUE,
  lane: 'heavy',
  concurrency: Number(process.env.VIEWMARK_HEAVY_WORKER_CONCURRENCY ?? 1),
  workerName: 'model-processing-heavy-worker',
  tag: 'heavy-worker',
});
