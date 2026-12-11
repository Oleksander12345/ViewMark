import { Queue } from 'bullmq';
import type { TraceCarrier } from '@viewmark/observability';
import { JOB_NAMES, QUEUE_NAMES, type RedisConnectionOptions } from '@viewmark/shared';

export { JOB_NAMES, QUEUE_NAMES };

/** Every conversion/processing queue carries the same payload. */
export type ProcessingQueueJobData = {
  modelVersionId: string;
  processingJobId: string;
  processId?: string;
  actorCorrelationId?: string;
  traceContext?: TraceCarrier;
};

// Back-compat aliases (existing call sites / tests).
export type ModelProcessingJobData = ProcessingQueueJobData;
export type MaxConversionJobData = ProcessingQueueJobData;

/**
 * BullMQ connection options — standalone OR Sentinel, produced by the shared
 * `buildRedisConnectionOptions`. Kept as a named alias so call sites read the
 * same as before; the shape now also carries Sentinel fields.
 */
export type QueueConnection = RedisConnectionOptions;

/**
 * Lazily-created BullMQ producer per queue name. Generic so adding a new
 * conversion queue (see JOB_TYPE_ROUTES in @viewmark/shared) needs no new
 * code here — the routing table is the only thing that grows.
 */
const _queues = new Map<string, Queue<ProcessingQueueJobData>>();

export function getQueue(conn: QueueConnection, name: string): Queue<ProcessingQueueJobData> {
  let q = _queues.get(name);
  if (!q) {
    // Pass the connection options through verbatim so Sentinel fields
    // (sentinels/name/sentinelPassword) survive. BullMQ/ioredis switches to
    // Sentinel mode automatically when `sentinels` is present.
    q = new Queue<ProcessingQueueJobData>(name, { connection: conn });
    _queues.set(name, q);
  }
  return q;
}

export function getModelProcessingQueue(conn: QueueConnection): Queue<ProcessingQueueJobData> {
  return getQueue(conn, QUEUE_NAMES.MODEL_PROCESSING);
}

export function getMaxConversionQueue(conn: QueueConnection): Queue<ProcessingQueueJobData> {
  return getQueue(conn, QUEUE_NAMES.MAX_CONVERSION);
}
