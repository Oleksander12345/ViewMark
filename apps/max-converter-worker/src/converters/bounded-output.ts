/**
 * Bounded capture for a child process's stdout/stderr.
 *
 * 3ds Max can emit a very chatty log on a large or problematic scene; the old
 * `stdout += d.toString()` accumulated it unbounded in RAM next to the 3ds Max
 * process that's already near its memory ceiling. This keeps the FIRST and LAST
 * `capChars/2` characters and drops the middle — the two regions that actually
 * matter for debugging (startup/plugin errors at the head, the crash / OOM
 * / timeout tail at the end) — recording how much was dropped.
 *
 * Unit is characters (the stream is decoded per chunk via `toString()`); the
 * cap is approximate, which is fine for a debug log.
 */
export class BoundedCapture {
  private head = '';
  private tail = '';
  private dropped = 0;
  private readonly headCap: number;
  private readonly tailCap: number;

  constructor(capChars: number) {
    const cap = Math.max(2, Math.floor(capChars));
    this.headCap = Math.ceil(cap / 2);
    this.tailCap = cap - this.headCap;
  }

  push(chunk: string): void {
    if (!chunk) return;
    // Fill the head first.
    if (this.head.length < this.headCap) {
      const room = this.headCap - this.head.length;
      if (chunk.length <= room) {
        this.head += chunk;
        return;
      }
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    // Everything past the head rolls through the tail window.
    this.tail += chunk;
    if (this.tail.length > this.tailCap) {
      const over = this.tail.length - this.tailCap;
      this.tail = this.tail.slice(over);
      this.dropped += over;
    }
  }

  /** Total characters dropped from the middle (0 if nothing was truncated). */
  get droppedChars(): number {
    return this.dropped;
  }

  toString(): string {
    if (this.dropped === 0) return this.head + this.tail;
    return `${this.head}\n…[${this.dropped} chars truncated]…\n${this.tail}`;
  }
}
