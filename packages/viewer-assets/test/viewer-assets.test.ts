import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

import { readViewerAsset, resolveViewerAssets, type ViewerAssetStorage } from '../src';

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
  it('reads through the injected storage and gzip preserves the full GLB', async () => {
    const original = Buffer.alloc(mib, 31);
    const read = vi.fn(async () => ({
      body: Readable.from([original.subarray(0, 64), original.subarray(64)]),
      size: original.length,
    }));
    const asset = await readViewerAsset(
      { exists: async () => true, read },
      model,
      'model.glb',
      'gzip',
    );
    expect(read).toHaveBeenCalledWith(model.processedKey);
    expect(asset.encoding).toBe('gzip');
    expect(gunzipSync(await collect(asset.body))).toEqual(original);
  });

  it.each([mib - 1, 16 * mib + 1])(
    'keeps identity outside the gzip size window (%i bytes)',
    async (size) => {
      const body = Readable.from([Buffer.alloc(1)]);
      const storage: ViewerAssetStorage = {
        exists: async () => true,
        read: async () => ({ body, size }),
      };
      expect(await readViewerAsset(storage, model, 'model.glb', 'gzip')).toEqual({
        body,
        encoding: 'identity',
        length: size,
      });
      body.destroy();
    },
  );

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
