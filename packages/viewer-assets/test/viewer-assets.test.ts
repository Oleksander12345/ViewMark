import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

import { prepareViewerGzip, readViewerAsset, resolveViewerAssets } from '../src';

const mib = 1024 ** 2;
const model = {
  processedKey: 'versions/example/processed.glb',
  originalKey: 'versions/example/original.glb',
  metadata: {
    viewerAsset: {
      type: 'viewmark-scene-package',
      version: 1,
      manifestKey: 'versions/example/scene/manifest.json',
    },
  },
};

async function collect(body: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe('viewer asset delivery', () => {
  it('prepares a variant once and serves its bytes without opening the original', async () => {
    const original = Buffer.alloc(mib, 31);
    const read = vi.fn(async () => ({
      body: Readable.from([original.subarray(0, 64), original.subarray(64)]),
      size: original.length,
    }));
    const write = vi.fn(async (_key: string, _content: Buffer) => undefined);
    const source = await prepareViewerGzip(read, write, model.processedKey);
    expect(source).toBe(model.processedKey);
    expect(read.mock.calls).toEqual([[model.processedKey]]);
    const saved = write.mock.calls[0];
    if (!saved) throw new Error('The compressed variant was not written');
    const [key, compressed] = saved;
    expect(key).toBe(`${model.processedKey}.viewer.gz`);
    expect(compressed.length).toBeLessThan(original.length);
    const readVariant = vi.fn(async () => ({
      body: Readable.from([compressed]),
      size: compressed.length,
    }));
    const asset = await readViewerAsset(
      { exists: async () => true, read: readVariant },
      { ...model, metadata: { viewerGzipSource: source } },
      'model.glb',
      'gzip',
    );
    expect(readVariant.mock.calls).toEqual([[key]]);
    expect(asset.encoding).toBe('gzip');
    expect(gunzipSync(await collect(asset.body))).toEqual(original);
  });

  it.each([mib - 1, 16 * mib + 1])(
    'skips preparation outside the gzip size window (%i bytes)',
    async (size) => {
      const body = Readable.from([Buffer.alloc(1)]);
      const write = vi.fn();
      await expect(
        prepareViewerGzip(async () => ({ body, size }), write, model.processedKey),
      ).resolves.toBeNull();
      expect(write).not.toHaveBeenCalled();
      expect(body.destroyed).toBe(true);
    },
  );

  it('falls back to identity when the prepared variant is missing or belongs to another source', async () => {
    const original = Buffer.from('glTF fixture');
    const read = vi.fn(async (key: string) => {
      if (key.endsWith('.viewer.gz')) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return { body: Readable.from([original]), size: original.length };
    });
    const storage = { exists: async () => true, read };
    const prepared = { ...model, metadata: { viewerGzipSource: model.processedKey } };
    const asset = await readViewerAsset(storage, prepared, 'model.glb', 'gzip');
    expect(asset.encoding).toBe('identity');
    expect(await collect(asset.body)).toEqual(original);
    expect(read.mock.calls).toEqual([[`${model.processedKey}.viewer.gz`], [model.processedKey]]);

    read.mockClear();
    const stale = { ...model, metadata: { viewerGzipSource: model.originalKey } };
    const staleAsset = await readViewerAsset(storage, stale, 'model.glb', 'gzip');
    expect(await collect(staleAsset.body)).toEqual(original);
    expect(read.mock.calls).toEqual([[model.processedKey]]);
  });

  it('propagates failures while preparing the compressed artifact', async () => {
    const source = Buffer.alloc(mib, 7);
    const error = new Error('write failed');
    const write = vi.fn(async () => {
      throw error;
    });
    await expect(
      prepareViewerGzip(
        async () => ({ body: Readable.from([source]), size: source.length }),
        write,
        model.processedKey,
      ),
    ).rejects.toBe(error);
  });

  it('resolves the original model and checks the optional scene manifest through the port', async () => {
    const exists = vi.fn(async (key: string) => key !== model.metadata.viewerAsset.manifestKey);
    const storage = { exists, read: vi.fn() };
    await expect(
      resolveViewerAssets(storage, { ...model, processedKey: null }, '/preview'),
    ).resolves.toEqual({ modelUrl: '/preview/model.glb', viewerAsset: null });
    expect(exists.mock.calls).toEqual([
      [model.originalKey],
      [model.metadata.viewerAsset.manifestKey],
    ]);
    expect(storage.read).not.toHaveBeenCalled();
  });

  it.each([
    [Object.assign(new Error('missing'), { code: 'ENOENT' }), 'not-found'],
    [new Error('provider unavailable'), 'unavailable'],
  ])('reports typed storage failures for the HTTP adapter', async (failure, kind) => {
    const storage = {
      exists: async () => true,
      read: async () => {
        throw failure;
      },
    };
    await expect(readViewerAsset(storage, model, 'model.glb')).rejects.toMatchObject({ kind });
  });
});
