import { describe, expect, it } from 'vitest';

import {
  CHUNK_FLAGS,
  CHUNK_HEADER_BYTES,
  CHUNK_MAGIC,
  decodeChunk,
  encodeChunk,
} from '../src';

describe('chunk codec — round trip', () => {
  it('positions only', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const bin = encodeChunk({ positions });
    const out = decodeChunk(bin);
    expect(out.vertexCount).toBe(4);
    expect(out.indexCount).toBe(0);
    expect(out.normals).toBeNull();
    expect(out.uvs).toBeNull();
    expect(out.indices).toBeNull();
    expect(Array.from(out.positions)).toEqual(Array.from(positions));
  });

  it('positions + normals + uvs + uint16 indices', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    const indices = new Uint16Array([0, 1, 2]);

    const bin = encodeChunk({ positions, normals, uvs, indices });
    const out = decodeChunk(bin);

    expect(out.vertexCount).toBe(3);
    expect(out.indexCount).toBe(3);
    expect(out.normals).not.toBeNull();
    expect(out.uvs).not.toBeNull();
    expect(out.indices).toBeInstanceOf(Uint16Array);
    expect(Array.from(out.indices!)).toEqual([0, 1, 2]);
  });

  it('uint32 indices when explicitly Uint32Array', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const indices = new Uint32Array([0, 1, 2]);
    const bin = encodeChunk({ positions, indices });
    const out = decodeChunk(bin);
    expect(out.indices).toBeInstanceOf(Uint32Array);
  });

  it('writes the magic + version header', () => {
    const bin = encodeChunk({ positions: new Float32Array([0, 0, 0]) });
    const magic = String.fromCharCode(...bin.subarray(0, 8));
    expect(magic).toBe(CHUNK_MAGIC);
    expect(bin.byteLength).toBeGreaterThanOrEqual(CHUNK_HEADER_BYTES);
  });

  it('refuses a bad magic', () => {
    const bin = encodeChunk({ positions: new Float32Array([0, 0, 0]) });
    bin[0] = 0;
    expect(() => decodeChunk(bin)).toThrow(/magic/i);
  });

  it('refuses a body shorter than the header', () => {
    expect(() => decodeChunk(new Uint8Array(4))).toThrow();
  });

  it('flags reflect optional attributes', () => {
    const bin = encodeChunk({
      positions: new Float32Array([0, 0, 0]),
      normals: new Float32Array([0, 0, 1]),
    });
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const flags = view.getUint16(10, true);
    expect(flags & CHUNK_FLAGS.HAS_NORMALS).toBeTruthy();
    expect(flags & CHUNK_FLAGS.HAS_UVS).toBe(0);
  });

  it('rejects mismatched array lengths', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0]); // 2 verts
    const normals = new Float32Array([0, 0, 1]); // 1 vert
    expect(() => encodeChunk({ positions, normals })).toThrow(/normals/);
  });
});
