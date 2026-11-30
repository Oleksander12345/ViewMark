import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import yazl from 'yazl';
import { afterEach, describe, expect, it } from 'vitest';

import { prepareObjArchive } from '../src/archives/obj-archive';

let tmp = '';

afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = '';
});

async function makeZip(files: Record<string, string>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  const chunks: Buffer[] = [];
  for (const [name, body] of Object.entries(files)) {
    zip.addBuffer(Buffer.from(body), name);
  }
  zip.end();
  return await new Promise((resolve, reject) => {
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
}

function fakeStorage(zip: Buffer) {
  return {
    get: async () => {
      const { Readable } = await import('node:stream');
      return { body: Readable.from(zip), size: zip.byteLength };
    },
  };
}

describe('prepareObjArchive', () => {
  it('extracts a single obj bundle and returns the obj path', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'vm-obj-archive-test-'));
    const zip = await makeZip({
      'room.obj': 'mtllib room.mtl\no Cube\n',
      'room.mtl': 'newmtl mat\nmap_Kd textures/wall.jpg\n',
      'textures/wall.jpg': 'fake-jpg',
    });

    const result = await prepareObjArchive({
      storage: fakeStorage(zip) as never,
      originalKey: 'k/original.zip',
      tempDir: tmp,
      env: {},
    });

    expect(result.sceneEntry).toBe('room.obj');
    expect(result.archiveFileCount).toBe(3);
    expect(existsSync(result.inputPath)).toBe(true);
    expect(existsSync(join(result.workingDir, 'room.mtl'))).toBe(true);
  });

  it('rejects archives with multiple obj files', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'vm-obj-archive-test-'));
    const zip = await makeZip({ 'a.obj': '', 'b.obj': '' });

    await expect(
      prepareObjArchive({
        storage: fakeStorage(zip) as never,
        originalKey: 'k/original.zip',
        tempDir: tmp,
        env: {},
      }),
    ).rejects.toThrow(/multiple .obj files/i);
  });

  it('rejects archives without an obj file', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'vm-obj-archive-test-'));
    const zip = await makeZip({ 'room.mtl': '' });

    await expect(
      prepareObjArchive({
        storage: fakeStorage(zip) as never,
        originalKey: 'k/original.zip',
        tempDir: tmp,
        env: {},
      }),
    ).rejects.toThrow(/no .obj scene file/i);
  });
});
