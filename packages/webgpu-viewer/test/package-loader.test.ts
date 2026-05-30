import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_CHUNK_CONCURRENCY,
  loadScenePackage,
  mapWithConcurrency,
} from '../src/package-loader';

// ───────────────────────────────────────────────────────────────────────────
// mapWithConcurrency — the deterministic core of the bounded loader.
// ───────────────────────────────────────────────────────────────────────────

/** A task whose resolution we control, so we can observe in-flight counts. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('mapWithConcurrency', () => {
  it('returns [] for empty input without invoking the task', async () => {
    const task = vi.fn();
    expect(await mapWithConcurrency([], 4, task)).toEqual([]);
    expect(task).not.toHaveBeenCalled();
  });

  it('preserves input order regardless of completion order', async () => {
    const out = await mapWithConcurrency(
      [10, 20, 30, 40],
      2,
      async (n, i) => {
        // Later items resolve sooner — order must still follow input.
        await new Promise((r) => setTimeout(r, (4 - i) * 5));
        return n * 2;
      },
    );
    expect(out).toEqual([20, 40, 60, 80]);
  });

  it('never exceeds the concurrency limit', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const items = Array.from({ length: 20 }, (_, i) => i);

    await mapWithConcurrency(items, 4, async (n) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return n;
    });

    expect(maxInFlight).toBe(4);
  });

  it('clamps the limit to the item count for tiny inputs', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    await mapWithConcurrency([1, 2], 16, async (n) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return n;
    });
    expect(maxInFlight).toBe(2);
  });

  it('reports cumulative progress, one tick per completed item', async () => {
    const ticks: Array<[number, number]> = [];
    await mapWithConcurrency(
      [1, 2, 3],
      2,
      async (n) => n,
      (loaded, total) => ticks.push([loaded, total]),
    );
    expect(ticks).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('propagates the first rejection and stops starting new tasks', async () => {
    const started: number[] = [];
    const gate = deferred<void>();

    const run = mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (n) => {
      started.push(n);
      if (n === 0) throw new Error('boom on 0');
      await gate.promise; // item 1 parks so the pool can't drain
      return n;
    });

    await expect(run).rejects.toThrow('boom on 0');
    gate.resolve();

    // With limit 2, items 0 and 1 start; 0 throws → no items beyond the
    // initial window are ever started.
    expect(started).toEqual([0, 1]);
    expect(started).not.toContain(2);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// loadScenePackage — integration over a mocked fetch.
// ───────────────────────────────────────────────────────────────────────────

const MANIFEST = {
  version: 1,
  generator: 'test',
  generatedAt: '2026-05-28T00:00:00.000Z',
  units: 'unknown',
  bounds: {
    min: { x: 0, y: 0, z: 0 },
    max: { x: 1, y: 1, z: 1 },
    center: { x: 0.5, y: 0.5, z: 0.5 },
    size: { x: 1, y: 1, z: 1 },
    diagonal: Math.sqrt(3),
  },
  stats: {
    objectCount: 3,
    meshCount: 3,
    materialCount: 1,
    textureCount: 0,
    vertexCount: 9,
    triangleCount: 3,
  },
  warnings: [],
  materials: [{ id: 'mat_default', baseColorFactor: [0.8, 0.8, 0.8, 1] }],
  chunks: [0, 1, 2].map((i) => ({
    id: `chunk_0000${i}`,
    uri: `chunks/chunk_0000${i}.bin`,
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 1, z: 0 },
      center: { x: 0.5, y: 0.5, z: 0 },
      size: { x: 1, y: 1, z: 0 },
      diagonal: Math.sqrt(2),
    },
    vertexCount: 3,
    triangleCount: 1,
    materialId: 'mat_default',
  })),
  objects: [0, 1, 2].map((i) => ({
    id: `obj_${i}`,
    chunkId: `chunk_0000${i}`,
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 1, z: 0 },
      center: { x: 0.5, y: 0.5, z: 0 },
      size: { x: 1, y: 1, z: 0 },
      diagonal: Math.sqrt(2),
    },
  })),
};

const BASE = 'https://cdn.example/scene/manifest.json';

afterEach(() => {
  vi.restoreAllMocks();
});

function okJson(body: unknown): Response {
  return { ok: true, status: 200, statusText: 'OK', json: async () => body } as Response;
}
function okBinary(): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    arrayBuffer: async () => new ArrayBuffer(8),
  } as Response;
}

describe('loadScenePackage', () => {
  it('fetches the manifest then every chunk and reports progress', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === BASE) return okJson(MANIFEST);
      return okBinary();
    });
    vi.stubGlobal('fetch', fetchMock);

    const progress: Array<[number, number]> = [];
    const loaded = await loadScenePackage(BASE, {
      onChunkProgress: (l, t) => progress.push([l, t]),
    });

    expect(loaded.chunks.map((c) => c.id)).toEqual([
      'chunk_00000',
      'chunk_00001',
      'chunk_00002',
    ]);
    // manifest + 3 chunks
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(progress.at(-1)).toEqual([3, 3]);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://cdn.example/scene/chunks/chunk_00000.bin',
      expect.anything(),
    );
  });

  it('honours the concurrency cap across chunk requests', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === BASE) return okJson(MANIFEST);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return okBinary();
    });
    vi.stubGlobal('fetch', fetchMock);

    await loadScenePackage(BASE, { concurrency: 1 });
    expect(maxInFlight).toBe(1);
  });

  it('surfaces the failing chunk id and URL on an HTTP error', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === BASE) return okJson(MANIFEST);
      if (url.endsWith('chunk_00001.bin')) {
        return { ok: false, status: 503, statusText: 'Service Unavailable' } as Response;
      }
      return okBinary();
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadScenePackage(BASE, { concurrency: 1 })).rejects.toThrow(
      /chunk_00001.*chunk_00001\.bin.*HTTP 503/,
    );
  });

  it('wraps a network-layer failure with chunk context', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === BASE) return okJson(MANIFEST);
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadScenePackage(BASE, { concurrency: 2 })).rejects.toThrow(
      /Chunk fetch failed for chunk_0000\d.*Failed to fetch/,
    );
  });

  it('exposes a sane default concurrency', () => {
    expect(DEFAULT_CHUNK_CONCURRENCY).toBeGreaterThanOrEqual(8);
    expect(DEFAULT_CHUNK_CONCURRENCY).toBeLessThanOrEqual(16);
  });
});
