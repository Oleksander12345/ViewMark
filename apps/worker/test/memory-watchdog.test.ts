import { describe, expect, it } from 'vitest';

import { evaluateMemoryBreach, startProcessingMemoryWatchdog } from '../src/memory-watchdog';

const MB = 1024 * 1024;

describe('evaluateMemoryBreach', () => {
  it('breaches when RSS exceeds the cap (controlled REQUIRES_ATTENTION trigger)', () => {
    const r = evaluateMemoryBreach(
      { rssBytes: 70_000 * MB, freeBytes: 100_000 * MB },
      { maxRssMb: 60_000, minFreeMb: 8_000 },
    );
    expect(r.breached).toBe(true);
    expect(r.reason).toMatch(/RSS/);
  });

  it('breaches when system free memory drops below the floor', () => {
    const r = evaluateMemoryBreach(
      { rssBytes: 1_000 * MB, freeBytes: 4_000 * MB },
      { maxRssMb: 60_000, minFreeMb: 8_000 },
    );
    expect(r.breached).toBe(true);
    expect(r.reason).toMatch(/free memory/);
  });

  it('does not breach within thresholds', () => {
    const r = evaluateMemoryBreach(
      { rssBytes: 10_000 * MB, freeBytes: 100_000 * MB },
      { maxRssMb: 60_000, minFreeMb: 8_000 },
    );
    expect(r.breached).toBe(false);
  });

  it('never breaches when both checks are disabled', () => {
    const r = evaluateMemoryBreach({ rssBytes: 999_999 * MB, freeBytes: 0 }, {});
    expect(r.breached).toBe(false);
  });
});

describe('startProcessingMemoryWatchdog', () => {
  it('is a no-op when no thresholds are set', () => {
    const wd = startProcessingMemoryWatchdog({ thresholds: {}, onBreach: () => {} });
    expect(wd.breach()).toBeNull();
    wd.stop();
  });

  it('fires onBreach once and records the reason', async () => {
    let fired = '';
    const wd = startProcessingMemoryWatchdog({
      thresholds: { minFreeMb: 8_000 },
      intervalMs: 5,
      sample: () => ({ rssBytes: 1_000 * MB, freeBytes: 1_000 * MB }), // below floor
      onBreach: (reason) => {
        fired = reason;
      },
    });
    await new Promise((r) => setTimeout(r, 25));
    wd.stop();
    expect(fired).toMatch(/free memory/);
    expect(wd.breach()).toMatch(/free memory/);
  });
});
