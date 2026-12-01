import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { decodeChunk, CHUNK_FLAGS } from '@viewmark/scene';

import { optimizeDocument } from '../src';

/** A subdivided NxN quad grid — enough triangles for LOD to bite. */
function addGrid(
  doc: Document,
  buffer: ReturnType<Document['createBuffer']>,
  scene: ReturnType<Document['createScene']>,
  material: ReturnType<Document['createMaterial']>,
  n: number,
  translation: [number, number, number],
  name: string,
): void {
  const pos: number[] = [];
  for (let y = 0; y <= n; y++)
    for (let x = 0; x <= n; x++) pos.push(x / n, y / n, Math.sin(x * 0.5) * 0.1);
  const idx: number[] = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = y * (n + 1) + x,
        b = a + 1,
        c = a + (n + 1),
        d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const position = doc
    .createAccessor(`${name}-p`)
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array(pos));
  const indices = doc
    .createAccessor(`${name}-i`)
    .setBuffer(buffer)
    .setType('SCALAR')
    .setArray(new Uint32Array(idx));
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setIndices(indices)
    .setMaterial(material);
  scene.addChild(
    doc
      .createNode(name)
      .setMesh(doc.createMesh(name).addPrimitive(prim))
      .setTranslation(translation),
  );
}

describe('optimizer — LOD generation (opt-in)', () => {
  it('emits coarser LOD index buffers for a high-poly merged chunk', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    addGrid(doc, buf, scene, doc.createMaterial('m'), 20, [0, 0, 0], 'grid'); // 2400 indices

    const r = await optimizeDocument(doc, { lod: true });
    expect(r.manifest.chunks).toHaveLength(1);

    const bin = r.chunks.get(r.manifest.chunks[0]!.id)!;
    const flags = new DataView(bin.buffer, bin.byteOffset, bin.byteLength).getUint16(10, true);
    expect(flags & CHUNK_FLAGS.HAS_LODS).toBeTruthy();

    const decoded = decodeChunk(bin);
    expect(decoded.lodIndices.length).toBeGreaterThanOrEqual(1);
    // Each successive level is strictly coarser than the base / previous.
    let prev = decoded.indexCount;
    for (const lvl of decoded.lodIndices) {
      expect(lvl.length).toBeLessThan(prev);
      expect(lvl.length).toBeGreaterThanOrEqual(3);
      prev = lvl.length;
    }
  });

  it('is off by default — no LOD block', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    addGrid(doc, buf, scene, doc.createMaterial('m'), 20, [0, 0, 0], 'grid');

    const r = await optimizeDocument(doc); // no lod
    expect(decodeChunk(r.chunks.get(r.manifest.chunks[0]!.id)!).lodIndices).toEqual([]);
  });

  it('composes with instancing — instanced chunks carry LODs too', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const mat = doc.createMaterial('m');
    for (let i = 0; i < 10; i++) addGrid(doc, buf, scene, mat, 20, [i * 2, 0, 0], `g${i}`);

    const r = await optimizeDocument(doc, { instance: true, lod: true });
    expect(r.manifest.chunks).toHaveLength(1);
    const decoded = decodeChunk(r.chunks.get(r.manifest.chunks[0]!.id)!);
    expect(decoded.instanceCount).toBe(10); // one geometry, 10 instances
    expect(decoded.lodIndices.length).toBeGreaterThanOrEqual(1); // ...with LODs
  });

  it('skips LOD for geometry below the triangle threshold', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    addGrid(doc, buf, scene, doc.createMaterial('m'), 3, [0, 0, 0], 'tiny'); // 18 tris < 64

    const r = await optimizeDocument(doc, { lod: true });
    expect(decodeChunk(r.chunks.get(r.manifest.chunks[0]!.id)!).lodIndices).toEqual([]);
  });
});
