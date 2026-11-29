import {
  decodeObjectsTable,
  parseManifest,
  parseObjectsTable,
  type SceneManifest,
  type SceneObjectsTable,
} from '@viewmark/scene';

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

/**
 * Breakdown of where scene-load wall-clock goes. `manifestMs`/`chunksMs` are
 * the original coarse buckets (kept for back-compat); the rest split the
 * manifest phase into network vs `JSON.parse` vs schema-validate and measure
 * how much of the payload is the heavy `objects` array — the data we need to
 * decide whether splitting `objects` out of `manifest.json` is worth it.
 *
 * The `*Bytes` / `objectsParseMs` fields are only populated when
 * `LoadOptions.instrument` is true (they cost an extra stringify + parse), so
 * production loads stay lean.
 */
export type SceneLoadTiming = {
  /** Manifest fetch + JSON.parse + schema-validate (excludes instrument cost). */
  manifestMs: number;
  /** All chunk binaries fetched (bounded pool). */
  chunksMs: number;
  // --- always populated ---
  manifestFetchMs: number;
  manifestParseMs: number;
  manifestValidateMs: number;
  /** Raw manifest size in UTF-8 bytes. */
  manifestBytes: number;
  objectCount: number;
  chunkCount: number;
  // --- only when instrument === true ---
  /** Bytes of the `objects` array alone (the split candidate). */
  objectsBytes?: number;
  /** manifestBytes − objectsBytes (what `manifest.json` shrinks to after split). */
  renderCriticalBytes?: number;
  /** Isolated JSON.parse cost of the `objects` array (≈ removable from first frame). */
  objectsParseMs?: number;
};

export type LoadedScene = {
  manifest: SceneManifest;
  chunks: LoadedChunk[];
  /** Used internally to time the load; surfaced via `viewer.getStats()`. */
  timing: SceneLoadTiming;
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
  /**
   * Compute the extra size/parse metrics in {@link SceneLoadTiming}
   * (`objectsBytes`, `renderCriticalBytes`, `objectsParseMs`). These cost an
   * additional stringify + parse of the `objects` array, so they're opt-in —
   * enabled only for dev profiling (`?dev=1`), never in production loads.
   */
  instrument?: boolean;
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
  // Read the manifest as text first so we can time JSON.parse separately from
  // the network fetch and measure the raw payload size.
  const manifestText = await manifestResp.text();
  const tFetch = nowMs();
  const manifestJson = JSON.parse(manifestText) as unknown;
  const tParse = nowMs();
  const manifest = parseManifest(manifestJson);
  const tValidate = nowMs();

  const manifestBytes = byteLength(manifestText);
  // Authoritative count: `manifest.objects` is empty on split packages (the
  // table lives in the sidecar), so read the stat the optimizer recorded.
  const objectCount = manifest.stats.objectCount;
  const chunkCount = manifest.chunks.length;

  let objectsBytes: number | undefined;
  let renderCriticalBytes: number | undefined;
  let objectsParseMs: number | undefined;
  if (options.instrument) {
    const rawObjects = (manifestJson as { objects?: unknown }).objects ?? [];
    const objectsStr = JSON.stringify(rawObjects);
    objectsBytes = byteLength(objectsStr);
    renderCriticalBytes = Math.max(0, manifestBytes - objectsBytes);
    const tp0 = nowMs();
    JSON.parse(objectsStr);
    objectsParseMs = nowMs() - tp0;
  }

  const resolve = options.resolveChunkUrl ?? defaultResolve;
  const concurrency = options.concurrency ?? DEFAULT_CHUNK_CONCURRENCY;

  // Time chunk fetching from here so the (dev-only) instrument work above
  // never inflates chunksMs.
  const tChunkStart = nowMs();
  const chunks = await mapWithConcurrency(
    manifest.chunks,
    concurrency,
    (c) => fetchChunk(resolve(manifestUrl, c.uri), c.id, options.signal),
    options.onChunkProgress,
  );
  const tChunkEnd = nowMs();

  return {
    manifest,
    chunks,
    timing: {
      manifestMs: tValidate - t0,
      chunksMs: tChunkEnd - tChunkStart,
      manifestFetchMs: tFetch - t0,
      manifestParseMs: tParse - tFetch,
      manifestValidateMs: tValidate - tParse,
      manifestBytes,
      objectCount,
      chunkCount,
      objectsBytes,
      renderCriticalBytes,
      objectsParseMs,
    },
  };
}

/**
 * Fetch + parse the manifest ONLY (no chunks). The streaming loader starts
 * here, then pulls chunks on demand via {@link fetchSceneChunk} driven by the
 * spatial scheduler — so a 2-5 GB package paints camera-first instead of
 * waiting on every chunk. {@link loadScenePackage} stays the eager path.
 */
export async function loadSceneManifest(
  manifestUrl: string,
  signal?: AbortSignal,
): Promise<SceneManifest> {
  const resp = await fetch(manifestUrl, { signal });
  if (!resp.ok) {
    throw new Error(`Manifest fetch failed: HTTP ${resp.status} ${resp.statusText}`);
  }
  return parseManifest(JSON.parse(await resp.text()) as unknown);
}

/**
 * Fetch a single chunk by its manifest {@link ChunkRef} (resolving its relative
 * `uri` against the manifest URL). The on-demand counterpart to the eager
 * bounded-pool fetch in {@link loadScenePackage} — the streaming loader calls
 * this for each chunk the scheduler chooses to load.
 */
export async function fetchSceneChunk(
  manifestUrl: string,
  chunk: { id: string; uri: string },
  options: {
    signal?: AbortSignal;
    resolveChunkUrl?: (manifestUrl: string, chunkUri: string) => string;
  } = {},
): Promise<LoadedChunk> {
  const resolve = options.resolveChunkUrl ?? defaultResolve;
  return fetchChunk(resolve(manifestUrl, chunk.uri), chunk.id, options.signal);
}

/** UTF-8 byte length of a string (falls back to code-unit length if no TextEncoder). */
function byteLength(s: string): number {
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : s.length;
}

export type LoadedObjectsTable = {
  objects: SceneObjectsTable;
  fetchMs: number;
  parseMs: number;
  bytes: number;
  /** True when the data came from the IndexedDB cache (no network round-trip). */
  fromCache: boolean;
};

/**
 * Fetch + decode the objects sidecar (`objects.bin` or legacy `objects.json`).
 * Called separately from {@link loadScenePackage} so object loading never
 * blocks the first frame (objects are needed only for picking / anchoring).
 *
 * Caching: a successful fetch is stored in IndexedDB under the URL key.
 * On subsequent loads (same model version, same browser) the network is
 * skipped entirely — the cache hit decodes in ~2 ms with no round-trip.
 *
 * Worker: when `workerFactory` is provided, the binary decode (37 ms) runs
 * off the main thread, keeping UI interactions jank-free even on first pick.
 */
export async function loadObjectsTable(
  objectsUrl: string,
  signal?: AbortSignal,
  workerFactory?: () => Worker,
): Promise<LoadedObjectsTable> {
  const isBinary = objectsUrl.endsWith('.bin');
  const t0 = nowMs();

  // --- IndexedDB cache check ---
  const cached = await idbGet(objectsUrl);
  if (cached) {
    const tCache = nowMs();
    // Capture the size before decode: the worker path transfers (detaches)
    // `cached`, after which `cached.byteLength` reads 0.
    const cachedBytes = cached.byteLength;
    // Cached bytes are stored as fetched (gzip-compressed for new packages);
    // inflate before decode. gunzip yields a fresh buffer, so the worker's
    // transfer can't detach the cached entry.
    const buf = isBinary ? await maybeGunzip(cached) : cached;
    const objects = isBinary
      ? workerFactory
        ? await decodeInWorker(buf, true, workerFactory)
        : decodeObjectsTable(buf)
      : parseObjectsTable(JSON.parse(new TextDecoder().decode(buf)));
    const tParse = nowMs();
    return {
      objects,
      fetchMs: 0,
      parseMs: tParse - tCache,
      bytes: cachedBytes,
      fromCache: true,
    };
  }

  // --- Network fetch ---
  const resp = await fetch(objectsUrl, { signal });
  if (!resp.ok) {
    throw new Error(
      `Objects sidecar fetch failed: HTTP ${resp.status} ${resp.statusText} (${objectsUrl})`,
    );
  }
  const tFetch = nowMs();

  let objects: SceneObjectsTable;
  let rawBytes: number;

  if (isBinary) {
    const raw = await resp.arrayBuffer();
    rawBytes = raw.byteLength;
    // Cache the bytes exactly as fetched (gzip-compressed for new packages) —
    // small footprint, and a fresh buffer for the cache so the worker transfer
    // below can't detach it. gunzip the working copy before decode.
    void idbSet(objectsUrl, raw.slice(0));
    const buf = await maybeGunzip(raw);
    const tDecode = nowMs();
    objects = workerFactory
      ? await decodeInWorker(buf, true, workerFactory)
      : decodeObjectsTable(buf);
    const tParse = nowMs();
    return {
      objects,
      fetchMs: tDecode - t0,
      parseMs: tParse - tDecode,
      bytes: rawBytes,
      fromCache: false,
    };
  } else {
    // Legacy JSON path (objects.json — backward compat).
    const text = await resp.text();
    rawBytes = byteLength(text);
    const tGotText = nowMs();
    objects = parseObjectsTable(JSON.parse(text));
    const tParse = nowMs();
    const encoded = new TextEncoder().encode(text);
    void idbSet(objectsUrl, encoded.buffer);
    return {
      objects,
      fetchMs: tGotText - t0,
      parseMs: tParse - tGotText,
      bytes: rawBytes,
      fromCache: false,
    };
  }
}

// ---------------------------------------------------------------------------
// Worker-based decode (moves the 37 ms binary parse off the main thread)
// ---------------------------------------------------------------------------

let _workerCallId = 0;

function decodeInWorker(
  buffer: ArrayBuffer,
  isBinary: boolean,
  factory: () => Worker,
): Promise<SceneObjectsTable> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = factory();
    } catch {
      // Worker instantiation failed (SSR, unsupported env) → fall back inline.
      resolve(
        isBinary
          ? decodeObjectsTable(buffer)
          : parseObjectsTable(JSON.parse(new TextDecoder().decode(buffer))),
      );
      return;
    }
    const id = ++_workerCallId;
    const handler = (
      e: MessageEvent<{ id: number; objects: SceneObjectsTable; error?: string }>,
    ) => {
      if (e.data.id !== id) return;
      worker.removeEventListener('message', handler);
      worker.terminate();
      if (e.data.error) {
        reject(new Error(e.data.error));
      } else {
        resolve(e.data.objects);
      }
    };
    worker.addEventListener('message', handler);
    // Transfer the buffer to the worker (zero-copy).
    worker.postMessage({ id, buffer, isBinary }, [buffer]);
  });
}

// ---------------------------------------------------------------------------
// Minimal IndexedDB wrapper (browser-only, silently no-ops in non-browser)
// ---------------------------------------------------------------------------

const IDB_DB_NAME = 'viewmark-scene-cache';
const IDB_STORE_NAME = 'objects-tables';
const IDB_VERSION = 1;

let _idb: IDBDatabase | null | false = null; // null = not opened yet, false = failed

async function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return null;
  if (_idb === false) return null;
  if (_idb) return _idb;
  return new Promise((resolve) => {
    const req = indexedDB.open(IDB_DB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(IDB_STORE_NAME);
    };
    req.onsuccess = () => {
      _idb = req.result;
      resolve(_idb);
    };
    req.onerror = () => {
      _idb = false;
      resolve(null);
    };
  });
}

async function idbGet(key: string): Promise<ArrayBuffer | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_STORE_NAME, 'readonly');
    const req = tx.objectStore(IDB_STORE_NAME).get(key);
    req.onsuccess = () => resolve((req.result as ArrayBuffer) ?? null);
    req.onerror = () => resolve(null);
  });
}

async function idbSet(key: string, value: ArrayBuffer): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
    const req = tx.objectStore(IDB_STORE_NAME).put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve(); // non-fatal
  });
}

async function fetchChunk(url: string, id: string, signal?: AbortSignal): Promise<LoadedChunk> {
  let resp: Response;
  try {
    resp = await fetch(url, { signal });
  } catch (err) {
    // A network-layer failure (`Failed to fetch`, connection reset, CORS)
    // carries no chunk context on its own — attach the id + URL so the
    // viewer can show which chunk died instead of a bare message.
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Chunk fetch failed for ${id} (${url}): ${reason}`, { cause: err });
  }
  if (!resp.ok) {
    throw new Error(
      `Chunk fetch failed for ${id} (${url}): HTTP ${resp.status} ${resp.statusText}`,
    );
  }
  const raw = await resp.arrayBuffer();
  return { id, binary: await maybeGunzip(raw) };
}

/**
 * Inflate a chunk payload if it is gzip-compressed (magic `0x1f 0x8b`),
 * otherwise return it untouched. The optimizer gzips chunks for transport;
 * legacy uncompressed chunks start with the `VMCHUNK1` magic and pass through.
 * Exported for deterministic round-trip testing.
 */
export async function maybeGunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  if (buf.byteLength < 2) return buf;
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(
      'Chunk is gzip-compressed but DecompressionStream is unavailable in this environment',
    );
  }
  const stream = new Response(buf).body!.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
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
