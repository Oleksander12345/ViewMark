import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { reorder, quantize } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { describe, expect, it } from 'vitest';

import { optimizeGlb } from '../src';

/**
 * Build a small grid mesh — enough vertices for meshopt to actually engage —
 * and write it as an `EXT_meshopt_compression` GLB. Without the decoder wired on
 * the read path, `optimizeGlb` would throw
 * "Please install extension dependency, meshopt.decoder".
 */
async function makeMeshoptGlb(n = 16): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();

  const pos: number[] = [];
  const idx: number[] = [];
  for (let y = 0; y <= n; y++) {
    for (let x = 0; x <= n; x++) {
      pos.push(x, y, Math.sin(x * 0.3) * Math.cos(y * 0.3));
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = y * (n + 1) + x;
      const b = a + 1;
      const c = a + (n + 1);
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }

  const position = doc
    .createAccessor('position')
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array(pos));
  const indices = doc
    .createAccessor('indices')
    .setBuffer(buffer)
    .setType('SCALAR')
    .setArray(new Uint32Array(idx));
  const material = doc.createMaterial('grid').setBaseColorFactor([1, 0, 0, 1]);
  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setIndices(indices)
    .setMaterial(material);
  const mesh = doc.createMesh('grid').addPrimitive(primitive);
  doc.createScene('scene').addChild(doc.createNode('grid').setMesh(mesh));

  await MeshoptEncoder.ready;
  await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize());
  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });

  const io = new NodeIO()
    .registerExtensions([EXTMeshoptCompression])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  return io.writeBinary(doc);
}

describe('optimizeGlb — EXT_meshopt_compression', () => {
  it('reads a meshopt-compressed GLB and builds a scene package', async () => {
    const n = 16;
    const glb = await makeMeshoptGlb(n);

    const r = await optimizeGlb(glb);

    // The grid has n*n quads = 2*n*n triangles; geometry survives the round trip.
    expect(r.manifest.chunks.length).toBeGreaterThan(0);
    expect(r.manifest.stats.triangleCount).toBe(2 * n * n);
    expect(r.objects.length).toBeGreaterThan(0);
  });
});
