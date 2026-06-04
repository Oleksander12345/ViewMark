import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Document, NodeIO, WebIO } from '@gltf-transform/core';
import { afterAll, describe, expect, it } from 'vitest';

import { CHUNK_HEADER_BYTES, decodeChunk } from '@viewmark/scene';

import { optimizeDocument, optimizeGlb, optimizeGlbFile } from '../src';

void NodeIO;
void WebIO;

/** Build a minimal in-memory glTF Document with one triangle primitive. */
function makeUnitTriangleDoc(): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();

  const positionData = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const position = doc
    .createAccessor('position')
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(positionData);

  const indexData = new Uint16Array([0, 1, 2]);
  const indices = doc
    .createAccessor('indices')
    .setBuffer(buffer)
    .setType('SCALAR')
    .setArray(indexData);

  const material = doc
    .createMaterial('red')
    .setBaseColorFactor([1, 0, 0, 1]);

  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setIndices(indices)
    .setMaterial(material);

  const mesh = doc.createMesh('tri').addPrimitive(primitive);
  const node = doc.createNode('tri').setMesh(mesh);
  doc.createScene('scene').addChild(node);
  return doc;
}

describe('optimizer — unit triangle', () => {
  it('emits one chunk + one object + one material', async () => {
    const r = await optimizeDocument(makeUnitTriangleDoc());
    expect(r.manifest.chunks).toHaveLength(1);
    // Objects live in the sidecar now; the manifest only points at it.
    expect(r.objects).toHaveLength(1);
    expect(r.manifest.objects).toHaveLength(0);
    expect(r.manifest.objectsUri).toBe('objects.bin');
    // Default material + the red one.
    expect(r.manifest.materials.length).toBe(2);
    expect(r.manifest.warnings).toEqual([]);
  });

  it('chunk binary decodes to the source positions', async () => {
    const r = await optimizeDocument(makeUnitTriangleDoc());
    const bin = r.chunks.get('chunk_00000');
    expect(bin).toBeDefined();
    const decoded = decodeChunk(bin!);
    expect(decoded.vertexCount).toBe(3);
    expect(decoded.indexCount).toBe(3);
    expect(bin!.byteLength).toBeGreaterThanOrEqual(CHUNK_HEADER_BYTES);
    // Quantised positions may have rounding error ≤ range/65534 ≈ 1.5e-5.
    const expected = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    for (let i = 0; i < expected.length; i++) {
      expect(decoded.positions[i]).toBeCloseTo(expected[i]!, 3);
    }
  });

  it('manifest bounds union covers the chunk', async () => {
    const r = await optimizeDocument(makeUnitTriangleDoc());
    expect(r.manifest.bounds.min).toEqual({ x: 0, y: 0, z: 0 });
    expect(r.manifest.bounds.max).toEqual({ x: 1, y: 1, z: 0 });
    expect(r.manifest.stats.vertexCount).toBe(3);
    expect(r.manifest.stats.triangleCount).toBe(1);
  });

  it('records a warning when source has animations (synthetic)', async () => {
    const doc = makeUnitTriangleDoc();
    doc.createAnimation('idle');
    const r = await optimizeDocument(doc);
    expect(r.warnings.some((w) => w.code === 'animation.unsupported')).toBe(true);
    // Geometry still extracted.
    expect(r.manifest.chunks).toHaveLength(1);
  });
});

describe('optimizeGlb — round-trips through a real GLB buffer', () => {
  it('reads back the same chunk count', async () => {
    const doc = makeUnitTriangleDoc();
    const io = new NodeIO();
    const glb = await io.writeBinary(doc);
    const r = await optimizeGlb(glb);
    expect(r.manifest.chunks).toHaveLength(1);
    expect(r.manifest.stats.triangleCount).toBe(1);
  });
});

describe('optimizeGlbFile — reads a GLB from disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vm-opt-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('produces the same package as the buffer path', async () => {
    const doc = makeUnitTriangleDoc();
    const glb = await new NodeIO().writeBinary(doc);
    const path = join(dir, 'tri.glb');
    writeFileSync(path, glb);

    const r = await optimizeGlbFile(path);
    expect(r.manifest.chunks).toHaveLength(1);
    expect(r.objects).toHaveLength(1);
    expect(r.manifest.stats.triangleCount).toBe(1);
  });
});
