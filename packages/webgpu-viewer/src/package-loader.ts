import { parseManifest, type SceneManifest } from '@viewmark/scene';

/**
 * Fetch a scene manifest + every chunk's binary payload over HTTP. The
 * loader is deliberately dumb (no caching, no streaming) so it can be
 * swapped for a worker-thread / streaming version in v2 without
 * touching the viewer call site.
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
};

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
  const chunks: LoadedChunk[] = await Promise.all(
    manifest.chunks.map(async (c) => {
      const url = resolve(manifestUrl, c.uri);
      const resp = await fetch(url, { signal: options.signal });
      if (!resp.ok) {
        throw new Error(
          `Chunk fetch failed for ${c.id}: HTTP ${resp.status} ${resp.statusText}`,
        );
      }
      const binary = await resp.arrayBuffer();
      return { id: c.id, binary };
    }),
  );
  const t2 = nowMs();

  return {
    manifest,
    chunks,
    timing: { manifestMs: t1 - t0, chunksMs: t2 - t1 },
  };
}

function defaultResolve(manifestUrl: string, chunkUri: string): string {
  return new URL(chunkUri, manifestUrl).toString();
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
