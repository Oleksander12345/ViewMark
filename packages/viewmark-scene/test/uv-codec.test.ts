import { describe, expect, it } from 'vitest';

import { decodeChunk, encodeChunk } from '../src';

/**
 * Focused UV coverage on top of the broader chunk-codec.test.ts. The
 * texture-support v1 task makes UV correctness load-bearing, so each
 * case lives as its own test.
 */

describe('chunk codec — UV cases', () => {
  it('round-trips UVs with the expected interleaved order', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uvs = new Float32Array([0, 0, 1, 0, 0.5, 1]);
    const bin = encodeChunk({ positions, uvs });
    const out = decodeChunk(bin);
    expect(out.uvs).not.toBeNull();
    expect(out.uvs!.length).toBe(6);
    expect(Array.from(out.uvs!)).toEqual([0, 0, 1, 0, 0.5, 1]);
  });

  it('keeps the chunk valid when UVs are absent', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const bin = encodeChunk({ positions });
    const out = decodeChunk(bin);
    expect(out.uvs).toBeNull();
    expect(out.vertexCount).toBe(3);
  });

  it('rejects mismatched UV array length (must be vertexCount × 2)', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uvs = new Float32Array([0, 0, 1, 0]); // 2 verts, mismatched
    expect(() => encodeChunk({ positions, uvs })).toThrow(/uvs/i);
  });

  it('handles UVs + normals + indices together', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    const indices = new Uint32Array([0, 1, 2]);
    const bin = encodeChunk({ positions, normals, uvs, indices });
    const out = decodeChunk(bin);
    expect(out.uvs).not.toBeNull();
    expect(out.normals).not.toBeNull();
    expect(out.indices).toBeInstanceOf(Uint32Array);
  });
});
