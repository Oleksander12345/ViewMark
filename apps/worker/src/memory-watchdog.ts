import { freemem } from 'node:os';

/**
 * Heavy-path memory watchdog for the model-processing worker.
 *
 * Polls the worker's own RSS and the system's free RAM. On the first breach it
 * calls `onBreach` and stops — the caller converts that into a controlled
 * REQUIRES_ATTENTION at the next safe boundary, instead of letting the host OOM.
 *
 * Why not rely on --max-old-space-size: the heavy terms here are off-heap
 * (Buffer / Uint8Array for GLB + chunks), so the V8 heap cap doesn't see them.
 * RSS + system free memory do. True pre-emption of a running CPU-bound step is
 * not possible in single-threaded Node — the OS-level limit (cgroup/systemd) +
 * C1 reconciler are the hard backstop; this watchdog is the graceful first line.
 */

const MB = 1024 * 1024;

export type MemorySample = { rssBytes: number; freeBytes: number };

export type WatchdogThresholds = {
  /** Fail if worker RSS exceeds this (MB). 0/undefined disables the RSS check. */
  maxRssMb?: number;
  /** Fail if system free memory drops below this (MB). 0/undefined disables it. */
  minFreeMb?: number;
};

export type BreachResult = { breached: boolean; reason?: string };

/** Pure breach decision — unit-testable without timers or real memory. */
export function evaluateMemoryBreach(
  sample: MemorySample,
  thresholds: WatchdogThresholds,
): BreachResult {
  if (
    thresholds.maxRssMb &&
    thresholds.maxRssMb > 0 &&
    sample.rssBytes > thresholds.maxRssMb * MB
  ) {
    return {
      breached: true,
      reason: `heavy worker RSS ${Math.round(sample.rssBytes / MB)}MB exceeded cap ${thresholds.maxRssMb}MB`,
    };
  }
  if (
    thresholds.minFreeMb &&
    thresholds.minFreeMb > 0 &&
    sample.freeBytes < thresholds.minFreeMb * MB
  ) {
    return {
      breached: true,
      reason: `system free memory ${Math.round(sample.freeBytes / MB)}MB below floor ${thresholds.minFreeMb}MB`,
    };
  }
  return { breached: false };
}

export type ProcessingMemoryWatchdog = {
  /** Stop polling. Safe to call multiple times. */
  stop: () => void;
  /** The breach reason if one fired, else null. */
  breach: () => string | null;
};

export type WatchdogDeps = {
  thresholds: WatchdogThresholds;
  intervalMs?: number;
  /** Injectable for tests; defaults to real RSS + os.freemem. */
  sample?: () => MemorySample;
  onBreach: (reason: string) => void;
};

export function startProcessingMemoryWatchdog(deps: WatchdogDeps): ProcessingMemoryWatchdog {
  const sample =
    deps.sample ?? (() => ({ rssBytes: process.memoryUsage().rss, freeBytes: freemem() }));
  let breachReason: string | null = null;
  let stopped = false;

  // Nothing to watch → cheap no-op (keeps callers branch-free).
  if (!deps.thresholds.maxRssMb && !deps.thresholds.minFreeMb) {
    return { stop: () => {}, breach: () => null };
  }

  const timer = setInterval(() => {
    if (stopped) return;
    const result = evaluateMemoryBreach(sample(), deps.thresholds);
    if (result.breached && breachReason === null) {
      breachReason = result.reason ?? 'memory_watchdog_breach';
      stopped = true;
      clearInterval(timer);
      deps.onBreach(breachReason);
    }
  }, deps.intervalMs ?? 2_000);
  timer.unref?.();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    breach: () => breachReason,
  };
}
