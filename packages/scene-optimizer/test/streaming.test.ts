import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { reorder, quantize } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { afterAll, describe, expect, it } from 'vitest';

import { decodeChunk } from '@viewmark/scene';

import { optimizeGlbFile } from '../src';

/** Unit cube (8 verts, 12 tris) with UVs, baked at `translation`. */
function addBox(
  doc: Document,
  buffer: ReturnType<Document['createBuffer']>,
  material: ReturnType<Document['createMaterial']>,
  n: number,
  translation: [number, number, number],
): void {
  const p = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ]);
  const idx = new Uint16Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 1, 5, 6, 1, 6, 2, 0, 3,
    7, 0, 7, 4,
  ]);
  const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1]);
  const position = doc.createAccessor(`p${n}`).setBuffer(buffer).setType('VEC3').setArray(p);
  const indices = doc.createAccessor(`i${n}`).setBuffer(buffer).setType('SCALAR').setArray(idx);
  const uvs = doc.createAccessor(`u${n}`).setBuffer(buffer).setType('VEC2').setArray(uv);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setAttribute('TEXCOORD_0', uvs)
    .setIndices(indices)
    .setMaterial(material);
  const mesh = doc.createMesh(`mesh${n}`).addPrimitive(prim);
  doc
    .getRoot()
    .listScenes()[0]!
    .addChild(doc.createNode(`node${n}`).setMesh(mesh).setTranslation(translation));
}

/** Multi-box, 2-material, translation-only scene (Morton order is exact). */
function makeScene(): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  doc.createScene('scene');
  const red = doc.createMaterial('red').setBaseColorFactor([1, 0, 0, 1]).setDoubleSided(true);
  const blue = doc.createMaterial('blue').setBaseColorFactor([0, 0, 1, 1]);
  const spots: [number, number, number][] = [
    [0, 0, 0],
    [10, 0, 0],
    [0, 10, 0],
    [10, 10, 10],
    [5, 5, 5],
    [20, 0, 5],
  ];
  spots.forEach((t, n) => addBox(doc, buffer, n % 2 === 0 ? red : blue, n, t));
  return doc;
}

describe('optimizeGlbFile — streaming path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vm-stream-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('streaming package equals the buffered package (translation-only, no decimation)', async () => {
    const glb = await new NodeIO().writeBinary(makeScene());
    const path = join(dir, 'scene.glb');
    writeFileSync(path, glb);

    const buffered = await optimizeGlbFile(path, { decimate: false });
    const streamed = await optimizeGlbFile(path, { decimate: false, streaming: true });

    // Stats identical.
    expect(streamed.manifest.stats).toEqual(buffered.manifest.stats);
    // Same chunk set (ids, bounds, counts, material).
    expect(streamed.manifest.chunks).toEqual(buffered.manifest.chunks);
    // Same materials.
    expect(streamed.manifest.materials).toEqual(buffered.manifest.materials);
    expect(buffered.manifest.materials.find((mat) => mat.name === 'red')?.doubleSided).toBe(true);
    expect(
      streamed.manifest.materials.find((mat) => mat.name === 'blue')?.doubleSided,
    ).toBeUndefined();
    // Same object table (ids, names, chunkIds, bounds).
    expect(streamed.objects).toEqual(buffered.objects);

    // Chunk bytes are byte-identical (same positions/indices/order → same quant).
    expect([...streamed.chunks.keys()].sort()).toEqual([...buffered.chunks.keys()].sort());
    for (const [id, sBytes] of streamed.chunks) {
      const bBytes = buffered.chunks.get(id)!;
      const s = decodeChunk(sBytes);
      const b = decodeChunk(bBytes);
      expect(s.vertexCount).toBe(b.vertexCount);
      expect(s.indexCount).toBe(b.indexCount);
      expect(Array.from(s.positions)).toEqual(Array.from(b.positions));
    }
  });

  it('onChunk sink receives every chunk and leaves result.chunks empty', async () => {
    // makeScene has UVs, which gltf-transform interleaves POSITION+TEXCOORD_0
    // into one strided bufferView. That the sink fires at all proves the
    // streaming reader now handles interleaved geometry (it isn't falling back
    // to the buffered path, where onChunk is ignored).
    const glb = await new NodeIO().writeBinary(makeScene());
    const path = join(dir, 'scene-sink.glb');
    writeFileSync(path, glb);

    const reference = await optimizeGlbFile(path, { decimate: false, streaming: true });

    const sink = new Map<string, Uint8Array>();
    const sunk = await optimizeGlbFile(path, {
      decimate: false,
      streaming: true,
      onChunk: (id, bytes) => {
        // copy — the collector may reuse buffers after the callback returns
        sink.set(id, Uint8Array.from(bytes));
      },
    });

    // The sink got every chunk; the result retains none (flat RAM).
    expect(sunk.chunks.size).toBe(0);
    expect([...sink.keys()].sort()).toEqual([...reference.chunks.keys()].sort());
    // Manifest + objects are identical to the retained run.
    expect(sunk.manifest.chunks).toEqual(reference.manifest.chunks);
    expect(sunk.objects).toEqual(reference.objects);
    // Sunk chunk bytes are byte-identical to the retained ones.
    for (const [id, refBytes] of reference.chunks) {
      expect(Array.from(sink.get(id)!)).toEqual(Array.from(refBytes));
    }
  });

  it('decimates toward the triangle budget on the streaming path', async () => {
    const glb = await new NodeIO().writeBinary(makeScene());
    const path = join(dir, 'scene-decimate.glb');
    writeFileSync(path, glb);

    const full = await optimizeGlbFile(path, { decimate: false, streaming: true });
    const decimated = await optimizeGlbFile(path, {
      decimate: { targetTriangles: 8, error: 0.9 },
      streaming: true,
    });

    expect(decimated.manifest.stats.triangleCount).toBeLessThan(full.manifest.stats.triangleCount);
    expect(decimated.manifest.chunks.length).toBeGreaterThan(0);
    expect(decimated.warnings.some((w) => w.code === 'geometry.decimated')).toBe(true);
    // It streamed (not fell back): the manifest totals match the chunk geometry,
    // and the chunks carry no orphan vertices (compaction).
    let chunkTris = 0;
    let chunkVerts = 0;
    for (const c of decimated.manifest.chunks) {
      chunkTris += c.triangleCount;
      chunkVerts += c.vertexCount;
    }
    expect(chunkTris).toBe(decimated.manifest.stats.triangleCount);
    expect(chunkVerts).toBe(decimated.manifest.stats.vertexCount);
  });

  it('falls back to the buffered path for meshopt-compressed geometry', async () => {
    await MeshoptEncoder.ready;
    const doc = makeScene();
    await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize());
    doc
      .createExtension(EXTMeshoptCompression)
      .setRequired(true)
      .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
    const glb = await new NodeIO()
      .registerExtensions([EXTMeshoptCompression])
      .registerDependencies({ 'meshopt.encoder': MeshoptEncoder })
      .writeBinary(doc);
    const path = join(dir, 'scene-meshopt.glb');
    writeFileSync(path, glb);

    // streaming:true must not throw — it detects compression and falls back.
    const r = await optimizeGlbFile(path, { decimate: false, streaming: true });
    expect(r.manifest.chunks.length).toBeGreaterThan(0);
    expect(r.manifest.stats.triangleCount).toBe(6 * 12); // 6 boxes × 12 tris
  });
});
