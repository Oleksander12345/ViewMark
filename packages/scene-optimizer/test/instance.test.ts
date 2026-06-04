import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import { decodeChunk, CHUNK_FLAGS } from '@viewmark/scene';

import { INSTANCE_GROUP_MIN, optimizeDocument } from '../src';

/**
 * Add a node whose mesh has FIXED local geometry (a unit triangle) and whose
 * world placement comes purely from a node translation. Two such nodes share
 * byte-identical local geometry, so they are instancing candidates — unlike
 * the merge tests, which bake the offset into the vertex array.
 */
function addInstance(
  doc: Document,
  buffer: ReturnType<Document['createBuffer']>,
  scene: ReturnType<Document['createScene']>,
  material: ReturnType<Document['createMaterial']>,
  translation: [number, number, number],
  name: string,
): void {
  const position = doc
    .createAccessor(`${name}-pos`)
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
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
  scene.addChild(doc.createNode(name).setMesh(mesh).setTranslation(translation));
}

describe('optimizer — GPU instancing (opt-in)', () => {
  it('collapses identical-geometry same-material prims into one instanced chunk', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const mat = doc.createMaterial('m').setBaseColorFactor([1, 0, 0, 1]);

    const n = INSTANCE_GROUP_MIN + 2; // comfortably over threshold
    for (let i = 0; i < n; i++) addInstance(doc, buf, scene, mat, [i * 3, 0, 0], `s${i}`);

    const r = await optimizeDocument(doc, { instance: true });

    // One instanced chunk, one object per instance.
    expect(r.manifest.chunks).toHaveLength(1);
    expect(r.objects).toHaveLength(n);

    const ref = r.manifest.chunks[0]!;
    expect(ref.instanceCount).toBe(n);
    expect(ref.vertexCount).toBe(3); // ONE stored copy
    expect(ref.triangleCount).toBe(1);

    // Stats reflect the LOGICAL scene (all copies), not the stored copy.
    expect(r.manifest.stats.triangleCount).toBe(n);
    expect(r.manifest.stats.vertexCount).toBe(3 * n);

    const decoded = decodeChunk(r.chunks.get(ref.id)!);
    expect(decoded.instanceCount).toBe(n);
    expect(decoded.instances).not.toBeNull();
    expect(decoded.instances!.length).toBe(n * 16);
    // Each instance's translation lives in the column-major matrix slots 12..14.
    for (let i = 0; i < n; i++) {
      expect(decoded.instances![i * 16 + 12]).toBeCloseTo(i * 3, 5);
      expect(decoded.instances![i * 16 + 13]).toBeCloseTo(0, 5);
      expect(decoded.instances![i * 16 + 14]).toBeCloseTo(0, 5);
    }

    const flags = new DataView(
      r.chunks.get(ref.id)!.buffer,
      r.chunks.get(ref.id)!.byteOffset,
    ).getUint16(10, true);
    expect(flags & CHUNK_FLAGS.INSTANCED).toBeTruthy();
  });

  it('is off by default — identical geometry is baked + merged, no instanced chunk', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const mat = doc.createMaterial('m');

    const n = INSTANCE_GROUP_MIN + 2;
    for (let i = 0; i < n; i++) addInstance(doc, buf, scene, mat, [i * 3, 0, 0], `s${i}`);

    const r = await optimizeDocument(doc); // no instance flag
    expect(r.manifest.chunks).toHaveLength(1);
    const decoded = decodeChunk(r.chunks.get(r.manifest.chunks[0]!.id)!);
    expect(decoded.instanceCount).toBe(0);
    expect(decoded.instances).toBeNull();
    // Merged (baked) chunk holds every copy's vertices.
    expect(decoded.vertexCount).toBe(3 * n);
  });

  it('falls back to merge for groups below the threshold', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const mat = doc.createMaterial('m');

    for (let i = 0; i < INSTANCE_GROUP_MIN - 1; i++) {
      addInstance(doc, buf, scene, mat, [i * 3, 0, 0], `s${i}`);
    }

    const r = await optimizeDocument(doc, { instance: true });
    // Too few to instance → one merged chunk, no instanceCount.
    expect(r.manifest.chunks).toHaveLength(1);
    expect(r.manifest.chunks[0]!.instanceCount).toBeUndefined();
    expect(decodeChunk(r.chunks.get(r.manifest.chunks[0]!.id)!).instances).toBeNull();
  });

  it('instance matrices reconstruct the expected world geometry (shader math)', async () => {
    // The shader computes worldPos = instanceMat * localPos. Assert that CPU
    // invariant against the analytic ground truth: the local unit triangle is
    // [0,0,0],[1,0,0],[0,1,0], so instance i at translation t must reconstruct
    // those three corners offset by t.
    const translations: [number, number, number][] = [];
    for (let i = 0; i < INSTANCE_GROUP_MIN; i++) translations.push([i * 2, i + 1, -i]);

    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const mat = doc.createMaterial('m');
    translations.forEach((t, i) => addInstance(doc, buf, scene, mat, t, `s${i}`));
    const inst = await optimizeDocument(doc, { instance: true });

    const ref = inst.manifest.chunks[0]!;
    const decoded = decodeChunk(inst.chunks.get(ref.id)!);
    const local = decoded.positions; // dequantised local geometry
    const m = decoded.instances!;
    expect(decoded.instanceCount).toBe(translations.length);

    const apply = (o: number, x: number, y: number, z: number): [number, number, number] => [
      m[o]! * x + m[o + 4]! * y + m[o + 8]! * z + m[o + 12]!,
      m[o + 1]! * x + m[o + 5]! * y + m[o + 9]! * z + m[o + 13]!,
      m[o + 2]! * x + m[o + 6]! * y + m[o + 10]! * z + m[o + 14]!,
    ];

    for (let i = 0; i < decoded.instanceCount; i++) {
      const o = i * 16;
      const [tx, ty, tz] = translations[i]!;
      // Reconstruct the three corners and compare to the analytic expectation.
      const corners: [number, number, number][] = [];
      for (let v = 0; v < local.length; v += 3) {
        corners.push(apply(o, local[v]!, local[v + 1]!, local[v + 2]!));
      }
      const expected: [number, number, number][] = [
        [tx, ty, tz],
        [tx + 1, ty, tz],
        [tx, ty + 1, tz],
      ];
      for (const e of expected) {
        const match = corners.some(
          (c) =>
            Math.abs(c[0] - e[0]) < 0.01 &&
            Math.abs(c[1] - e[1]) < 0.01 &&
            Math.abs(c[2] - e[2]) < 0.01,
        );
        expect(match, `instance ${i} should contain corner ${e.join(',')}`).toBe(true);
      }
    }
  });

  it('keeps identical geometry under different materials in separate instanced chunks', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const scene = doc.createScene('scene');
    const red = doc.createMaterial('red').setBaseColorFactor([1, 0, 0, 1]);
    const blue = doc.createMaterial('blue').setBaseColorFactor([0, 0, 1, 1]);

    const n = INSTANCE_GROUP_MIN;
    for (let i = 0; i < n; i++) addInstance(doc, buf, scene, red, [i, 0, 0], `r${i}`);
    for (let i = 0; i < n; i++) addInstance(doc, buf, scene, blue, [i, 5, 0], `b${i}`);

    const r = await optimizeDocument(doc, { instance: true });
    expect(r.manifest.chunks).toHaveLength(2);
    for (const c of r.manifest.chunks) expect(c.instanceCount).toBe(n);
    expect(r.objects).toHaveLength(2 * n);
  });
});
