import { describe, expect, it } from 'vitest';

import {
  CHUNK_FLAGS,
  CHUNK_HEADER_BYTES,
  CHUNK_MAGIC,
  CHUNK_QUANT_EXT_BYTES,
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

describe('chunk codec — quantised positions', () => {
  it('quantise=true produces a smaller buffer than unquantised', () => {
    const n = 100;
    const positions = new Float32Array(n * 3).fill(0).map((_, i) => i * 0.1);
    const unq = encodeChunk({ positions });
    const qtd = encodeChunk({ positions, quantize: true });
    // Unquantised: CHUNK_HEADER_BYTES + n*12
    // Quantised:   CHUNK_HEADER_BYTES + CHUNK_QUANT_EXT_BYTES + n*6
    expect(qtd.byteLength).toBe(CHUNK_HEADER_BYTES + CHUNK_QUANT_EXT_BYTES + n * 6);
    expect(qtd.byteLength).toBeLessThan(unq.byteLength);
  });

  it('round-trips positions with relative error < 0.01% of the axis range', () => {
    const positions = new Float32Array([0, 0, 0, 10, 5, -3, -2, 8, 1.5, 5, 2.5, -1.5]);
    const bin = encodeChunk({ positions, quantize: true });
    const out = decodeChunk(bin);

    expect(out.vertexCount).toBe(4);

    // Per-axis allowed error = range / 65534 (one Int16 step).
    const axisMin = [Infinity, Infinity, Infinity];
    const axisMax = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 4; i++) {
      for (let a = 0; a < 3; a++) {
        axisMin[a] = Math.min(axisMin[a]!, positions[i * 3 + a]!);
        axisMax[a] = Math.max(axisMax[a]!, positions[i * 3 + a]!);
      }
    }
    for (let i = 0; i < positions.length; i++) {
      const a = i % 3;
      const range = Math.max(axisMax[a]! - axisMin[a]!, 1e-6);
      const allowed = range / 65534;
      expect(Math.abs(out.positions[i]! - positions[i]!)).toBeLessThan(allowed * 2); // 2 ULPs
    }
  });

  it('sets POSITIONS_QUANTIZED flag and preserves uvs and indices', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    const indices = new Uint16Array([0, 1, 2]);

    const bin = encodeChunk({ positions, uvs, indices, quantize: true });
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    expect(view.getUint16(10, true) & CHUNK_FLAGS.POSITIONS_QUANTIZED).toBeTruthy();

    const out = decodeChunk(bin);
    expect(out.uvs).not.toBeNull();
    expect(Array.from(out.indices!)).toEqual([0, 1, 2]);
    expect(out.vertexCount).toBe(3);
  });

  it('handles degenerate flat axis (all positions same in one axis)', () => {
    // All Z = 0 → halfRange = 0 → should not divide by zero.
    const positions = new Float32Array([1, 2, 0, 3, 4, 0, 5, 6, 0]);
    const bin = encodeChunk({ positions, quantize: true });
    const out = decodeChunk(bin);

    for (let i = 0; i < 3; i++) {
      expect(Math.abs(out.positions[i * 3 + 2]!)).toBeLessThan(0.01); // Z stays ~0
    }
  });

  it('unquantised decode is still exact (no regression)', () => {
    const positions = new Float32Array([1.5, 2.5, 3.5]);
    const bin = encodeChunk({ positions, quantize: false });
    const out = decodeChunk(bin);
    expect(Array.from(out.positions)).toEqual(Array.from(positions));
    // No quant flag.
    const flags = new DataView(bin.buffer, bin.byteOffset).getUint16(10, true);
    expect(flags & CHUNK_FLAGS.POSITIONS_QUANTIZED).toBe(0);
  });
});

describe('chunk codec — instanced chunks', () => {
  // Two translated copies of a unit triangle, as column-major 4×4 matrices.
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const translated = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1];

  it('round-trips local geometry + instance matrices', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const indices = new Uint16Array([0, 1, 2]);
    const instances = new Float32Array([...identity, ...translated]);

    const bin = encodeChunk({ positions, indices, instances });
    const out = decodeChunk(bin);

    expect(out.instanceCount).toBe(2);
    expect(out.instances).not.toBeNull();
    expect(Array.from(out.instances!)).toEqual([...identity, ...translated]);
    // Geometry is stored once, in local space.
    expect(out.vertexCount).toBe(3);
    expect(Array.from(out.indices!)).toEqual([0, 1, 2]);
  });

  it('sets the INSTANCED flag and composes with quantisation', () => {
    const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
    const indices = new Uint32Array([0, 1, 2]);
    const instances = new Float32Array([...identity, ...translated, ...identity]);

    const bin = encodeChunk({ positions, indices, instances, quantize: true });
    const flags = new DataView(bin.buffer, bin.byteOffset, bin.byteLength).getUint16(10, true);
    expect(flags & CHUNK_FLAGS.INSTANCED).toBeTruthy();
    expect(flags & CHUNK_FLAGS.POSITIONS_QUANTIZED).toBeTruthy();

    const out = decodeChunk(bin);
    expect(out.instanceCount).toBe(3);
    expect(Array.from(out.instances!)).toEqual([...identity, ...translated, ...identity]);
    expect(out.indices).toBeInstanceOf(Uint32Array);
  });

  it('ordinary chunks decode with instances=null, instanceCount=0', () => {
    const out = decodeChunk(encodeChunk({ positions: new Float32Array([0, 0, 0]) }));
    expect(out.instances).toBeNull();
    expect(out.instanceCount).toBe(0);
  });

  it('rejects an instance array not a multiple of 16', () => {
    expect(() =>
      encodeChunk({ positions: new Float32Array([0, 0, 0]), instances: new Float32Array(15) }),
    ).toThrow(/multiple of 16/);
  });
});

describe('chunk codec — LOD index buffers', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  it('round-trips extra LOD levels alongside the base indices', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
    const base = new Uint32Array([0, 1, 2, 1, 3, 2]); // 2 triangles (LOD0)
    const lod1 = new Uint32Array([0, 1, 2]); // 1 triangle (coarser)

    const bin = encodeChunk({ positions, indices: base, lodIndices: [lod1] });
    const flags = new DataView(bin.buffer, bin.byteOffset, bin.byteLength).getUint16(10, true);
    expect(flags & CHUNK_FLAGS.HAS_LODS).toBeTruthy();

    const out = decodeChunk(bin);
    expect(Array.from(out.indices!)).toEqual([0, 1, 2, 1, 3, 2]);
    expect(out.lodIndices).toHaveLength(1);
    expect(Array.from(out.lodIndices[0]!)).toEqual([0, 1, 2]);
    expect(out.lodIndices[0]).toBeInstanceOf(Uint32Array);
  });

  it('composes LODs with instancing and quantisation', () => {
    const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 2, 0]);
    const base = new Uint32Array([0, 1, 2, 1, 3, 2]);
    const lod1 = new Uint32Array([0, 1, 3]);
    const lod2 = new Uint32Array([0, 1, 2]);
    const instances = new Float32Array([...identity, ...identity, ...identity]);

    const out = decodeChunk(
      encodeChunk({
        positions,
        indices: base,
        instances,
        quantize: true,
        lodIndices: [lod1, lod2],
      }),
    );
    expect(out.instanceCount).toBe(3);
    expect(out.lodIndices).toHaveLength(2);
    expect(Array.from(out.lodIndices[1]!)).toEqual([0, 1, 2]);
  });

  it('ordinary chunks decode with an empty lodIndices array', () => {
    const out = decodeChunk(encodeChunk({ positions: new Float32Array([0, 0, 0]) }));
    expect(out.lodIndices).toEqual([]);
  });

  it('rejects an LOD level whose element width differs from the base', () => {
    expect(() =>
      encodeChunk({
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint16Array([0, 1, 2]),
        lodIndices: [new Uint32Array([0, 1, 2])],
      }),
    ).toThrow(/element width/);
  });
});
