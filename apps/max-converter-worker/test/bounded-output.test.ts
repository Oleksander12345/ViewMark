import { describe, expect, it } from 'vitest';

import { BoundedCapture } from '../src/converters/bounded-output';

describe('BoundedCapture', () => {
  it('passes small output through unchanged', () => {
    const c = new BoundedCapture(100);
    c.push('hello ');
    c.push('world');
    expect(c.toString()).toBe('hello world');
    expect(c.droppedChars).toBe(0);
  });

  it('keeps head + tail and drops the middle when over the cap', () => {
    const c = new BoundedCapture(10); // headCap 5, tailCap 5
    c.push('AAAAA'); // head
    c.push('BBBBBBBBBB'); // middle (dropped)
    c.push('ZZZZZ'); // tail
    const out = c.toString();
    expect(out.startsWith('AAAAA')).toBe(true);
    expect(out.endsWith('ZZZZZ')).toBe(true);
    expect(out).toContain('truncated');
    expect(c.droppedChars).toBeGreaterThan(0);
  });

  it('bounds memory regardless of how much is pushed', () => {
    const cap = 1000;
    const c = new BoundedCapture(cap);
    for (let i = 0; i < 10_000; i++) c.push('0123456789'); // 100k chars total
    // Stored content (head + tail) never exceeds the cap.
    expect(c.toString().length).toBeLessThanOrEqual(cap + 64); // + truncation marker
    expect(c.droppedChars).toBe(100_000 - cap);
  });

  it('reconstructs the original when total is exactly the cap', () => {
    const c = new BoundedCapture(8);
    c.push('12345678');
    expect(c.toString()).toBe('12345678');
    expect(c.droppedChars).toBe(0);
  });

  it('handles a single oversized chunk', () => {
    const c = new BoundedCapture(6); // head 3, tail 3
    c.push('ABCDEFGHIJ'); // 10 chars
    const out = c.toString();
    expect(out.startsWith('ABC')).toBe(true);
    expect(out.endsWith('HIJ')).toBe(true);
    expect(c.droppedChars).toBe(4); // DEFG dropped
  });
});
