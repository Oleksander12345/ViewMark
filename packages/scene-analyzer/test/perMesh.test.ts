import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { analyzeDocument } from '../src/analyzer';

/**
 * Build a tiny in-memory glTF document with the requested mesh layout.
 *
 * One Buffer + one BufferView is enough — gltf-transform's API takes care
 * of accessor min/max as long as we pass an array.
 */
function buildDocument(
  meshes: Array<{
    nodeName: string;
    boxSize?: number;
    translation?: [number, number, number];
    materialName?: string;
    indexed?: boolean;
  }>,
): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('root');

  for (const m of meshes) {
    const size = m.boxSize ?? 1;
    const half = size / 2;

    // 24 vertices for a cube (6 faces × 4 corners). We just need 8 unique
    // corner positions but with min/max stored on the accessor.
    const verts = new Float32Array([
      -half,
      -half,
      -half,
      half,
      -half,
      -half,
      -half,
      half,
      -half,
      half,
      half,
      -half,
      -half,
      -half,
      half,
      half,
      -half,
      half,
      -half,
      half,
      half,
      half,
      half,
      half,
    ]);

    const accessor = doc.createAccessor().setBuffer(buffer).setType('VEC3').setArray(verts);

    const prim = doc.createPrimitive().setAttribute('POSITION', accessor);

    if (m.indexed !== false) {
      // 12 triangles → 36 indices. Keep it simple and use just 6 indices
      // (2 triangles) so the triangle count is predictable.
      const indices = new Uint16Array([0, 1, 2, 1, 2, 3]);
      const idxAccessor = doc
        .createAccessor()
        .setBuffer(buffer)
        .setType('SCALAR')
        .setArray(indices);
      prim.setIndices(idxAccessor);
    }

    if (m.materialName) {
      const mat = doc.createMaterial(m.materialName);
      prim.setMaterial(mat);
    }

    const mesh = doc.createMesh(m.nodeName).addPrimitive(prim);
    const node = doc.createNode(m.nodeName).setMesh(mesh);
    if (m.translation) node.setTranslation(m.translation);
    scene.addChild(node);
  }

  return doc;
}

describe('analyzeDocument — perMesh extraction', () => {
  it('records one entry per node-instance with bounds + counts', () => {
    const doc = buildDocument([
      { nodeName: 'Chair', boxSize: 1, translation: [0, 0, 0], materialName: 'Wood' },
      { nodeName: 'Chair_Copy', boxSize: 1, translation: [5, 0, 0] },
    ]);

    const r = analyzeDocument(doc, { fileSize: 999, format: 'GLB' });

    expect(r.perMesh).toHaveLength(2);
    expect(r.perMesh[0]!.name).toBe('Chair');
    expect(r.perMesh[1]!.name).toBe('Chair_Copy');
    // 6 indices ÷ 3 = 2 triangles per primitive.
    expect(r.perMesh[0]!.triangleCount).toBe(2);
    expect(r.perMesh[0]!.vertexCount).toBe(8);
    expect(r.perMesh[0]!.materialName).toBe('Wood');
    expect(r.perMesh[1]!.materialName).toBeUndefined();
    // Bounds centered at translation, diagonal of a unit cube ≈ √3.
    expect(r.perMesh[1]!.bounds?.center.x).toBeCloseTo(5, 5);
    expect(r.perMesh[0]!.bounds?.diagonal).toBeCloseTo(Math.sqrt(3), 5);
  });

  it('aggregates the same triangle counts across scene-level totals', () => {
    const doc = buildDocument([{ nodeName: 'A' }, { nodeName: 'B' }, { nodeName: 'C' }]);
    const r = analyzeDocument(doc, { fileSize: 0, format: 'GLB' });
    // Three unique meshes × 2 tris.
    expect(r.triangleCount).toBe(6);
    expect(r.meshCount).toBe(3);
    expect(r.renderableMeshCount).toBe(3);
  });

  it('produces stable, deterministic output for the same scene', () => {
    const a = buildDocument([{ nodeName: 'X' }, { nodeName: 'Y' }]);
    const b = buildDocument([{ nodeName: 'X' }, { nodeName: 'Y' }]);
    const ra = analyzeDocument(a, { fileSize: 0, format: 'GLB' });
    const rb = analyzeDocument(b, { fileSize: 0, format: 'GLB' });
    expect(ra.perMesh.map((m) => m.name)).toEqual(rb.perMesh.map((m) => m.name));
    expect(ra.triangleCount).toBe(rb.triangleCount);
  });
});
