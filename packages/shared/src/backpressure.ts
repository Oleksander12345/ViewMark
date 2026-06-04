/**
 * Queue backpressure: when processing queues back up faster than the workers
 * drain them, the API stops accepting new uploads and the client pauses
 * submitting. A hysteresis band (high/low water) keeps the gate from flapping
 * when the depth hovers right at the threshold.
 *
 * Heavy .max conversions run at concurrency 1 and take minutes each, so even a
 * dozen queued jobs is a real backlog — keep the defaults conservative.
 */
export const DEFAULT_QUEUE_HIGH_WATER = 12;
export const DEFAULT_QUEUE_LOW_WATER = 6;

/**
 * Decide whether the API should accept new work given the current queue depth
 * and the previous gate state. Closes at `highWater`, reopens only once depth
 * falls back to `lowWater`; in between it holds the previous decision.
 */
export function computeQueueAccepting(
  depth: number,
  prevAccepting: boolean,
  highWater: number = DEFAULT_QUEUE_HIGH_WATER,
  lowWater: number = DEFAULT_QUEUE_LOW_WATER,
): boolean {
  if (depth >= highWater) return false;
  if (depth <= lowWater) return true;
  return prevAccepting;
}
