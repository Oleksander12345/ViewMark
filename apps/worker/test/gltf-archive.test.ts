import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { Document, NodeIO } from '@gltf-transform/core';
import { afterAll, describe, expect, it } from 'vitest';
import yazl from 'yazl';

import { prepareGltfArchive } from '../src/jobs/gltf-archive';

/**
 * GLTF_ARCHIVE pre-step e2e (no Redis/Postgres): build a REAL multi-file
 * glTF (scene.gltf + external .bin) with gltf-transform, zip it, run the
 * pre-step against an in-memory storage fake, and verify the uploaded
 * processed.glb is a valid, self-contained GLB with the same geometry.
 */

const tmp = mkdtempSync(join(tmpdir(), 'vm-gltf-arch-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function makeTriangleDoc(): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  doc.createScene('scene');
  const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const idx = new Uint16Array([0, 1, 2]);
  const position = doc.createAccessor('p').setBuffer(buffer).setType('VEC3').setArray(p);
  const indices = doc.createAccessor('i').setBuffer(buffer).setType('SCALAR').setArray(idx);
  const prim = doc.createPrimitive().setAttribute('POSITION', position).setIndices(indices);
  doc.getRoot().listScenes()[0]!.addChild(
    doc.createNode('tri').setMesh(doc.createMesh('tri').addPrimitive(prim)),
  );
  return doc;
}

/** Write a multi-file glTF to disk (scene.gltf + scene.bin sidecar). */
async function writeMultiFileGltf(dir: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const io = new NodeIO();
  await io.write(join(dir, 'scene.gltf'), makeTriangleDoc());
  return readdirSync(dir).map((f) => join(dir, f));
}

function zipFiles(files: string[], rootDir: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const f of files) {
      zip.addBuffer(readFileSync(f), f.slice(rootDir.length + 1).replace(/\\/g, '/'));
    }
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
}

function makeFakeStorage(initial: Record<string, Buffer>) {
  const objects = new Map<string, Buffer>(Object.entries(initial));
  return {
    objects,
    storage: {
      get: async (key: string) => {
        const buf = objects.get(key);
        if (!buf) throw new Error(`no object: ${key}`);
        return { body: Readable.from(buf), size: buf.byteLength };
      },
      put: async (input: { key: string; body: NodeJS.ReadableStream }) => {
        const chunks: Buffer[] = [];
        for await (const c of input.body) chunks.push(Buffer.from(c as Uint8Array));
        objects.set(input.key, Buffer.concat(chunks));
      },
      exists: async (key: string) => objects.has(key),
    },
  };
}

describe('prepareGltfArchive', () => {
  it('packs scene.gltf + .bin into one self-contained processed.glb', async () => {
    const srcDir = join(tmp, 'src');
    const files = await writeMultiFileGltf(srcDir);
    expect(files.some((f) => f.endsWith('.bin'))).toBe(true); // sidecar exists
    const zip = await zipFiles(files, srcDir);
    const { objects, storage } = makeFakeStorage({ 'projects/p/versions/mv/original.zip': zip });

    const result = await prepareGltfArchive({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      originalKey: 'projects/p/versions/mv/original.zip',
      projectId: 'p',
      modelVersionId: 'mv',
      env: {},
    });

    expect(result.processedKey).toBe('projects/p/versions/mv/processed.glb');
    expect(result.diagnostics.sceneEntry).toBe('scene.gltf');

    // The uploaded GLB is valid + self-contained: read it back WITHOUT
    // sidecars and check the geometry survived.
    const glb = objects.get(result.processedKey)!;
    expect(glb.byteLength).toBe(result.processedSize);
    const doc = await new NodeIO().readBinary(new Uint8Array(glb));
    const prim = doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(prim.getAttribute('POSITION')!.getCount()).toBe(3);
  });

  it('passes a zipped .glb through as-is', async () => {
    const io = new NodeIO();
    const glbBytes = Buffer.from(await io.writeBinary(makeTriangleDoc()));
    const glbPath = join(tmp, 'standalone.glb');
    writeFileSync(glbPath, glbBytes);
    const zip = await zipFiles([glbPath], tmp);
    const { objects, storage } = makeFakeStorage({ 'k/original.zip': zip });

    const result = await prepareGltfArchive({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      originalKey: 'k/original.zip',
      projectId: 'p2',
      modelVersionId: 'mv2',
      env: {},
    });

    const stored = objects.get('projects/p2/versions/mv2/processed.glb')!;
    expect(Buffer.compare(stored, glbBytes)).toBe(0);
  });

  it('fails with a clear message when the archive has no scene file', async () => {
    const txtPath = join(tmp, 'readme.txt');
    writeFileSync(txtPath, 'hello');
    const zip = await zipFiles([txtPath], tmp);
    const { storage } = makeFakeStorage({ 'k2/original.zip': zip });

    await expect(
      prepareGltfArchive({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        storage: storage as any,
        originalKey: 'k2/original.zip',
        projectId: 'p',
        modelVersionId: 'mv3',
        env: {},
      }),
    ).rejects.toThrow(/no \.gltf or \.glb/i);
  });
});
