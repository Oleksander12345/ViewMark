import {
  CURRENT_MANIFEST_VERSION,
  OBJECTS_SIDECAR_FILENAME,
  type Bounds,
  type ChunkRef,
  type Material,
  type SceneManifest,
  type SceneObject,
} from '@viewmark/scene';
import { describe, expect, it } from 'vitest';

import { ExternalPackageMerger } from '../src/external-merge';
import { mergeScenePackages } from '../src/merge-packages';
import type { ExtractedTexture, OptimizeResult } from '../src/optimize';
import { uploadScenePackage, type ScenePackageStorage } from '../src/persist';

const BOUNDS: Bounds = {
  min: { x: 0, y: 0, z: 0 },
  max: { x: 1, y: 1, z: 1 },
  center: { x: 0.5, y: 0.5, z: 0.5 },
  size: { x: 1, y: 1, z: 1 },
  diagonal: 1.732,
};

// Shared texture + material CONTENT across parts so dedup collapses them — this
// exercises the cross-part dedup tables, the part of merge most at risk of RAM
// accumulation.
const TEX_BYTES = [9, 9, 9, 9];

function makePart(seed: number): OptimizeResult {
  const tex = {
    id: 't0',
    ext: 'png',
    bytes: new Uint8Array(TEX_BYTES),
    mimeType: 'image/png',
  } as unknown as ExtractedTexture;
  const material: Material = {
    id: 'mat0',
    name: 'shared',
    baseColorFactor: [1, 1, 1, 1],
    baseColorTextureUri: 'textures/t0.png',
  };
  const chunkRef: ChunkRef = {
    id: `c${seed}`,
    uri: `chunks/c${seed}.bin`,
    bounds: BOUNDS,
    vertexCount: 3,
    triangleCount: 1,
    materialId: 'mat0',
  };
  const object: SceneObject = { id: `o${seed}`, chunkId: `c${seed}`, bounds: BOUNDS };
  const manifest: SceneManifest = {
    version: CURRENT_MANIFEST_VERSION,
    generator: '@viewmark/scene-optimizer@0.1.0',
    generatedAt: '2020-01-01T00:00:00.000Z',
    units: 'unknown',
    bounds: BOUNDS,
    stats: {
      objectCount: 1,
      meshCount: 1,
      materialCount: 1,
      textureCount: 1,
      vertexCount: 3,
      triangleCount: 1,
    },
    warnings: [],
    materials: [material],
    chunks: [chunkRef],
    objectsUri: OBJECTS_SIDECAR_FILENAME,
    objects: [],
  };
  return {
    manifest,
    chunks: new Map([[`c${seed}`, new Uint8Array([seed, seed, seed, seed])]]),
    textures: new Map([['t0', tex]]),
    objects: [object],
    warnings: [],
  };
}

function fakeStorage(): ScenePackageStorage & { puts: Array<{ key: string; size: number }> } {
  const puts: Array<{ key: string; size: number }> = [];
  return {
    puts,
    async put(input) {
      puts.push({ key: input.key, size: input.body.byteLength });
      return undefined;
    },
  };
}

const FIXED_DATE = new Date('2020-06-01T00:00:00.000Z');

describe('ExternalPackageMerger', () => {
  it('produces a package byte-equivalent to in-RAM mergeScenePackages + uploadScenePackage', async () => {
    // In-RAM reference path.
    const refStorage = fakeStorage();
    const merged = mergeScenePackages([makePart(1), makePart(2)], { generatedAt: FIXED_DATE });
    const refUpload = await uploadScenePackage(refStorage, { basePath: 'p/scene', result: merged });

    // External Merge path (fresh part instances — both paths mutate their input).
    const extStorage = fakeStorage();
    const merger = new ExternalPackageMerger(extStorage, 'p/scene');
    await merger.addPart(makePart(1));
    await merger.addPart(makePart(2));
    const { manifest, upload } = await merger.finalize({ generatedAt: FIXED_DATE });

    // Same manifest (ids, uris, stats, bounds, dedup) — the package SEMANTICS.
    expect(JSON.stringify(manifest)).toEqual(JSON.stringify(merged.manifest));
    // Same set of storage keys written.
    const refKeys = refStorage.puts.map((p) => p.key).sort();
    const extKeys = extStorage.puts.map((p) => p.key).sort();
    expect(extKeys).toEqual(refKeys);
    // Same manifest key + objects sidecar.
    expect(upload.manifestKey).toBe(refUpload.manifestKey);
    expect(upload.objectsKey).toBe(refUpload.objectsKey);
    // Two chunks renumbered globally, texture+material deduped to one each.
    expect(manifest.chunks.map((c) => c.id)).toEqual(['chunk_00000', 'chunk_00001']);
    expect(manifest.stats.textureCount).toBe(1);
    expect(manifest.stats.materialCount).toBe(1);
    expect(manifest.stats.objectCount).toBe(2);
  });

  it('writes chunks/textures incrementally and releases each part before the next (bounded memory)', async () => {
    const storage = fakeStorage();
    const merger = new ExternalPackageMerger(storage, 'p/scene');

    const part1 = makePart(1);
    await merger.addPart(part1);
    // Chunk + texture were written DURING addPart (not buffered until finalize)...
    expect(storage.puts.some((p) => p.key.includes('/chunks/'))).toBe(true);
    expect(storage.puts.some((p) => p.key.includes('/textures/'))).toBe(true);
    // ...and the part's byte buffers were released.
    expect(part1.chunks.size).toBe(0);
    expect(part1.textures.size).toBe(0);

    const part2 = makePart(2);
    await merger.addPart(part2);
    expect(part2.chunks.size).toBe(0);

    // Manifest + objects sidecar are written only at finalize, AFTER the chunks.
    const beforeFinalize = storage.puts.length;
    await merger.finalize({ generatedAt: FIXED_DATE });
    const added = storage.puts.slice(beforeFinalize).map((p) => p.key);
    expect(added).toContain('p/scene/manifest.json');
    expect(added).toContain(`p/scene/${OBJECTS_SIDECAR_FILENAME}`);
    // manifest.json is the LAST write (viewer never sees a partial package).
    expect(storage.puts[storage.puts.length - 1]!.key).toBe('p/scene/manifest.json');
  });

  it('every chunk/texture the manifest references was actually written (self-consistent → passes verifyViewerPackage)', async () => {
    const storage = fakeStorage();
    const merger = new ExternalPackageMerger(storage, 'p/scene');
    await merger.addPart(makePart(1));
    await merger.addPart(makePart(2));
    const { manifest } = await merger.finalize({ generatedAt: FIXED_DATE });

    const written = new Set(storage.puts.map((p) => p.key));
    for (const chunk of manifest.chunks) {
      expect(written.has(`p/scene/${chunk.uri}`)).toBe(true);
    }
    for (const material of manifest.materials) {
      if (material.baseColorTextureUri) {
        expect(written.has(`p/scene/${material.baseColorTextureUri}`)).toBe(true);
      }
    }
  });
});
