import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { optimizeDocument } from '../src';

/**
 * Build a flat N×N grid of quads (2·N² triangles) — enough collapsible
 * topology for meshopt to simplify. Welded, indexed, single material.
 */
function makeGrid(n: number): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const verts: number[] = [];
  for (let y = 0; y <= n; y++) {
    for (let x = 0; x <= n; x++) {
      verts.push(x / n, 0, y / n);
    }
  }
  const idx: number[] = [];
  const at = (x: number, y: number) => y * (n + 1) + x;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      idx.push(at(x, y), at(x + 1, y), at(x, y + 1));
      idx.push(at(x + 1, y), at(x + 1, y + 1), at(x, y + 1));
    }
  }
  const position = doc
    .createAccessor('pos')
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array(verts));
  const indices = doc
    .createAccessor('idx')
    .setBuffer(buffer)
    .setType('SCALAR')
    .setArray(new Uint32Array(idx));
  const mat = doc.createMaterial('m').setBaseColorFactor([0.5, 0.5, 0.5, 1]);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setIndices(indices)
    .setMaterial(mat);
  doc
    .createScene('s')
    .addChild(doc.createNode('g').setMesh(doc.createMesh('g').addPrimitive(prim)));
  return doc;
}

describe('optimizer — adaptive decimation', () => {
  it('leaves a scene under the budget untouched (no decimation warning)', async () => {
    const doc = makeGrid(8); // 128 triangles, well under default 2M budget
    const r = await optimizeDocument(doc);
    expect(r.warnings.some((w) => w.code === 'geometry.decimated')).toBe(false);
    expect(r.manifest.stats.triangleCount).toBe(128);
  });

  it('decimates a scene above the (lowered) budget and records a warning', async () => {
    const doc = makeGrid(40); // 3,200 triangles
    const before = 3200;
    const r = await optimizeDocument(doc, {
      decimate: { targetTriangles: 500, error: 0.5 },
    });
    expect(r.manifest.stats.triangleCount).toBeLessThan(before);
    const w = r.warnings.find((x) => x.code === 'geometry.decimated');
    expect(w).toBeDefined();
    expect(w!.message).toMatch(/Decimated/);
  });

  it('honours decimate:false even on a heavy scene', async () => {
    const doc = makeGrid(40); // 3,200 triangles
    const r = await optimizeDocument(doc, { decimate: false });
    expect(r.manifest.stats.triangleCount).toBe(3200);
    expect(r.warnings.some((w) => w.code === 'geometry.decimated')).toBe(false);
  });
});
