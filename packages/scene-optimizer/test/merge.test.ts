import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { decodeChunk, CHUNK_FLAGS } from '@viewmark/scene';

import { MAX_MERGED_VERTICES, optimizeDocument } from '../src';

// A reusable unit triangle, optionally translated, with a chosen material.
function addTriangle(
  doc: Document,
  buffer: ReturnType<Document['createBuffer']>,
  scene: ReturnType<Document['createScene']>,
  material: ReturnType<Document['createMaterial']>,
  offset: [number, number, number],
  name: string,
): void {
  const [ox, oy, oz] = offset;
  const position = doc
    .createAccessor(`${name}-pos`)
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array([ox, oy, oz, ox + 1, oy, oz, ox, oy + 1, oz]));
  const indices = doc
    .createAccessor(`${name}-idx`)
    .setBuffer(buffer)
    .setType('SCALAR')
    .setArray(new Uint16Array([0, 1, 2]));
  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setIndices(indices)
    .setMaterial(material);
  const mesh = doc.createMesh(name).addPrimitive(primitive);
  scene.addChild(doc.createNode(name).setMesh(mesh));
}

describe('optimizer — merge by material', () => {
  it('merges same-material primitives into a single chunk', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const red = doc.createMaterial('red').setBaseColorFactor([1, 0, 0, 1]);

    addTriangle(doc, buf, scene, red, [0, 0, 0], 'a');
    addTriangle(doc, buf, scene, red, [5, 0, 0], 'b');
    addTriangle(doc, buf, scene, red, [10, 0, 0], 'c');

    const r = await optimizeDocument(doc);

    // Three meshes, one material → one chunk, three objects.
    expect(r.manifest.chunks).toHaveLength(1);
    expect(r.manifest.objects).toHaveLength(3);
    expect(r.manifest.stats.meshCount).toBe(3);
    expect(r.manifest.stats.vertexCount).toBe(9);
    expect(r.manifest.stats.triangleCount).toBe(3);

    // The merged chunk holds all 9 vertices and 9 rebased indices.
    const bin = r.chunks.get(r.manifest.chunks[0]!.id)!;
    const decoded = decodeChunk(bin);
    expect(decoded.vertexCount).toBe(9);
    expect(decoded.indexCount).toBe(9);
    // Indices were rebased per primitive: [0,1,2, 3,4,5, 6,7,8].
    expect(Array.from(decoded.indices!)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('keeps separate chunks per material', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const red = doc.createMaterial('red').setBaseColorFactor([1, 0, 0, 1]);
    const green = doc.createMaterial('green').setBaseColorFactor([0, 1, 0, 1]);

    addTriangle(doc, buf, scene, red, [0, 0, 0], 'a');
    addTriangle(doc, buf, scene, green, [5, 0, 0], 'b');
    addTriangle(doc, buf, scene, red, [10, 0, 0], 'c');

    const r = await optimizeDocument(doc);

    // Two materials → two chunks; objects still one per source mesh.
    expect(r.manifest.chunks).toHaveLength(2);
    expect(r.manifest.objects).toHaveLength(3);
    // Every object points at a chunk carrying its material.
    const chunkById = new Map(r.manifest.chunks.map((c) => [c.id, c]));
    for (const obj of r.manifest.objects) {
      expect(chunkById.has(obj.chunkId)).toBe(true);
    }
  });

  it('drops normals from merged chunks (shader derives them)', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const mat = doc.createMaterial('m');
    const position = doc
      .createAccessor('pos')
      .setBuffer(buf)
      .setType('VEC3')
      .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
    const normal = doc
      .createAccessor('nrm')
      .setBuffer(buf)
      .setType('VEC3')
      .setArray(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]));
    const primitive = doc
      .createPrimitive()
      .setAttribute('POSITION', position)
      .setAttribute('NORMAL', normal)
      .setMaterial(mat);
    scene.addChild(doc.createNode('n').setMesh(doc.createMesh('n').addPrimitive(primitive)));

    const r = await optimizeDocument(doc);
    const bin = r.chunks.get(r.manifest.chunks[0]!.id)!;
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const flags = view.getUint16(10, true);
    expect(flags & CHUNK_FLAGS.HAS_NORMALS).toBe(0);
    expect(decodeChunk(bin).normals).toBeNull();
  });

  it('generates indices for a non-indexed primitive before merging', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const mat = doc.createMaterial('m');
    const position = doc
      .createAccessor('pos')
      .setBuffer(buf)
      .setType('VEC3')
      .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
    const primitive = doc
      .createPrimitive()
      .setAttribute('POSITION', position)
      .setMaterial(mat);
    scene.addChild(doc.createNode('n').setMesh(doc.createMesh('n').addPrimitive(primitive)));

    const r = await optimizeDocument(doc);
    const decoded = decodeChunk(r.chunks.get(r.manifest.chunks[0]!.id)!);
    expect(decoded.indexCount).toBe(3);
    expect(Array.from(decoded.indices!)).toEqual([0, 1, 2]);
  });

  it('splits a material exceeding the vertex cap into multiple chunks', async () => {
    // A primitive just over the cap forces a second chunk for the material.
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const mat = doc.createMaterial('m');

    const big = MAX_MERGED_VERTICES; // first triangle + this exceeds the cap
    const makePrim = (verts: number, seedX: number, name: string) => {
      const arr = new Float32Array(verts * 3);
      for (let i = 0; i < verts; i++) {
        arr[i * 3] = seedX + (i % 100);
        arr[i * 3 + 1] = Math.floor(i / 100);
        arr[i * 3 + 2] = 0;
      }
      const position = doc.createAccessor(`${name}-p`).setBuffer(buf).setType('VEC3').setArray(arr);
      const primitive = doc.createPrimitive().setAttribute('POSITION', position).setMaterial(mat);
      scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(primitive)));
    };

    makePrim(3, 0, 'a');
    makePrim(big, 1000, 'b');

    const r = await optimizeDocument(doc);
    expect(r.manifest.chunks.length).toBeGreaterThanOrEqual(2);
    // No single chunk exceeds the cap.
    for (const c of r.manifest.chunks) {
      expect(c.vertexCount).toBeLessThanOrEqual(MAX_MERGED_VERTICES);
    }
  });
});
