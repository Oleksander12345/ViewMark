import { describe, expect, it } from 'vitest';
import yazl from 'yazl';

import {
  classifyArchiveEntries,
  listZipEntryNames,
  ZipInspectError,
  type ReadRange,
} from '../src/zip-inspect';

/** Build an in-memory zip with the given entry names (tiny contents). */
function makeZip(names: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const name of names) {
      if (name.endsWith('/')) zip.addEmptyDirectory(name.slice(0, -1));
      else zip.addBuffer(Buffer.from(`content of ${name}`), name);
    }
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
}

function rangeReader(buf: Buffer): ReadRange {
  return async (start, length) => buf.subarray(start, start + length);
}

describe('listZipEntryNames', () => {
  it('lists every entry from a real zip via ranged reads only', async () => {
    const names = ['scene.gltf', 'scene.bin', 'textures/wood.jpg', 'textures/'];
    const zip = await makeZip(names);
    const listed = await listZipEntryNames(rangeReader(zip), zip.byteLength);
    expect(listed.sort()).toEqual(['scene.bin', 'scene.gltf', 'textures/', 'textures/wood.jpg']);
  });

  it('throws ZipInspectError for bytes that are not a zip', async () => {
    const junk = Buffer.alloc(4096, 7);
    await expect(listZipEntryNames(rangeReader(junk), junk.byteLength)).rejects.toThrow(
      ZipInspectError,
    );
  });

  it('throws for files smaller than a zip header', async () => {
    const tiny = Buffer.from('hi');
    await expect(listZipEntryNames(rangeReader(tiny), tiny.byteLength)).rejects.toThrow(
      ZipInspectError,
    );
  });

  it('respects the maxEntries cap', async () => {
    const zip = await makeZip(['a.txt', 'b.txt', 'c.txt']);
    const listed = await listZipEntryNames(rangeReader(zip), zip.byteLength, { maxEntries: 2 });
    expect(listed).toHaveLength(2);
  });
});

describe('classifyArchiveEntries', () => {
  it('classifies a MAX archive (max wins even when gltf is also present)', () => {
    expect(classifyArchiveEntries(['scene.max', 'wood.jpg'])).toBe('max');
    expect(classifyArchiveEntries(['preview.glb', 'scene.MAX'])).toBe('max');
  });

  it('classifies a multi-file glTF bundle', () => {
    expect(classifyArchiveEntries(['scene.gltf', 'scene.bin', 'tex/wood.jpg'])).toBe('gltf');
    expect(classifyArchiveEntries(['model.GLB'])).toBe('gltf');
  });

  it('classifies a zip with one .obj as obj', () => {
    expect(classifyArchiveEntries(['room.obj', 'room.mtl', 'textures/wall.jpg'])).toBe('obj');
  });

  it('classifies max before obj when both are present', () => {
    expect(classifyArchiveEntries(['scene.max', 'fallback.obj'])).toBe('max');
  });

  it('classifies gltf before obj when no max is present', () => {
    expect(classifyArchiveEntries(['scene.gltf', 'fallback.obj'])).toBe('gltf');
  });

  it('ignores directories and OS junk', () => {
    expect(
      classifyArchiveEntries(['__MACOSX/scene.gltf', 'textures/', '.DS_Store', 'wood.jpg']),
    ).toBe('unknown');
  });

  it('returns unknown for an archive with neither scene type', () => {
    expect(classifyArchiveEntries(['readme.txt', 'wood.jpg'])).toBe('unknown');
  });
});
