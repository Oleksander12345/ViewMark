import { describe, expect, it } from 'vitest';

import { BoundedCapture, runCliWithTimeout } from '../src/run-cli';

describe('BoundedCapture', () => {
  it('passes small output through verbatim', () => {
    const c = new BoundedCapture(100);
    c.push('hello ');
    c.push('world');
    expect(c.toString()).toBe('hello world');
  });

  it('keeps head + tail and reports dropped chars', () => {
    const c = new BoundedCapture(10);
    c.push('AAAAA');
    c.push('BBBBBBBBBB');
    c.push('CCCCC');
    const out = c.toString();
    expect(out.startsWith('AAAAA')).toBe(true);
    expect(out.endsWith('CCCCC')).toBe(true);
    expect(out).toMatch(/dropped \d+ chars/);
  });
});

describe('runCliWithTimeout', () => {
  it('captures stdout/stderr and the exit code', async () => {
    const r = await runCliWithTimeout(
      process.execPath,
      ['-e', 'console.log("out"); console.error("err"); process.exit(3)'],
      { timeoutMs: 30_000 },
    );
    expect(r.exitCode).toBe(3);
    expect(r.stdout).toContain('out');
    expect(r.stderr).toContain('err');
    expect(r.timedOut).toBe(false);
  });

  it('kills the process on timeout and flags timedOut', async () => {
    const r = await runCliWithTimeout(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60_000)'],
      { timeoutMs: 500 },
    );
    expect(r.timedOut).toBe(true);
    expect(r.exitCode).not.toBe(0);
  });

  it('rejects when the binary does not exist (spawn-level error)', async () => {
    await expect(
      runCliWithTimeout('definitely-not-a-real-binary-xyz', [], { timeoutMs: 1000 }),
    ).rejects.toThrow();
  });
});
