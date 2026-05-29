import { Document, NodeIO } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import {
  buildViewerAssetMetadata,
  optimizeDocument,
  optimizeGlb,
  uploadScenePackage,
  type ScenePackageStorage,
} from '../src';

/**
 * v1 task scope: textures embedded in the GLB get extracted into the
 * Scene Package, the manifest's `baseColorTextureUri` points at a
 * basename, and unsupported / missing-image cases produce specific
 * warnings without crashing the whole build.
 */

/** Minimal 1×1 PNG (RGBA white) — the smallest valid PNG payload. */
function tinyPng(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0xfa, 0xff, 0xff, 0xff,
    0x3f, 0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa8, 0xfd,
    0xb5, 0x6b, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
}

/** Build a glTF document with one triangle + one material + one PNG texture. */
function makeTexturedDoc(
  imageBytes: Uint8Array = tinyPng(),
  mimeType: string = 'image/png',
): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const positions = doc
    .createAccessor('positions')
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const uvs = doc
    .createAccessor('uvs')
    .setBuffer(buffer)
    .setType('VEC2')
    .setArray(new Float32Array([0, 0, 1, 0, 0, 1]));
  const indices = doc
    .createAccessor('indices')
    .setBuffer(buffer)
    .setType('SCALAR')
    .setArray(new Uint16Array([0, 1, 2]));

  const texture = doc.createTexture('wood').setImage(imageBytes).setMimeType(mimeType);
  const material = doc
    .createMaterial('Oak wood')
    .setBaseColorFactor([1, 1, 1, 1])
    .setBaseColorTexture(texture);

  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', positions)
    .setAttribute('TEXCOORD_0', uvs)
    .setIndices(indices)
    .setMaterial(material);

  const mesh = doc.createMesh('tri').addPrimitive(primitive);
  const node = doc.createNode('tri').setMesh(mesh);
  doc.createScene('scene').addChild(node);
  return doc;
}

describe('optimizer — texture extraction', () => {
  it('extracts a PNG base-colour texture and sets manifest fields', async () => {
    const result = await optimizeDocument(makeTexturedDoc());

    // One texture in the OptimizeResult, addressable by id.
    expect(result.textures.size).toBe(1);
    const tex = result.textures.values().next().value!;
    expect(tex.mimeType).toBe('image/png');
    expect(tex.ext).toBe('png');
    expect(tex.bytes.byteLength).toBeGreaterThan(0);

    // Manifest material carries the basename URI (no host paths).
    const mat = result.manifest.materials.find((m) => m.name === 'Oak wood');
    expect(mat).toBeDefined();
    expect(mat?.baseColorTextureUri).toMatch(/^textures\/tex_\d+\.png$/);
    expect(mat?.baseColorTextureMimeType).toBe('image/png');
    expect(mat?.baseColorTextureColorSpace).toBe('srgb');

    // textureCount stat reflects the extracted set.
    expect(result.manifest.stats.textureCount).toBe(1);

    // Texture warnings are NOT emitted on success.
    expect(result.warnings.filter((w) => w.code.startsWith('texture.'))).toEqual([]);
  });

  it('warns + skips when the source mime is unsupported, never crashes the build', async () => {
    // TGA is not in our v1 set.
    const result = await optimizeDocument(makeTexturedDoc(tinyPng(), 'image/x-targa'));
    expect(result.textures.size).toBe(0);
    expect(result.manifest.stats.textureCount).toBe(0);
    expect(result.warnings.some((w) => w.code === 'texture.unsupported-mime')).toBe(true);
    // Manifest still has the material; just without texture fields.
    const mat = result.manifest.materials.find((m) => m.name === 'Oak wood');
    expect(mat?.baseColorTextureUri).toBeUndefined();
  });

  it('warns + skips when the source has no embedded image data', async () => {
    const result = await optimizeDocument(makeTexturedDoc(new Uint8Array(0), 'image/png'));
    expect(result.textures.size).toBe(0);
    expect(result.warnings.some((w) => w.code === 'texture.missing-image')).toBe(true);
  });

  it('does not leak host paths in warning messages', async () => {
    const result = await optimizeDocument(makeTexturedDoc(tinyPng(), 'image/x-targa'));
    for (const w of result.warnings) {
      expect(w.message).not.toMatch(/[A-Z]:\\/);
      expect(w.message).not.toMatch(/^\/(home|Users|var|tmp|opt)\//);
    }
  });

  it('round-trips through optimizeGlb (binary GLB)', async () => {
    const doc = makeTexturedDoc();
    const io = new NodeIO();
    const glb = await io.writeBinary(doc);
    const result = await optimizeGlb(glb);
    expect(result.textures.size).toBe(1);
    expect(result.manifest.stats.textureCount).toBe(1);
  });
});

describe('uploadScenePackage — texture upload path', () => {
  it('writes textures under <base>/textures/<id>.<ext> with their mime type', async () => {
    const optimized = await optimizeDocument(makeTexturedDoc());
    const writes: Array<{ key: string; contentType?: string; bytes: number }> = [];
    const storage: ScenePackageStorage = {
      async put(input) {
        writes.push({
          key: input.key,
          contentType: input.contentType,
          bytes: input.body.byteLength,
        });
      },
    };

    const result = await uploadScenePackage(storage, {
      basePath: 'projects/p1/versions/v1/scene',
      result: optimized,
    });

    const textureWrite = writes.find((w) => w.key.includes('/textures/'));
    expect(textureWrite).toBeDefined();
    expect(textureWrite!.key).toMatch(
      /^projects\/p1\/versions\/v1\/scene\/textures\/tex_\d+\.png$/,
    );
    expect(textureWrite!.contentType).toBe('image/png');
    expect(textureWrite!.bytes).toBeGreaterThan(0);

    // Manifest is uploaded last so the viewer never sees a half-published package.
    expect(writes[writes.length - 1]!.key.endsWith('/manifest.json')).toBe(true);

    // viewerAsset metadata reflects what was uploaded.
    const meta = buildViewerAssetMetadata(optimized.manifest, result);
    expect(meta.extractedTextures).toBe(1);
    expect(meta.skippedTextures).toBe(0);
  });

  it('viewerAsset metadata counts skipped textures via warnings', async () => {
    const optimized = await optimizeDocument(makeTexturedDoc(tinyPng(), 'image/x-targa'));
    const storage: ScenePackageStorage = {
      async put() {
        /* noop */
      },
    };
    const upload = await uploadScenePackage(storage, {
      basePath: 'p1/v1/scene',
      result: optimized,
    });
    const meta = buildViewerAssetMetadata(optimized.manifest, upload);
    expect(meta.extractedTextures).toBe(0);
    expect(meta.skippedTextures).toBeGreaterThan(0);
  });
});
