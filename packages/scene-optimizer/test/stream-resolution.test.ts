import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_STREAM_AUTO_BYTES, resolvePartStreaming } from '../src/runner';

/**
 * resolvePartStreaming is the production default for the flat-RAM streaming
 * path: small scenes stay buffered (weld-optimal), large scenes stream. The
 * decision affects every upload, so each mode is pinned here.
 */
describe('resolvePartStreaming', () => {
  const ORIGINAL = { ...process.env };

  beforeEach(() => {
    delete process.env.VIEWMARK_STREAMING;
    delete process.env.VIEWMARK_STREAMING_AUTO_BYTES;
  });
  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  const small = 10 * 1024 * 1024; // 10 MB
  const large = 1024 * 1024 * 1024; // 1 GB

  it('an explicit boolean always wins over env + size', () => {
    process.env.VIEWMARK_STREAMING = '0';
    expect(resolvePartStreaming(true, small)).toBe(true);
    process.env.VIEWMARK_STREAMING = '1';
    expect(resolvePartStreaming(false, large)).toBe(false);
  });

  it('forces on for 1/on/force/true regardless of size', () => {
    for (const v of ['1', 'on', 'force', 'true', 'TRUE']) {
      process.env.VIEWMARK_STREAMING = v;
      expect(resolvePartStreaming(undefined, small)).toBe(true);
    }
  });

  it('forces off for 0/off/false regardless of size', () => {
    for (const v of ['0', 'off', 'false', 'OFF']) {
      process.env.VIEWMARK_STREAMING = v;
      expect(resolvePartStreaming(undefined, large)).toBe(false);
    }
  });

  it('auto (unset): streams only at/above the default threshold', () => {
    expect(resolvePartStreaming(undefined, DEFAULT_STREAM_AUTO_BYTES - 1)).toBe(false);
    expect(resolvePartStreaming(undefined, DEFAULT_STREAM_AUTO_BYTES)).toBe(true);
    expect(resolvePartStreaming(undefined, large)).toBe(true);
  });

  it('auto: explicit "auto" string behaves like unset', () => {
    process.env.VIEWMARK_STREAMING = 'auto';
    expect(resolvePartStreaming(undefined, small)).toBe(false);
    expect(resolvePartStreaming(undefined, large)).toBe(true);
  });

  it('honours the VIEWMARK_STREAMING_AUTO_BYTES threshold override', () => {
    process.env.VIEWMARK_STREAMING_AUTO_BYTES = String(5 * 1024 * 1024); // 5 MB
    expect(resolvePartStreaming(undefined, small)).toBe(true); // 10 MB > 5 MB now
  });

  it('falls back to the default threshold when the override is garbage', () => {
    process.env.VIEWMARK_STREAMING_AUTO_BYTES = 'nonsense';
    expect(resolvePartStreaming(undefined, small)).toBe(false);
    expect(resolvePartStreaming(undefined, large)).toBe(true);
  });
});
