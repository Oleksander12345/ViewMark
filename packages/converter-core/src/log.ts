/**
 * Structured one-line JSON logging shared by converter workers. Mirrors the
 * `{ts, tag, event, ...payload}` shape the rest of the stack greps for.
 * Never include secrets or absolute user paths in `payload`.
 */
export function logJob(tag: string, event: string, payload: Record<string, unknown> = {}): void {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ ts: new Date().toISOString(), tag, event, ...payload }));
}
