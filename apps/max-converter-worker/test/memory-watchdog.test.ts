import { totalmem } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  defaultMemoryCapBytes,
  readMemoryCapBytes,
  startMemoryWatchdog,
  sumProcessTreeBytes,
  type ProcessRow,
} from '../src/converters/memory-watchdog';

/**
 * The watchdog is the machine-safety net for heavy .max conversions: it must
 * (a) attribute memory to the whole 3dsmaxbatch → 3dsmax → MaxATFExporter
 * tree, (b) fire exactly once past the cap, and (c) never let a flaky sample
 * kill a healthy job. All three behaviours are pinned here with a fake
 * sampler + fake timers — no real processes involved.
 */

const GB = 1024 ** 3;

describe('sumProcessTreeBytes', () => {
  // 100 = 3dsmaxbatch → 200 = 3dsmax → 300 = MaxATFExporter; 999 unrelated.
  const rows: ProcessRow[] = [
    { pid: 100, ppid: 1, bytes: 50 },
    { pid: 200, ppid: 100, bytes: 9 * GB },
    { pid: 300, ppid: 200, bytes: 5 * GB },
    { pid: 999, ppid: 1, bytes: 4 * GB },
  ];

  it('sums the root and every descendant, ignoring unrelated processes', () => {
    expect(sumProcessTreeBytes(rows, 100)).toBe(50 + 9 * GB + 5 * GB);
  });

  it('sums a subtree only', () => {
    expect(sumProcessTreeBytes(rows, 200)).toBe(9 * GB + 5 * GB);
  });

  it('returns 0 for an unknown root', () => {
    expect(sumProcessTreeBytes(rows, 12345)).toBe(0);
  });

  it('survives a pid cycle without looping', () => {
    const cyclic: ProcessRow[] = [
      { pid: 1, ppid: 2, bytes: 10 },
      { pid: 2, ppid: 1, bytes: 20 },
    ];
    expect(sumProcessTreeBytes(cyclic, 1)).toBe(30);
  });
});

describe('readMemoryCapBytes', () => {
  it('defaults to 80% of physical RAM when unset', () => {
    expect(readMemoryCapBytes({})).toBe(Math.floor(totalmem() * 0.8));
    expect(defaultMemoryCapBytes()).toBe(Math.floor(totalmem() * 0.8));
  });

  it('converts the env value from MB to bytes', () => {
    expect(readMemoryCapBytes({ MAX_CONVERTER_MEMORY_CAP_MB: '2048' })).toBe(2048 * 1024 * 1024);
  });

  it('0 disables the watchdog', () => {
    expect(readMemoryCapBytes({ MAX_CONVERTER_MEMORY_CAP_MB: '0' })).toBe(0);
  });

  it('garbage falls back to the default, never to disabled', () => {
    expect(readMemoryCapBytes({ MAX_CONVERTER_MEMORY_CAP_MB: 'lots' })).toBe(
      defaultMemoryCapBytes(),
    );
  });
});

describe('startMemoryWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Run pending timer callbacks AND the promise chain inside them. */
  async function tick(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }

  it('fires onBreach once when the tree exceeds the cap, then stops polling', async () => {
    const samples: ProcessRow[][] = [
      [{ pid: 1, ppid: 0, bytes: 100 }], // under cap
      [{ pid: 1, ppid: 0, bytes: 5000 }], // over cap → breach
      [{ pid: 1, ppid: 0, bytes: 9000 }], // must never be reached
    ];
    let calls = 0;
    const onBreach = vi.fn();
    startMemoryWatchdog({
      rootPid: 1,
      capBytes: 1000,
      intervalMs: 100,
      sample: () => Promise.resolve(samples[Math.min(calls++, samples.length - 1)]!),
      onBreach,
    });

    await tick(100);
    expect(onBreach).not.toHaveBeenCalled();
    await tick(100);
    expect(onBreach).toHaveBeenCalledTimes(1);
    expect(onBreach).toHaveBeenCalledWith(5000);
    await tick(300);
    expect(onBreach).toHaveBeenCalledTimes(1); // stopped after the breach
  });

  it('never fires while under the cap and stops cleanly', async () => {
    const onBreach = vi.fn();
    const wd = startMemoryWatchdog({
      rootPid: 1,
      capBytes: 1000,
      intervalMs: 100,
      sample: () => Promise.resolve([{ pid: 1, ppid: 0, bytes: 999 }]),
      onBreach,
    });
    await tick(500);
    wd.stop();
    await tick(500);
    expect(onBreach).not.toHaveBeenCalled();
  });

  it('ignores sampler failures (a flaky sample never kills a healthy job)', async () => {
    const onBreach = vi.fn();
    startMemoryWatchdog({
      rootPid: 1,
      capBytes: 1000,
      intervalMs: 100,
      sample: () => Promise.reject(new Error('CIM unavailable')),
      onBreach,
    });
    await tick(500);
    expect(onBreach).not.toHaveBeenCalled();
  });

  it('is a no-op when the cap is 0 (disabled)', async () => {
    const sample = vi.fn(() => Promise.resolve([{ pid: 1, ppid: 0, bytes: 10 * GB }]));
    const onBreach = vi.fn();
    startMemoryWatchdog({ rootPid: 1, capBytes: 0, intervalMs: 100, sample, onBreach });
    await tick(500);
    expect(sample).not.toHaveBeenCalled();
    expect(onBreach).not.toHaveBeenCalled();
  });
});
