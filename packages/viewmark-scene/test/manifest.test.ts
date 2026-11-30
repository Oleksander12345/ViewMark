import { describe, expect, it } from 'vitest';

import {
  computeBoundsFromPositions,
  parseManifest,
  SCENE_PACKAGE_VERSION,
  tryParseManifest,
  unionBounds,
  type SceneManifest,
} from '../src';

function validManifest(): SceneManifest {
  return {
    version: SCENE_PACKAGE_VERSION,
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
      objectCount: 1,
      meshCount: 1,
      materialCount: 1,
      textureCount: 0,
      vertexCount: 3,
      triangleCount: 1,
    },
    warnings: [],
    materials: [{ id: 'mat_default', baseColorFactor: [0.8, 0.8, 0.8, 1] }],
    chunks: [
      {
        id: 'chunk_00000',
        uri: 'chunks/chunk_00000.bin',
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
      },
    ],
    objects: [
      {
        id: 'obj_0',
        chunkId: 'chunk_00000',
        bounds: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 1, y: 1, z: 0 },
          center: { x: 0.5, y: 0.5, z: 0 },
          size: { x: 1, y: 1, z: 0 },
          diagonal: Math.sqrt(2),
        },
      },
    ],
  };
}

describe('parseManifest', () => {
  it('accepts a well-formed v1 manifest', () => {
    expect(parseManifest(validManifest()).version).toBe(SCENE_PACKAGE_VERSION);
  });

  it('rejects an unknown version', () => {
    const bad = { ...validManifest(), version: 99 };
    expect(() => parseManifest(bad)).toThrow();
  });

  it('rejects a chunk with negative vertex count', () => {
    const bad = validManifest();
    bad.chunks[0]!.vertexCount = -1;
    expect(() => parseManifest(bad)).toThrow();
  });

  it('preserves texture metadata and double-sidedness on a material', () => {
    const m = validManifest();
    m.materials.push({
      id: 'mat_textured',
      name: 'Oak wood',
      doubleSided: true,
      baseColorFactor: [1, 1, 1, 1],
      baseColorTextureUri: 'textures/tex_0.png',
      baseColorTextureMimeType: 'image/png',
      baseColorTextureColorSpace: 'srgb',
    });
    const parsed = parseManifest(m);
    expect(parsed.materials.find((x) => x.id === 'mat_textured')).toMatchObject({
      baseColorTextureMimeType: 'image/png',
      doubleSided: true,
    });
  });

  it('rejects unknown MIME types — keeps the renderer surface tight', () => {
    const m = validManifest();
    m.materials.push({
      id: 'mat_bad',

      baseColorTextureMimeType: 'image/tga' as any,
    });
    expect(() => parseManifest(m)).toThrow();
  });
});

describe('tryParseManifest', () => {
  it('returns the manifest when valid', () => {
    expect(tryParseManifest(validManifest())).not.toBeNull();
  });
  it('returns null on garbage', () => {
    expect(tryParseManifest({ nope: true })).toBeNull();
    expect(tryParseManifest(null)).toBeNull();
  });
});

describe('bounds helpers', () => {
  it('computeBoundsFromPositions of a unit triangle', () => {
    const b = computeBoundsFromPositions(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
    expect(b.min).toEqual({ x: 0, y: 0, z: 0 });
    expect(b.max).toEqual({ x: 1, y: 1, z: 0 });
    expect(b.size).toEqual({ x: 1, y: 1, z: 0 });
    expect(b.diagonal).toBeCloseTo(Math.sqrt(2));
  });

  it('unionBounds returns origin-centered zero box for empty input', () => {
    const b = unionBounds([]);
    expect(b.size).toEqual({ x: 0, y: 0, z: 0 });
    expect(b.diagonal).toBe(0);
  });

  it('unionBounds correctly merges two disjoint boxes', () => {
    const a = computeBoundsFromPositions(new Float32Array([0, 0, 0, 1, 0, 0]));
    const c = computeBoundsFromPositions(new Float32Array([5, 5, 5, 6, 6, 6]));
    const merged = unionBounds([a, c]);
    expect(merged.min).toEqual({ x: 0, y: 0, z: 0 });
    expect(merged.max).toEqual({ x: 6, y: 6, z: 6 });
  });
});
