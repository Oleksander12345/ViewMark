import { gzipSync } from 'node:zlib';

import {
  decodeChunk,
  decodeObjectsTable,
  encodeChunk,
  encodeObjectsTable,
  type SceneObject,
} from '@viewmark/scene';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_CHUNK_CONCURRENCY,
  loadObjectsTable,
  loadScenePackage,
  mapWithConcurrency,
  maybeGunzip,
} from '../src/package-loader';

describe('maybeGunzip — chunk transport compression', () => {
  const toArrayBuffer = (b: Buffer): ArrayBuffer => {
    const ab = new ArrayBuffer(b.byteLength);
    new Uint8Array(ab).set(b);
    return ab;
  };

  it('inflates a gzipped chunk back to a decodable buffer', async () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const indices = new Uint16Array([0, 1, 2]);
    const chunk = encodeChunk({ positions, indices, quantize: true });
    const gz = gzipSync(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength), {
      level: 9,
    });

    // Gzip magic present, and it round-trips through the loader's inflate path.
    expect(gz[0]).toBe(0x1f);
    expect(gz[1]).toBe(0x8b);
    const inflated = await maybeGunzip(toArrayBuffer(gz));
    const decoded = decodeChunk(inflated);
    expect(decoded.vertexCount).toBe(3);
    expect(Array.from(decoded.indices!)).toEqual([0, 1, 2]);
  });

  it('passes an uncompressed (VMCHUNK1) chunk through untouched', async () => {
    const chunk = encodeChunk({ positions: new Float32Array([0, 0, 0, 1, 1, 1, 2, 2, 2]) });
    const out = await maybeGunzip(toArrayBuffer(Buffer.from(chunk)));
    // Same bytes, still decodable.
    expect(decodeChunk(out).vertexCount).toBe(3);
  });

  it('round-trips a gzipped objects.bin sidecar', async () => {
    const bounds = {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 1, z: 1 },
      center: { x: 0.5, y: 0.5, z: 0.5 },
      size: { x: 1, y: 1, z: 1 },
      diagonal: Math.sqrt(3),
    };
    const objects: SceneObject[] = [
      { id: 'obj_0', chunkId: 'chunk_00000', name: 'A', bounds },
      { id: 'obj_1', chunkId: 'chunk_00000', meshName: 'm', bounds },
    ];
    const encoded = encodeObjectsTable(objects);
    const gz = gzipSync(Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength), {
      level: 9,
    });
    const out = decodeObjectsTable(await maybeGunzip(toArrayBuffer(gz)));
    expect(out).toHaveLength(2);
    expect(out[0]!.id).toBe('obj_0');
    expect(out[1]!.meshName).toBe('m');
  });
});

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
    const out = await mapWithConcurrency([10, 20, 30, 40], 2, async (n, i) => {
      // Later items resolve sooner — order must still follow input.
      await new Promise((r) => setTimeout(r, (4 - i) * 5));
      return n * 2;
    });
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
  const json = JSON.stringify(body);
  // The loader reads the manifest via `.text()` (to time JSON.parse + measure
  // size separately); `.json()` is kept for any other caller.
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: async () => json,
    json: async () => body,
  } as Response;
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

    expect(loaded.chunks.map((c) => c.id)).toEqual(['chunk_00000', 'chunk_00001', 'chunk_00002']);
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

  it('always reports the manifest load breakdown + sizes', async () => {
    const fetchMock = vi.fn(async (url: string) => (url === BASE ? okJson(MANIFEST) : okBinary()));
    vi.stubGlobal('fetch', fetchMock);

    const { timing } = await loadScenePackage(BASE);

    // Breakdown buckets are present and non-negative.
    for (const k of [
      'manifestFetchMs',
      'manifestParseMs',
      'manifestValidateMs',
      'chunksMs',
    ] as const) {
      expect(timing[k]).toBeGreaterThanOrEqual(0);
    }
    expect(timing.objectCount).toBe(3);
    expect(timing.chunkCount).toBe(3);
    expect(timing.manifestBytes).toBe(new TextEncoder().encode(JSON.stringify(MANIFEST)).length);
    // Without instrument the heavy size metrics stay undefined.
    expect(timing.objectsBytes).toBeUndefined();
    expect(timing.renderCriticalBytes).toBeUndefined();
    expect(timing.objectsParseMs).toBeUndefined();
  });

  it('computes objects-vs-render-critical sizes when instrument is on', async () => {
    const fetchMock = vi.fn(async (url: string) => (url === BASE ? okJson(MANIFEST) : okBinary()));
    vi.stubGlobal('fetch', fetchMock);

    const { timing } = await loadScenePackage(BASE, { instrument: true });

    expect(timing.objectsBytes).toBe(
      new TextEncoder().encode(JSON.stringify(MANIFEST.objects)).length,
    );
    expect(timing.objectsParseMs).toBeGreaterThanOrEqual(0);
    // objects + render-critical reconstruct the whole manifest size.
    expect(timing.renderCriticalBytes).toBe(timing.manifestBytes - timing.objectsBytes!);
    expect(timing.objectsBytes!).toBeLessThan(timing.manifestBytes);
  });

  it('reports object count from manifest.stats even when objects are split out', async () => {
    // Split layout: objects moved to a sidecar, manifest.objects empty,
    // objectsUri set. The count must come from stats, not the empty array.
    const splitManifest = { ...MANIFEST, objects: [], objectsUri: 'objects.json' };
    const fetchMock = vi.fn(async (url: string) =>
      url === BASE ? okJson(splitManifest) : okBinary(),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { timing, manifest } = await loadScenePackage(BASE);
    expect(manifest.objects).toHaveLength(0);
    expect(manifest.objectsUri).toBe('objects.json');
    expect(timing.objectCount).toBe(3); // from stats.objectCount
  });
});

describe('loadObjectsTable', () => {
  it('fetches and parses the legacy JSON sidecar', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okJson(MANIFEST.objects)),
    );

    const res = await loadObjectsTable('https://cdn.example/scene/objects.json');

    expect(res.objects).toHaveLength(3);
    expect(res.bytes).toBe(new TextEncoder().encode(JSON.stringify(MANIFEST.objects)).length);
    expect(res.fetchMs).toBeGreaterThanOrEqual(0);
    expect(res.parseMs).toBeGreaterThanOrEqual(0);
    expect(res.fromCache).toBe(false);
  });

  it('fetches and decodes the binary sidecar', async () => {
    const { encodeObjectsTable } = await import('@viewmark/scene');
    const encoded = encodeObjectsTable(MANIFEST.objects);
    const fetchMock = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          statusText: 'OK',
          arrayBuffer: async () => encoded.buffer,
        }) as Response,
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await loadObjectsTable('https://cdn.example/scene/objects.bin');
    expect(res.objects).toHaveLength(3);
    expect(res.objects[0]?.id).toBe(MANIFEST.objects[0]?.id);
    expect(res.fromCache).toBe(false);
    expect(res.bytes).toBe(encoded.byteLength);
  });

  it('throws with the URL on an HTTP error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found' }) as Response),
    );
    await expect(loadObjectsTable('https://cdn.example/scene/objects.json')).rejects.toThrow(
      /Objects sidecar fetch failed.*404/,
    );
  });
});
