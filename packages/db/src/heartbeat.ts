import type { PrismaClient } from '@prisma/client';

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

export type ProcessingHeartbeat = {
  /** Stop the heartbeat. Safe to call multiple times. */
  stop: () => void;
};

/**
 * Periodically stamp `ProcessingJob.lastHeartbeatAt` while a worker is running
 * a job. This is the liveness signal the reconciler uses to distinguish a
 * slow-but-alive job from a worker that died — independent of BullMQ's
 * (deliberately long) lock duration.
 *
 * Best-effort: a failed write never throws into the job. Writes start
 * immediately so a job that dies seconds after pickup still leaves a fresh-ish
 * stamp, and the timer is unref'd so it can't keep the process alive.
 */
export function startProcessingHeartbeat(
  prisma: PrismaClient,
  processingJobId: string,
  intervalMs: number = DEFAULT_HEARTBEAT_INTERVAL_MS,
): ProcessingHeartbeat {
  let stopped = false;

  const beat = async (): Promise<void> => {
    if (stopped) return;
    try {
      await prisma.processingJob.update({
        where: { id: processingJobId },
        data: { lastHeartbeatAt: new Date() },
      });
    } catch {
      // Liveness is advisory; never break the job on a heartbeat write failure.
    }
  };

  void beat();
  const timer = setInterval(() => void beat(), Math.max(1_000, intervalMs));
  timer.unref?.();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
