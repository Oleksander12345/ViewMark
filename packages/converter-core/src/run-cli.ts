import { spawn } from 'node:child_process';

/**
 * Bounded stdout/stderr capture: keeps the head + tail (where errors live),
 * drops the middle. A chatty CLI conversion must not grow logs unbounded in
 * RAM right next to a converter process that may already be near its memory
 * ceiling. (Same design as the MAX worker's BoundedCapture; lives here so
 * every converter worker shares one implementation.)
 */
export class BoundedCapture {
  private readonly headCap: number;
  private readonly tailCap: number;
  private head = '';
  private tail = '';
  private droppedChars = 0;

  constructor(capChars: number) {
    const cap = Math.max(2, Math.floor(capChars) || 2);
    this.headCap = Math.floor(cap / 2);
    this.tailCap = cap - this.headCap;
  }

  push(chunk: string): void {
    if (this.head.length < this.headCap) {
      const room = this.headCap - this.head.length;
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
      if (!chunk) return;
    }
    this.tail += chunk;
    if (this.tail.length > this.tailCap) {
      this.droppedChars += this.tail.length - this.tailCap;
      this.tail = this.tail.slice(this.tail.length - this.tailCap);
    }
  }

  toString(): string {
    if (this.droppedChars === 0) return this.head + this.tail;
    return `${this.head}\n…[dropped ${this.droppedChars} chars]…\n${this.tail}`;
  }
}

export type RunCliOptions = {
  timeoutMs: number;
  /** Cap on captured chars per stream. Default ~1 MB. */
  logCapChars?: number;
};

export type RunCliResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

const DEFAULT_LOG_CAP_CHARS = 1_000_000;

/**
 * Spawn a CLI converter with a hard timeout and bounded log capture. On
 * timeout the process is killed and the result carries `timedOut: true`
 * (the caller decides the error message). Never rejects for a non-zero
 * exit — that's a converter-level failure the caller maps to a clean
 * markFailed; it rejects only for spawn-level errors (binary not found).
 */
export function runCliWithTimeout(
  exe: string,
  args: string[],
  options: RunCliOptions,
): Promise<RunCliResult> {
  const logCap = options.logCapChars ?? DEFAULT_LOG_CAP_CHARS;
  return new Promise((resolveProm, rejectProm) => {
    const child = spawn(exe, args, { windowsHide: true });
    const stdout = new BoundedCapture(logCap);
    const stderr = new BoundedCapture(logCap);
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs);

    child.stdout.on('data', (d: Buffer) => {
      stdout.push(d.toString());
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr.push(d.toString());
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      rejectProm(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveProm({
        exitCode: code ?? -1,
        stdout: stdout.toString(),
        stderr: stderr.toString(),
        timedOut,
      });
    });
  });
}
