/**
 * Merge several {@link OptimizeResult} scene packages into one.
 *
 * Used by the split-export path: a heavy `.max` is exported by 3ds Max as
 * several smaller GLBs (to bound 3ds Max's peak RAM), each optimized
 * independently (bounded RAM on our side too), then their packages are merged
 * into the single package the viewer expects. The result is the UNION of the
 * parts — chunks are renumbered, but never re-bucketed — so it is not identical
 * to optimizing one combined GLB (chunking is per-part), just equivalent in
 * geometry, objects, and stats.
 *
 * Materials and textures are de-duplicated by content (shared materials get
 * re-extracted in every part that references them), so the merged package
 * doesn't store the same texture N times.
 */
import { createHash } from 'node:crypto';

import {
  CURRENT_MANIFEST_VERSION,
  OBJECTS_SIDECAR_FILENAME,
  unionBounds,
  type ChunkRef,
  type Material as VmMaterial,
  type SceneManifest,
  type SceneObject,
} from '@viewmark/scene';

import type { ExtractedTexture, OptimizeResult, OptimizerWarning } from './optimize';

/** Stable content key for a texture (dedup identical image bytes). */
export function textureKey(t: ExtractedTexture): string {
  return createHash('sha1').update(t.bytes).digest('hex');
}

/** Stable content key for a material (everything but its id, texture by global uri). */
export function materialKey(m: VmMaterial): string {
  return JSON.stringify({
    name: m.name ?? null,
    baseColorFactor: m.baseColorFactor ?? null,
    doubleSided: m.doubleSided ?? false,
    baseColorTextureUri: m.baseColorTextureUri ?? null,
    baseColorTextureMimeType: m.baseColorTextureMimeType ?? null,
    baseColorTextureColorSpace: m.baseColorTextureColorSpace ?? null,
  });
}

/**
 * Merge `parts` (in order) into one package. Empty input yields an empty
 * package. A single part is returned re-indexed (cheap, keeps ids canonical).
 */
export function mergeScenePackages(
  parts: readonly OptimizeResult[],
  options: { generatedAt?: Date; generator?: string; units?: SceneManifest['units'] } = {},
): OptimizeResult {
  const textures = new Map<string, ExtractedTexture>();
  const materials: VmMaterial[] = [];
  const chunks = new Map<string, Uint8Array>();
  const chunkRefs: ChunkRef[] = [];
  const objects: SceneObject[] = [];
  const warnings: OptimizerWarning[] = [];

  // Global dedup tables.
  const textureByContent = new Map<string, string>(); // contentHash → global texId
  const materialByContent = new Map<string, string>(); // contentKey → global matId
  let nextTexIdx = 0;
  let nextMatIdx = 0;
  let nextChunkIdx = 0;
  let nextObjectIdx = 0;
  const stats = { meshCount: 0, vertexCount: 0, triangleCount: 0 };

  for (const part of parts) {
    // 1. Textures — dedup by bytes; build this part's oldUri → newUri map.
    const texUriRemap = new Map<string, string>();
    for (const [oldId, tex] of part.textures) {
      const key = textureKey(tex);
      let globalId = textureByContent.get(key);
      if (!globalId) {
        globalId = `tex_${String(nextTexIdx++).padStart(5, '0')}`;
        textureByContent.set(key, globalId);
        textures.set(globalId, { ...tex, id: globalId });
      }
      texUriRemap.set(`textures/${oldId}.${tex.ext}`, `textures/${globalId}.${tex.ext}`);
    }

    // 2. Materials — remap their texture uri, then dedup by content.
    const matIdRemap = new Map<string, string>();
    for (const m of part.manifest.materials) {
      const remapped: VmMaterial = {
        ...m,
        ...(m.baseColorTextureUri
          ? { baseColorTextureUri: texUriRemap.get(m.baseColorTextureUri) ?? m.baseColorTextureUri }
          : {}),
      };
      const key = materialKey(remapped);
      let globalId = materialByContent.get(key);
      if (!globalId) {
        // Preserve the canonical default-material id so it dedups across parts.
        globalId = m.id === 'mat_default' ? 'mat_default' : `mat_${nextMatIdx++}`;
        materialByContent.set(key, globalId);
        materials.push({ ...remapped, id: globalId });
      }
      matIdRemap.set(m.id, globalId);
    }

    // 3. Chunks — renumber globally, remap material id + uri + bytes key.
    const chunkIdRemap = new Map<string, string>();
    for (const ref of part.manifest.chunks) {
      const globalId = `chunk_${String(nextChunkIdx++).padStart(5, '0')}`;
      chunkIdRemap.set(ref.id, globalId);
      const bytes = part.chunks.get(ref.id);
      if (bytes) chunks.set(globalId, bytes);
      chunkRefs.push({
        ...ref,
        id: globalId,
        uri: `chunks/${globalId}.bin`,
        ...(ref.materialId ? { materialId: matIdRemap.get(ref.materialId) ?? ref.materialId } : {}),
      });
    }

    // 4. Objects — renumber globally, remap chunk id.
    for (const o of part.objects) {
      objects.push({
        ...o,
        id: `obj_${String(nextObjectIdx++).padStart(5, '0')}`,
        chunkId: chunkIdRemap.get(o.chunkId) ?? o.chunkId,
      });
    }

    // 5. Stats + warnings.
    stats.meshCount += part.manifest.stats.meshCount;
    stats.vertexCount += part.manifest.stats.vertexCount;
    stats.triangleCount += part.manifest.stats.triangleCount;
    for (const w of part.warnings) warnings.push(w);
  }

  const bounds =
    chunkRefs.length > 0 ? unionBounds(chunkRefs.map((c) => c.bounds)) : unionBounds([]);

  const manifest: SceneManifest = {
    version: CURRENT_MANIFEST_VERSION,
    generator: options.generator ?? '@viewmark/scene-optimizer@0.1.0',
    generatedAt: (options.generatedAt ?? new Date()).toISOString(),
    units: options.units ?? 'unknown',
    bounds,
    stats: {
      objectCount: objects.length,
      meshCount: stats.meshCount,
      materialCount: materials.length,
      textureCount: textures.size,
      vertexCount: stats.vertexCount,
      triangleCount: stats.triangleCount,
    },
    warnings,
    materials,
    chunks: chunkRefs,
    objectsUri: OBJECTS_SIDECAR_FILENAME,
    objects: [],
  };

  return { manifest, chunks, textures, objects, warnings };
}
