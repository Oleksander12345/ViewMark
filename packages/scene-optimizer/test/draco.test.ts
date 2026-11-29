import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Document, NodeIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { draco } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { afterAll, describe, expect, it } from 'vitest';

import { optimizeGlbFile } from '../src';

/**
 * KHR_draco_mesh_compression ingest: Blender's "compression" checkbox and
 * Sketchfab downloads produce Draco GLBs, which previously threw
 * "install extension dependency draco3d.decoder" and never built a scene
 * package. createGlbReadIO now registers the decoder — these tests pin both
 * the buffered read and the streaming path's clean fallback.
 */

/** Two-box scene (Draco needs real indexed geometry to compress). */
function makeScene(): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  doc.createScene('scene');
  const mat = doc.createMaterial('m').setBaseColorFactor([1, 0, 0, 1]);
  for (let n = 0; n < 2; n++) {
    const p = new Float32Array([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    ]);
    const idx = new Uint16Array([
      0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 1, 5, 6, 1, 6, 2, 0,
      3, 7, 0, 7, 4,
    ]);
    const position = doc.createAccessor(`p${n}`).setBuffer(buffer).setType('VEC3').setArray(p);
    const indices = doc.createAccessor(`i${n}`).setBuffer(buffer).setType('SCALAR').setArray(idx);
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', position)
      .setIndices(indices)
      .setMaterial(mat);
    const mesh = doc.createMesh(`mesh${n}`).addPrimitive(prim);
    doc
      .getRoot()
      .listScenes()[0]!
      .addChild(
        doc
          .createNode(`node${n}`)
          .setMesh(mesh)
          .setTranslation([n * 10, 0, 0]),
      );
  }
  return doc;
}

async function writeDracoGlb(path: string): Promise<void> {
  const doc = makeScene();
  await doc.transform(draco());
  const io = new NodeIO().registerExtensions([KHRDracoMeshCompression]).registerDependencies({
    'draco3d.encoder': await draco3d.createEncoderModule(),
    'draco3d.decoder': await draco3d.createDecoderModule(),
  });
  writeFileSync(path, await io.writeBinary(doc));
}

describe('optimizeGlbFile — Draco-compressed input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vm-draco-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a KHR_draco_mesh_compression GLB on the buffered path', async () => {
    const path = join(dir, 'scene-draco.glb');
    await writeDracoGlb(path);

    const r = await optimizeGlbFile(path, { decimate: false });
    expect(r.manifest.chunks.length).toBeGreaterThan(0);
    expect(r.manifest.stats.triangleCount).toBe(2 * 12); // 2 boxes × 12 tris
  });

  it('streaming:true falls back to buffered for Draco geometry without throwing', async () => {
    const path = join(dir, 'scene-draco-stream.glb');
    await writeDracoGlb(path);

    const r = await optimizeGlbFile(path, { decimate: false, streaming: true });
    expect(r.manifest.chunks.length).toBeGreaterThan(0);
    expect(r.manifest.stats.triangleCount).toBe(2 * 12);
  });
});
