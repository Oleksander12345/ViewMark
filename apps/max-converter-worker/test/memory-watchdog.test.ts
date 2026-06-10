import { totalmem } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  defaultMemoryCapBytes,
  readMemoryCapBytes,
  readSystemHeadroomBytes,
  startMemoryWatchdog,
  sumProcessTreeBytes,
  type BreachReason,
  type MemorySample,
  type ProcessRow,
} from '../src/converters/memory-watchdog';

/**
 * The watchdog is the machine-safety net for heavy .max conversions. The
 * post-mortems it encodes: (a) memory must be attributed to the whole
 * 3dsmaxbatch → 3dsmax → MaxATFExporter tree, in COMMIT (working set goes
 * blind under pressure); (b) the SYSTEM headroom floor must fire even when
 * the tree is under its own cap (combined pressure killed the host twice);
 * (c) it fires exactly once; (d) a flaky sample never kills a healthy job.
 */

const GB = 1024 ** 3;

function sampleOf(rows: ProcessRow[], freeCommitBytes = 100 * GB): MemorySample {
  return { rows, system: { freePhysicalBytes: 8 * GB, freeCommitBytes } };
}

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

describe('env knobs', () => {
  it('tree cap defaults to 80% of physical RAM when unset', () => {
    expect(readMemoryCapBytes({})).toBe(Math.floor(totalmem() * 0.8));
    expect(defaultMemoryCapBytes()).toBe(Math.floor(totalmem() * 0.8));
  });

  it('tree cap converts MB → bytes; 0 disables; garbage falls back', () => {
    expect(readMemoryCapBytes({ MAX_CONVERTER_MEMORY_CAP_MB: '2048' })).toBe(2048 * 1024 * 1024);
    expect(readMemoryCapBytes({ MAX_CONVERTER_MEMORY_CAP_MB: '0' })).toBe(0);
    expect(readMemoryCapBytes({ MAX_CONVERTER_MEMORY_CAP_MB: 'lots' })).toBe(
      defaultMemoryCapBytes(),
    );
  });

  it('system headroom floor defaults to 2 GB; 0 disables; garbage falls back', () => {
    expect(readSystemHeadroomBytes({})).toBe(2048 * 1024 * 1024);
    expect(readSystemHeadroomBytes({ MAX_CONVERTER_SYSTEM_HEADROOM_MB: '4096' })).toBe(
      4096 * 1024 * 1024,
    );
    expect(readSystemHeadroomBytes({ MAX_CONVERTER_SYSTEM_HEADROOM_MB: '0' })).toBe(0);
    expect(readSystemHeadroomBytes({ MAX_CONVERTER_SYSTEM_HEADROOM_MB: 'nah' })).toBe(
      2048 * 1024 * 1024,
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

  it('fires once on a tree-cap breach, then stops polling', async () => {
    const samples: MemorySample[] = [
      sampleOf([{ pid: 1, ppid: 0, bytes: 100 }]), // under cap
      sampleOf([{ pid: 1, ppid: 0, bytes: 5000 }]), // over cap → breach
      sampleOf([{ pid: 1, ppid: 0, bytes: 9000 }]), // must never be reached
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
    const reason = onBreach.mock.calls[0]![0] as BreachReason;
    expect(reason).toEqual({ kind: 'tree-cap', treeBytes: 5000, capBytes: 1000 });
    await tick(300);
    expect(onBreach).toHaveBeenCalledTimes(1); // stopped after the breach
  });

  it('fires on the system headroom floor even when the tree is under its cap', async () => {
    const onBreach = vi.fn();
    startMemoryWatchdog({
      rootPid: 1,
      capBytes: 100 * GB, // tree cap effectively unreachable
      systemHeadroomBytes: 2 * GB,
      intervalMs: 100,
      // Tree is tiny, but the BOX is almost out of commit (WSL/browser etc.)
      sample: () => Promise.resolve(sampleOf([{ pid: 1, ppid: 0, bytes: 100 }], 1 * GB)),
      onBreach,
    });
    await tick(100);
    expect(onBreach).toHaveBeenCalledTimes(1);
    const reason = onBreach.mock.calls[0]![0] as BreachReason;
    expect(reason).toEqual({
      kind: 'system-headroom',
      freeCommitBytes: 1 * GB,
      floorBytes: 2 * GB,
    });
  });

  it('skips the system check when the sampler has no system data', async () => {
    const onBreach = vi.fn();
    startMemoryWatchdog({
      rootPid: 1,
      capBytes: 1000,
      systemHeadroomBytes: 2 * GB,
      intervalMs: 100,
      sample: () => Promise.resolve({ rows: [{ pid: 1, ppid: 0, bytes: 1 }], system: null }),
      onBreach,
    });
    await tick(300);
    expect(onBreach).not.toHaveBeenCalled();
  });

  it('never fires while under both limits and stops cleanly', async () => {
    const onBreach = vi.fn();
    const wd = startMemoryWatchdog({
      rootPid: 1,
      capBytes: 1000,
      systemHeadroomBytes: 1 * GB,
      intervalMs: 100,
      sample: () => Promise.resolve(sampleOf([{ pid: 1, ppid: 0, bytes: 999 }], 50 * GB)),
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

  it('is a no-op when both limits are disabled', async () => {
    const sample = vi.fn(() => Promise.resolve(sampleOf([{ pid: 1, ppid: 0, bytes: 10 * GB }], 0)));
    const onBreach = vi.fn();
    startMemoryWatchdog({
      rootPid: 1,
      capBytes: 0,
      systemHeadroomBytes: 0,
      intervalMs: 100,
      sample,
      onBreach,
    });
    await tick(500);
    expect(sample).not.toHaveBeenCalled();
    expect(onBreach).not.toHaveBeenCalled();
  });
});
