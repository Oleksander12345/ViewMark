import { describe, expect, it } from 'vitest';

import { parsePreflightFactor } from '../src/converters/windows-local';

describe('parsePreflightFactor', () => {
  it('disables the pre-flight gate by default', () => {
    expect(parsePreflightFactor(undefined)).toBe(0);
    expect(parsePreflightFactor('')).toBe(0);
    expect(parsePreflightFactor('not-a-number')).toBe(0);
  });

  it('keeps explicit positive factors as an opt-in guard', () => {
    expect(parsePreflightFactor('12')).toBe(12);
    expect(parsePreflightFactor('0')).toBe(0);
    expect(parsePreflightFactor('-1')).toBe(0);
  });
});
