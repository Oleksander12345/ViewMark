import { describe, expect, it } from 'vitest';

import { computeQueueAccepting } from '../src/backpressure';

describe('computeQueueAccepting — hysteresis gate', () => {
  it('accepts below the low-water mark', () => {
    expect(computeQueueAccepting(0, true, 12, 6)).toBe(true);
    expect(computeQueueAccepting(6, false, 12, 6)).toBe(true); // <= low reopens
  });

  it('rejects at/above the high-water mark', () => {
    expect(computeQueueAccepting(12, true, 12, 6)).toBe(false);
    expect(computeQueueAccepting(20, true, 12, 6)).toBe(false);
  });

  it('holds the previous decision inside the band (no flapping)', () => {
    // depth between low(6) and high(12): keep whatever we were.
    expect(computeQueueAccepting(8, true, 12, 6)).toBe(true);
    expect(computeQueueAccepting(8, false, 12, 6)).toBe(false);
  });

  it('models a full close→reopen cycle', () => {
    let accepting = true;
    accepting = computeQueueAccepting(13, accepting, 12, 6); // spike → close
    expect(accepting).toBe(false);
    accepting = computeQueueAccepting(9, accepting, 12, 6); // draining, still in band → stay closed
    expect(accepting).toBe(false);
    accepting = computeQueueAccepting(5, accepting, 12, 6); // below low → reopen
    expect(accepting).toBe(true);
  });
});
