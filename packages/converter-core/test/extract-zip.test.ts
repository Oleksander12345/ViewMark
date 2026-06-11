import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import yazl from 'yazl';

import { extractZipArchive, isSafeEntryName, ZipExtractError } from '../src/extract-zip';

const tmp = mkdtempSync(join(tmpdir(), 'vm-extract-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

async function writeZip(
  path: string,
  entries: Array<{ name: string; content?: string }>,
): Promise<void> {
  const buf = await new Promise<Buffer>((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const e of entries) zip.addBuffer(Buffer.from(e.content ?? `content:${e.name}`), e.name);
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
  writeFileSync(path, buf);
}

const limits = { maxFiles: 100, maxUncompressedBytes: 1024 * 1024 };

describe('extractZipArchive', () => {
  it('extracts nested entries and returns their paths', async () => {
    const zipPath = join(tmp, 'ok.zip');
    await writeZip(zipPath, [
      { name: 'scene.gltf', content: '{"asset":{"version":"2.0"}}' },
      { name: 'buffers/scene.bin' },
      { name: 'textures/wood.jpg' },
    ]);
    const dest = join(tmp, 'ok-out');
    const r = await extractZipArchive(zipPath, dest, limits);

    expect(r.files).toHaveLength(3);
    expect(r.diagnostics.fileCount).toBe(3);
    expect(r.diagnostics.rejectedEntries).toBe(0);
    const gltf = r.files.find((f) => f.endsWith('scene.gltf'))!;
    expect(readFileSync(gltf, 'utf8')).toContain('2.0');
  });

  it('rejects executables/scripts but keeps the rest', async () => {
    const zipPath = join(tmp, 'mixed.zip');
    await writeZip(zipPath, [
      { name: 'scene.glb' },
      { name: 'evil.exe' },
      { name: 'run.sh' },
    ]);
    const r = await extractZipArchive(zipPath, join(tmp, 'mixed-out'), limits);
    expect(r.files).toHaveLength(1);
    expect(r.diagnostics.rejectedEntries).toBe(2);
  });

  it('enforces the file-count cap', async () => {
    const zipPath = join(tmp, 'many.zip');
    await writeZip(
      zipPath,
      Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt` })),
    );
    await expect(
      extractZipArchive(zipPath, join(tmp, 'many-out'), { ...limits, maxFiles: 3 }),
    ).rejects.toThrow(ZipExtractError);
  });

  it('enforces the uncompressed-bytes cap', async () => {
    const zipPath = join(tmp, 'fat.zip');
    await writeZip(zipPath, [{ name: 'fat.bin', content: 'x'.repeat(10_000) }]);
    await expect(
      extractZipArchive(zipPath, join(tmp, 'fat-out'), { ...limits, maxUncompressedBytes: 100 }),
    ).rejects.toThrow(ZipExtractError);
  });
});

describe('isSafeEntryName', () => {
  it('accepts ordinary relative names', () => {
    expect(isSafeEntryName('scene.gltf')).toBe(true);
    expect(isSafeEntryName('textures/wood.jpg')).toBe(true);
  });

  it('rejects traversal, absolute paths, drive letters, backslashes, NULs', () => {
    for (const bad of [
      '../escape.txt',
      'a/../../b.txt',
      '/etc/passwd',
      'C:/windows/evil.dll',
      'C:\\windows\\evil.dll',
      'a\\b.txt',
      'nul\x00.txt',
      '',
    ]) {
      expect(isSafeEntryName(bad), bad).toBe(false);
    }
  });
});
