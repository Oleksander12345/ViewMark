import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Document, NodeIO } from '@gltf-transform/core';
import { afterAll, describe, expect, it } from 'vitest';

import { mergeScenePackages, optimizeGlbFile } from '../src';
import { materialKey } from '../src/merge-packages';

/** GLB with `count` unit cubes of one material at spread-out translations. */
async function makeBoxesGlb(
  matName: string,
  color: [number, number, number, number],
  count: number,
): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  doc.createScene('scene');
  const material = doc.createMaterial(matName).setBaseColorFactor(color);
  const p = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ]);
  const idx = new Uint16Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 1, 5, 6, 1, 6, 2, 0, 3,
    7, 0, 7, 4,
  ]);
  for (let n = 0; n < count; n++) {
    const position = doc
      .createAccessor(`p${n}`)
      .setBuffer(buffer)
      .setType('VEC3')
      .setArray(new Float32Array(p));
    const indices = doc
      .createAccessor(`i${n}`)
      .setBuffer(buffer)
      .setType('SCALAR')
      .setArray(new Uint16Array(idx));
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', position)
      .setIndices(indices)
      .setMaterial(material);
    const mesh = doc.createMesh(`m${n}`).addPrimitive(prim);
    doc
      .getRoot()
      .listScenes()[0]!
      .addChild(
        doc
          .createNode(`n${n}`)
          .setMesh(mesh)
          .setTranslation([n * 5, 0, 0]),
      );
  }
  return new NodeIO().writeBinary(doc);
}

describe('mergeScenePackages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vm-merge-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('deduplicates default and explicit single-sided materials but preserves double-sided ones', () => {
    const material = { id: 'mat', name: 'Shared material' };
    expect(materialKey(material)).toBe(materialKey({ ...material, doubleSided: false }));
    expect(materialKey(material)).not.toBe(materialKey({ ...material, doubleSided: true }));
  });

  it('unions parts, renumbers ids, and de-dups shared materials', async () => {
    const aPath = join(dir, 'a.glb');
    const bPath = join(dir, 'b.glb');
    writeFileSync(aPath, await makeBoxesGlb('red', [1, 0, 0, 1], 2)); // 2 red boxes
    writeFileSync(bPath, await makeBoxesGlb('blue', [0, 0, 1, 1], 3)); // 3 blue boxes

    const a = await optimizeGlbFile(aPath, { decimate: false });
    const b = await optimizeGlbFile(bPath, { decimate: false });
    const merged = mergeScenePackages([a, b]);

    // Geometry totals = sum of parts.
    expect(merged.manifest.stats.objectCount).toBe(5);
    expect(merged.manifest.stats.triangleCount).toBe(5 * 12);
    expect(merged.objects).toHaveLength(5);

    // Materials de-duped: mat_default + red + blue.
    const names = merged.manifest.materials.map((m) => m.name ?? m.id).sort();
    expect(merged.manifest.materials).toHaveLength(3);
    expect(names).toEqual(['blue', 'mat_default', 'red'].sort());

    // Chunk ids globally unique and every object points at a real chunk.
    const chunkIds = merged.manifest.chunks.map((c) => c.id);
    expect(new Set(chunkIds).size).toBe(chunkIds.length);
    for (const o of merged.objects) expect(merged.chunks.has(o.chunkId)).toBe(true);
    // Object ids globally unique.
    const objIds = merged.objects.map((o) => o.id);
    expect(new Set(objIds).size).toBe(objIds.length);

    // Every chunk's materialId resolves to a merged material.
    const matIds = new Set(merged.manifest.materials.map((m) => m.id));
    for (const c of merged.manifest.chunks) {
      if (c.materialId) expect(matIds.has(c.materialId)).toBe(true);
    }
  });

  it('preserves total geometry vs optimizing the combined scene', async () => {
    // One combined GLB with 2 red + 3 blue (same geometry as the two parts).
    const a = await optimizeGlbFile(join(dir, 'a.glb'), { decimate: false });
    const b = await optimizeGlbFile(join(dir, 'b.glb'), { decimate: false });
    const merged = mergeScenePackages([a, b]);
    const sumTris = a.manifest.stats.triangleCount + b.manifest.stats.triangleCount;
    const sumVerts = a.manifest.stats.vertexCount + b.manifest.stats.vertexCount;
    expect(merged.manifest.stats.triangleCount).toBe(sumTris);
    expect(merged.manifest.stats.vertexCount).toBe(sumVerts);
  });

  it('returns an empty package for no parts', () => {
    const merged = mergeScenePackages([]);
    expect(merged.manifest.chunks).toHaveLength(0);
    expect(merged.objects).toHaveLength(0);
    expect(merged.manifest.stats.objectCount).toBe(0);
  });
});
