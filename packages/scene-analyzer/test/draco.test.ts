import { Document, NodeIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { draco } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { describe, expect, it } from 'vitest';

import { analyzeBuffer } from '../src/analyzer';

/**
 * QA analysis must read Draco-compressed GLBs: without the registered
 * decoder, analyzeBuffer threw and every Draco scene silently lost its QA
 * report (analysis is best-effort, so the failure was easy to miss).
 */
function makeScene(): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  doc.createScene('scene');
  const mat = doc.createMaterial('m').setBaseColorFactor([0, 1, 0, 1]);
  const p = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ]);
  const idx = new Uint16Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 1, 5, 6, 1, 6, 2, 0, 3,
    7, 0, 7, 4,
  ]);
  const position = doc.createAccessor('p').setBuffer(buffer).setType('VEC3').setArray(p);
  const indices = doc.createAccessor('i').setBuffer(buffer).setType('SCALAR').setArray(idx);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setIndices(indices)
    .setMaterial(mat);
  doc
    .getRoot()
    .listScenes()[0]!
    .addChild(doc.createNode('box').setMesh(doc.createMesh('box').addPrimitive(prim)));
  return doc;
}

describe('analyzeBuffer — Draco-compressed input', () => {
  it('decodes KHR_draco_mesh_compression and reports real counts', async () => {
    const doc = makeScene();
    await doc.transform(draco());
    const io = new NodeIO().registerExtensions([KHRDracoMeshCompression]).registerDependencies({
      'draco3d.encoder': await draco3d.createEncoderModule(),
      'draco3d.decoder': await draco3d.createDecoderModule(),
    });
    const glb = await io.writeBinary(doc);

    const analysis = await analyzeBuffer(glb, { fileSize: glb.byteLength, format: 'GLB' });
    expect(analysis.meshCount).toBe(1);
    expect(analysis.triangleCount).toBe(12);
  });
});
