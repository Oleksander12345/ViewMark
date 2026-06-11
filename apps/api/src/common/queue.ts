import { Queue } from 'bullmq';
import { JOB_NAMES, QUEUE_NAMES } from '@viewmark/shared';

export { JOB_NAMES, QUEUE_NAMES };

/** Every conversion/processing queue carries the same payload. */
export type ProcessingQueueJobData = {
  modelVersionId: string;
  processingJobId: string;
};

// Back-compat aliases (existing call sites / tests).
export type ModelProcessingJobData = ProcessingQueueJobData;
export type MaxConversionJobData = ProcessingQueueJobData;

export type QueueConnection = {
  host: string;
  port: number;
  password?: string;
};

/**
 * Lazily-created BullMQ producer per queue name. Generic so adding a new
 * conversion queue (see JOB_TYPE_ROUTES in @viewmark/shared) needs no new
 * code here — the routing table is the only thing that grows.
 */
const _queues = new Map<string, Queue<ProcessingQueueJobData>>();

export function getQueue(conn: QueueConnection, name: string): Queue<ProcessingQueueJobData> {
  let q = _queues.get(name);
  if (!q) {
    q = new Queue<ProcessingQueueJobData>(name, {
      connection: { host: conn.host, port: conn.port, password: conn.password },
    });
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
