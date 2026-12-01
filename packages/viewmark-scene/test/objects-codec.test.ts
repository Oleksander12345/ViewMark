import { describe, expect, it } from 'vitest';

import { decodeObjectsTable, encodeObjectsTable } from '../src/objects-codec';
import type { SceneObjectsTable } from '../src/types';

// Helpers
function bounds(minX = 0, minY = 0, minZ = 0, maxX = 1, maxY = 1, maxZ = 1) {
  const cx = (minX + maxX) / 2,
    cy = (minY + maxY) / 2,
    cz = (minZ + maxZ) / 2;
  const sx = maxX - minX,
    sy = maxY - minY,
    sz = maxZ - minZ;
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: { x: cx, y: cy, z: cz },
    size: { x: sx, y: sy, z: sz },
    diagonal: Math.sqrt(sx * sx + sy * sy + sz * sz),
  };
}

const SAMPLE: SceneObjectsTable = [
  { id: 'obj_00000', chunkId: 'chunk_00000', bounds: bounds(0, 0, 0, 1, 1, 1) },
  {
    id: 'obj_00001',
    name: 'Chair',
    chunkId: 'chunk_00000',
    meshName: 'Chair_Mesh',
    bounds: bounds(-1, 0, -1, 0, 2, 0),
  },
  { id: 'obj_00002', chunkId: 'chunk_00001', bounds: bounds(5, -0.5, 5, 10, 3, 10) },
];

describe('objects-codec — round trip', () => {
  it('encode then decode recovers every object', () => {
    const bin = encodeObjectsTable(SAMPLE);
    const out = decodeObjectsTable(bin.buffer as ArrayBuffer);

    expect(out).toHaveLength(SAMPLE.length);

    expect(out[0]!.id).toBe('obj_00000');
    expect(out[0]!.chunkId).toBe('chunk_00000');
    expect(out[0]!.name).toBeUndefined();
    expect(out[0]!.meshName).toBeUndefined();

    expect(out[1]!.name).toBe('Chair');
    expect(out[1]!.meshName).toBe('Chair_Mesh');
    expect(out[1]!.chunkId).toBe('chunk_00000');
  });

  it('bounds round-trip to float32 precision', () => {
    const bin = encodeObjectsTable(SAMPLE);
    const out = decodeObjectsTable(bin);

    // float32 precision: ~7 decimal digits.
    expect(out[2]!.bounds.min.x).toBeCloseTo(5, 5);
    expect(out[2]!.bounds.min.y).toBeCloseTo(-0.5, 5);
    expect(out[2]!.bounds.max.z).toBeCloseTo(10, 5);
    expect(out[2]!.bounds.diagonal).toBeCloseTo(Math.sqrt(5 * 5 + 3.5 * 3.5 + 5 * 5), 3);
  });

  it('empty table encodes and decodes to []', () => {
    const bin = encodeObjectsTable([]);
    const out = decodeObjectsTable(bin);
    expect(out).toHaveLength(0);
  });

  it('rejects bad magic', () => {
    const bin = encodeObjectsTable(SAMPLE);
    const copy = new Uint8Array(bin);
    copy[0] = 0; // corrupt magic
    expect(() => decodeObjectsTable(copy)).toThrow(/magic/i);
  });

  it('binary is smaller than equivalent JSON', () => {
    // Generate 100 objects — representative of the size advantage.
    const big: SceneObjectsTable = Array.from({ length: 100 }, (_, i) => ({
      id: `obj_${String(i).padStart(5, '0')}`,
      chunkId: `chunk_${String(i % 5).padStart(5, '0')}`,
      name: `Mesh_${i}`,
      bounds: bounds(i * 0.1, 0, i * 0.1, i * 0.1 + 1, 1, i * 0.1 + 1),
    }));

    const binSize = encodeObjectsTable(big).byteLength;
    const jsonSize = new TextEncoder().encode(JSON.stringify(big)).length;

    // Binary should be significantly smaller (expect ≥ 40% saving).
    expect(binSize).toBeLessThan(jsonSize * 0.6);
  });

  it('handles objects without optional fields (no name, no meshName)', () => {
    const objs: SceneObjectsTable = [{ id: 'x', chunkId: 'c', bounds: bounds() }];
    const out = decodeObjectsTable(encodeObjectsTable(objs));
    expect(out[0]!.name).toBeUndefined();
    expect(out[0]!.meshName).toBeUndefined();
  });

  it('handles unicode names correctly', () => {
    const objs: SceneObjectsTable = [
      { id: 'u', chunkId: 'c', name: '家具·椅子', bounds: bounds() },
    ];
    const out = decodeObjectsTable(encodeObjectsTable(objs));
    expect(out[0]!.name).toBe('家具·椅子');
  });
});
