/**
 * Browser-side texture loader. Fetches an image URL, decodes via
 * `createImageBitmap`, and writes it into a `GPUTexture` (sRGB view by
 * default — base-colour textures are sRGB-encoded per glTF spec).
 *
 * Pure-ish: the only browser API surface is `fetch` + `createImageBitmap`
 * + the WebGPU device. No DOM. Errors never throw out of the loader —
 * they resolve as `{ ok: false }` so the renderer can swap in the dummy
 * texture and surface a warning in the dev overlay.
 */

import type { Material } from '@viewmark/scene';

export type LoadedTexture = {
  ok: true;
  texture: GPUTexture;
  width: number;
  height: number;
  format: GPUTextureFormat;
};

export type TextureLoadResult =
  | LoadedTexture
  | { ok: false; reason: string };

/**
 * Pick the texture format from the manifest's colour space hint.
 * `srgb` → `rgba8unorm-srgb` so the sampler returns linear colours and
 * the shader sees properly decoded base colour. `linear` falls back to
 * `rgba8unorm` (for future normal / metalness maps).
 */
export function resolveTextureFormat(
  colorSpace: Material['baseColorTextureColorSpace'],
): GPUTextureFormat {
  return colorSpace === 'linear' ? 'rgba8unorm' : 'rgba8unorm-srgb';
}

export async function loadTexture(
  device: GPUDevice,
  url: string,
  format: GPUTextureFormat,
  signal?: AbortSignal,
): Promise<TextureLoadResult> {
  let blob: Blob;
  try {
    const resp = await fetch(url, { signal });
    if (!resp.ok) {
      return { ok: false, reason: `HTTP ${resp.status} ${resp.statusText}` };
    }
    blob = await resp.blob();
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }

  let bitmap: ImageBitmap;
  try {
    // `colorSpaceConversion: 'none'` keeps sRGB-encoded bytes untouched;
    // the sRGB texture view does the decode at sample time.
    bitmap = await createImageBitmap(blob, {
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    });
  } catch (err) {
    return { ok: false, reason: `decode: ${err instanceof Error ? err.message : String(err)}` };
  }

  try {
    const texture = device.createTexture({
      size: { width: bitmap.width, height: bitmap.height, depthOrArrayLayers: 1 },
      format,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture(
      { source: bitmap, flipY: false },
      { texture },
      { width: bitmap.width, height: bitmap.height, depthOrArrayLayers: 1 },
    );
    return { ok: true, texture, width: bitmap.width, height: bitmap.height, format };
  } finally {
    bitmap.close();
  }
}

/**
 * Create a 1×1 white texture used by every material that has no
 * baseColorTexture. Keeps the material bind-group layout uniform so the
 * pipeline doesn't have to be swapped at draw time.
 */
export function createDummyWhiteTexture(device: GPUDevice): GPUTexture {
  const texture = device.createTexture({
    size: { width: 1, height: 1, depthOrArrayLayers: 1 },
    format: 'rgba8unorm-srgb',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const white = new Uint8Array([255, 255, 255, 255]);
  device.queue.writeTexture({ texture }, white, { bytesPerRow: 4 }, { width: 1, height: 1 });
  return texture;
}

/** Repeat-by-default makes the typical tiling brick / wood texture look right. */
export function createBaseColorSampler(device: GPUDevice): GPUSampler {
  return device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    addressModeW: 'repeat',
  });
}
