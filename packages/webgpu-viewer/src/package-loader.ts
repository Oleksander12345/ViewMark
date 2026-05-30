import { parseManifest, type SceneManifest } from '@viewmark/scene';

/**
 * Fetch a scene manifest + every chunk's binary payload over HTTP.
 *
 * Chunk requests run through a bounded-concurrency pool rather than a
 * single `Promise.all`: a pathological scene (thousands of chunks) would
 * otherwise open thousands of simultaneous connections and the browser
 * fails some of them with an opaque `Failed to fetch`. The pool keeps at
 * most `concurrency` requests in flight, preserves result order, and
 * reports progress as each chunk resolves.
 */

export type LoadedChunk = { id: string; binary: ArrayBuffer };

export type LoadedScene = {
  manifest: SceneManifest;
  chunks: LoadedChunk[];
  /** Used internally to time the load; surfaced via `viewer.getStats()`. */
  timing: {
    manifestMs: number;
    chunksMs: number;
  };
};

export type LoadOptions = {
  signal?: AbortSignal;
  /** Override the relative-URL resolver. Defaults to URL constructor. */
  resolveChunkUrl?: (manifestUrl: string, chunkUri: string) => string;
  /**
   * Max simultaneous chunk requests. Defaults to {@link DEFAULT_CHUNK_CONCURRENCY}.
   * Values < 1 are clamped to 1.
   */
  concurrency?: number;
  /**
   * Called after each chunk finishes downloading, with cumulative counts.
   * Lets the UI show a determinate progress bar for large packages.
   */
  onChunkProgress?: (loaded: number, total: number) => void;
};

/** Default simultaneous chunk requests — well under typical browser per-host caps. */
export const DEFAULT_CHUNK_CONCURRENCY = 12;

export async function loadScenePackage(
  manifestUrl: string,
  options: LoadOptions = {},
): Promise<LoadedScene> {
  const t0 = nowMs();
  const manifestResp = await fetch(manifestUrl, { signal: options.signal });
  if (!manifestResp.ok) {
    throw new Error(
      `Manifest fetch failed: HTTP ${manifestResp.status} ${manifestResp.statusText}`,
    );
  }
  const manifestJson = await manifestResp.json();
  const manifest = parseManifest(manifestJson);
  const t1 = nowMs();

  const resolve = options.resolveChunkUrl ?? defaultResolve;
  const concurrency = options.concurrency ?? DEFAULT_CHUNK_CONCURRENCY;

  const chunks = await mapWithConcurrency(
    manifest.chunks,
    concurrency,
    (c) => fetchChunk(resolve(manifestUrl, c.uri), c.id, options.signal),
    options.onChunkProgress,
  );
  const t2 = nowMs();

  return {
    manifest,
    chunks,
    timing: { manifestMs: t1 - t0, chunksMs: t2 - t1 },
  };
}

async function fetchChunk(
  url: string,
  id: string,
  signal?: AbortSignal,
): Promise<LoadedChunk> {
  let resp: Response;
  try {
    resp = await fetch(url, { signal });
  } catch (err) {
    // A network-layer failure (`Failed to fetch`, connection reset, CORS)
    // carries no chunk context on its own — attach the id + URL so the
    // viewer can show which chunk died instead of a bare message.
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Chunk fetch failed for ${id} (${url}): ${reason}`);
  }
  if (!resp.ok) {
    throw new Error(
      `Chunk fetch failed for ${id} (${url}): HTTP ${resp.status} ${resp.statusText}`,
    );
  }
  const binary = await resp.arrayBuffer();
  return { id, binary };
}

/**
 * Map `items` through an async `task` with at most `concurrency` calls in
 * flight at once. Results keep input order. `onProgress` fires once per
 * completed item with cumulative counts. The first task to reject aborts
 * the pool (no new tasks are started) and the rejection propagates.
 *
 * Exported for deterministic unit testing without a network.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  task: (item: T, index: number) => Promise<R>,
  onProgress?: (completed: number, total: number) => void,
): Promise<R[]> {
  const total = items.length;
  const results = new Array<R>(total);
  if (total === 0) return results;

  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, total));
  let nextIndex = 0;
  let completed = 0;
  let failed = false;

  async function worker(): Promise<void> {
    while (!failed) {
      const i = nextIndex++;
      if (i >= total) return;
      try {
        // `i < total` guarantees a value; the assertion satisfies
        // noUncheckedIndexedAccess without a runtime branch.
        results[i] = await task(items[i]!, i);
      } catch (err) {
        failed = true;
        throw err;
      }
      completed += 1;
      onProgress?.(completed, total);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

function defaultResolve(manifestUrl: string, chunkUri: string): string {
  return new URL(chunkUri, manifestUrl).toString();
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
