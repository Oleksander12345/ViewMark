/**
 * STREAMING optimizer — builds a ViewMark Scene Package from a GLB **on disk**
 * without ever holding the whole scene in RAM. Two passes over the file:
 *
 *   Pass A (cheap): parse the JSON chunk, walk nodes for world matrices, and
 *     record one lightweight descriptor per primitive (byte ranges + counts +
 *     approximate world bounds from the POSITION accessor's min/max). No
 *     geometry is read. Scene bounds + Morton order come from these.
 *
 *   Pass B (bounded): for each material group, in Morton order, fill a bucket up
 *     to MAX_MERGED_VERTICES by reading each primitive's POSITION / indices /
 *     UV slice from the file just-in-time, transform to world, merge, encode,
 *     and emit the chunk — then drop the bucket. Working set ≈ one bucket
 *     (~few MB) regardless of scene size.
 *
 * This removes the two largest RAM terms of the buffered path (the gltf-
 * transform Document and the all-primitives `collected[]`), so peak RSS stays
 * roughly flat with scene size instead of ~5–6× input.
 *
 * Coverage (v1): tightly-packed, uncompressed, non-sparse float32 geometry from
 * the GLB-embedded buffer. Anything else (meshopt/draco compression, sparse,
 * interleaved, quantized positions, instancing) throws
 * {@link StreamingUnsupportedError} so the caller falls back to the buffered
 * path — correctness over coverage.
 *
 * v1 deliberately defers: GPU instancing (→ fallback) and adaptive decimation
 * (→ none; rely on per-chunk LOD). A scene over the triangle budget gets a
 * warning. Both are v2.
 */
import { open } from 'node:fs/promises';

import {
  CURRENT_MANIFEST_VERSION,
  OBJECTS_SIDECAR_FILENAME,
  computeBoundsFromPositions,
  encodeChunk,
  unionBounds,
  type Bounds,
  type ChunkRef,
  type Material as VmMaterial,
  type SceneManifest,
  type SceneObject,
} from '@viewmark/scene';

import {
  openGlb,
  listMeshInstances,
  isStreamablePrimitive,
  positionCount,
  positionMinMax,
  readPositions,
  readIndices,
  readUVs,
  type GlbView,
  type GltfJson,
} from './glb-reader';
import {
  DEFAULT_DECIMATION_TARGET,
  MAX_MERGED_VERTICES,
  buildLodIndices,
  mergeBucket,
  mortonSortByCenter,
  resolveLodConfig,
  transformPositions,
  type MergeablePrim,
  type OptimizeOptions,
  type OptimizeResult,
  type OptimizerWarning,
} from './optimize';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Thrown when the streaming reader can't handle a GLB; caller falls back. */
export class StreamingUnsupportedError extends Error {
  constructor(reason: string) {
    super(`Streaming optimize unsupported: ${reason}`);
    this.name = 'StreamingUnsupportedError';
  }
}

const SUPPORTED_MIME: Record<string, { mime: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string }> = {
  'image/png': { mime: 'image/png', ext: 'png' },
  'image/jpeg': { mime: 'image/jpeg', ext: 'jpg' },
  'image/webp': { mime: 'image/webp', ext: 'webp' },
};

/** Lightweight per-primitive record built in Pass A — no geometry. */
type PrimDesc = {
  prim: any;
  worldMatrix: number[];
  materialId: string;
  meshName?: string;
  nodeName?: string;
  vertexCount: number;
  triangleCount: number;
  /** Approximate world bounds (corner-transform of local min/max) — Morton only. */
  bounds: Bounds;
};

export async function optimizeGlbFileStreaming(
  filePath: string,
  options: OptimizeOptions = {},
): Promise<OptimizeResult> {
  if (options.instance === true) {
    throw new StreamingUnsupportedError('instancing (use the buffered path)');
  }

  const fd = await open(filePath, 'r');
  try {
    const view = await openGlb(fd);
    const json = view.json;
    const warnings: OptimizerWarning[] = [];

    if (json.animations?.length) {
      warnings.push({ code: 'animation.unsupported', message: `${json.animations.length} animation(s) dropped — v1 viewer is static.` });
    }
    if (json.skins?.length) {
      warnings.push({ code: 'skinning.unsupported', message: `${json.skins.length} skin(s) dropped — v1 viewer has no skeleton support.` });
    }

    // ── Material + texture registry (from JSON; texture bytes read via fd) ──
    const { materials, materialIdByIndex, textures } = await buildRegistry(fd, view, warnings);
    const defaultMaterialId = 'mat_default';

    // ── Pass A — descriptors (no geometry) ─────────────────────────────────
    const descs: PrimDesc[] = [];
    for (const inst of listMeshInstances(json)) {
      const mesh = json.meshes?.[inst.meshIndex];
      if (!mesh) continue;
      for (const prim of mesh.primitives ?? []) {
        if (prim.attributes?.POSITION == null) {
          warnings.push({ code: 'geometry.skipped', message: 'Primitive without POSITION attribute skipped.' });
          continue;
        }
        if (!isStreamablePrimitive(json, prim)) {
          throw new StreamingUnsupportedError('compressed/sparse/interleaved/external geometry');
        }
        const vertexCount = positionCount(json, prim);
        if (vertexCount === 0) {
          warnings.push({ code: 'geometry.skipped', message: 'Empty primitive skipped.' });
          continue;
        }
        const idxCount =
          prim.indices != null ? json.accessors[prim.indices].count : vertexCount;
        const mm = positionMinMax(json, prim);
        const worldBounds = mm
          ? worldBoundsFromLocalMinMax(mm.min, mm.max, inst.worldMatrix)
          : computeBoundsFromPositions(transformPositions(await readPositions(fd, view, prim), inst.worldMatrix));
        const materialId =
          prim.material != null ? materialIdByIndex.get(prim.material) ?? defaultMaterialId : defaultMaterialId;
        descs.push({
          prim,
          worldMatrix: inst.worldMatrix,
          materialId,
          meshName: mesh.name || undefined,
          nodeName: inst.nodeName || undefined,
          vertexCount,
          triangleCount: Math.floor(idxCount / 3),
          bounds: worldBounds,
        });
      }
    }

    const totalTriangles = descs.reduce((s, d) => s + d.triangleCount, 0);
    if (options.decimate !== false && totalTriangles > (options.decimate?.targetTriangles ?? DEFAULT_DECIMATION_TARGET)) {
      warnings.push({
        code: 'decimation.skipped-streaming',
        message: `Streaming path does not decimate (${totalTriangles.toLocaleString('en-US')} triangles) — relying on per-chunk LOD. Use the buffered path for global decimation.`,
      });
    }

    const lodConfig = resolveLodConfig(options.lod);
    if (lodConfig) {
      const { MeshoptSimplifier } = await import('meshoptimizer');
      await MeshoptSimplifier.ready;
    }

    const sceneBounds = descs.length ? unionBounds(descs.map((d) => d.bounds)) : unionBounds([]);

    // ── Pass B — bucket per material in Morton order, read geometry JIT ─────
    const chunks = new Map<string, Uint8Array>();
    const chunkRefs: ChunkRef[] = [];
    const objects: SceneObject[] = [];
    const stats = { meshCount: 0, vertexCount: 0, triangleCount: 0 };
    let nextChunkIdx = 0;
    let nextObjectIdx = 0;

    const groups = new Map<string, PrimDesc[]>();
    for (const d of descs) {
      const g = groups.get(d.materialId);
      if (g) g.push(d);
      else groups.set(d.materialId, [d]);
    }

    const flush = async (bucket: PrimDesc[], materialId: string): Promise<void> => {
      if (bucket.length === 0) return;
      // Read geometry for this bucket only (then it's dropped).
      const merged: MergeablePrim[] = [];
      const perPrimBounds: Bounds[] = [];
      for (const d of bucket) {
        const positions = transformPositions(await readPositions(fd, view, d.prim), d.worldMatrix);
        const indices = await readIndices(fd, view, d.prim, d.vertexCount);
        const rawUvs = await readUVs(fd, view, d.prim);
        const uvs = rawUvs && rawUvs.length === d.vertexCount * 2 ? rawUvs : null;
        merged.push({ positions, uvs, indices, vertexCount: d.vertexCount });
        perPrimBounds.push(computeBoundsFromPositions(positions));
      }
      const m = mergeBucket(merged);
      const id = `chunk_${String(nextChunkIdx++).padStart(5, '0')}`;
      const encoded = encodeChunk({
        positions: m.positions,
        normals: null,
        uvs: m.uvs,
        indices: m.indices,
        quantize: true,
        lodIndices: lodConfig ? buildLodIndices(m.positions, m.indices, lodConfig) : undefined,
      });
      // Stream the chunk straight to the caller's sink when provided so the
      // output set never accumulates in RAM (flat peak); otherwise retain it.
      if (options.onChunk) await options.onChunk(id, encoded);
      else chunks.set(id, encoded);
      chunkRefs.push({
        id,
        uri: `chunks/${id}.bin`,
        bounds: m.bounds,
        vertexCount: m.vertexCount,
        triangleCount: m.triangleCount,
        materialId,
      });
      bucket.forEach((d, i) => {
        objects.push({
          id: `obj_${nextObjectIdx++}`,
          ...(d.nodeName ? { name: d.nodeName } : {}),
          chunkId: id,
          ...(d.meshName ? { meshName: d.meshName } : {}),
          bounds: perPrimBounds[i]!,
        });
        stats.meshCount += 1;
        stats.vertexCount += d.vertexCount;
        stats.triangleCount += d.triangleCount;
      });
    };

    for (const [materialId, groupDescs] of groups) {
      mortonSortByCenter(groupDescs, sceneBounds);
      let bucket: PrimDesc[] = [];
      let bucketVerts = 0;
      for (const d of groupDescs) {
        if (bucketVerts > 0 && bucketVerts + d.vertexCount > MAX_MERGED_VERTICES) {
          await flush(bucket, materialId);
          bucket = [];
          bucketVerts = 0;
        }
        bucket.push(d);
        bucketVerts += d.vertexCount;
      }
      await flush(bucket, materialId);
    }

    const bounds = chunkRefs.length > 0 ? unionBounds(chunkRefs.map((c) => c.bounds)) : unionBounds([]);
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
  } finally {
    await fd.close();
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Transform the 8 corners of a local AABB by `m` and bound the result. */
function worldBoundsFromLocalMinMax(min: number[], max: number[], m: number[]): Bounds {
  const corners = new Float32Array(8 * 3);
  let k = 0;
  for (let cx = 0; cx < 2; cx++) {
    for (let cy = 0; cy < 2; cy++) {
      for (let cz = 0; cz < 2; cz++) {
        corners[k++] = cx ? max[0]! : min[0]!;
        corners[k++] = cy ? max[1]! : min[1]!;
        corners[k++] = cz ? max[2]! : min[2]!;
      }
    }
  }
  return computeBoundsFromPositions(transformPositions(corners, m));
}

async function buildRegistry(
  fd: Awaited<ReturnType<typeof open>>,
  view: GlbView,
  warnings: OptimizerWarning[],
): Promise<{
  materials: VmMaterial[];
  materialIdByIndex: Map<number, string>;
  textures: Map<string, { id: string; bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string }>;
}> {
  const json: GltfJson = view.json;
  const materials: VmMaterial[] = [{ id: 'mat_default', baseColorFactor: [0.8, 0.8, 0.8, 1] }];
  const materialIdByIndex = new Map<number, string>();
  const textures = new Map<string, { id: string; bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string }>();
  const textureByImage = new Map<number, { id: string; ext: string }>();
  let nextTexIdx = 0;

  const extractTexture = async (imageIdx: number, label: string): Promise<{ id: string; ext: string } | null> => {
    const cached = textureByImage.get(imageIdx);
    if (cached) return cached;
    const image = json.images?.[imageIdx];
    if (!image) return null;
    const support = SUPPORTED_MIME[image.mimeType];
    if (!support) {
      warnings.push({ code: 'texture.unsupported-mime', message: `Material "${label}" base-color texture skipped: unsupported MIME "${image.mimeType || 'unknown'}".` });
      return null;
    }
    if (image.bufferView == null) {
      warnings.push({ code: 'texture.missing-image', message: `Material "${label}" base-color texture had no embedded image data.` });
      return null;
    }
    const bv = json.bufferViews[image.bufferView];
    const start = view.binOffset + (bv.byteOffset ?? 0);
    const buf = Buffer.allocUnsafe(bv.byteLength);
    await fd.read(buf, 0, bv.byteLength, start);
    const id = `tex_${String(nextTexIdx++).padStart(5, '0')}`;
    const record = { id, bytes: new Uint8Array(buf), mimeType: support.mime, ext: support.ext };
    textures.set(id, record);
    const ref = { id, ext: support.ext };
    textureByImage.set(imageIdx, ref);
    return ref;
  };

  const list = json.materials ?? [];
  for (let i = 0; i < list.length; i++) {
    const gMat = list[i];
    const id = `mat_${i}`;
    materialIdByIndex.set(i, id);
    const label = gMat.name || id;
    const pbr = gMat.pbrMetallicRoughness ?? {};
    const bc = pbr.baseColorFactor as number[] | undefined;
    const baseColorFactor: VmMaterial['baseColorFactor'] = bc ? [bc[0]!, bc[1]!, bc[2]!, bc[3]!] : undefined;

    let textureFields = {};
    const bct = pbr.baseColorTexture;
    if (bct?.index != null) {
      const tex = json.textures?.[bct.index];
      if (tex?.source != null) {
        const extracted = await extractTexture(tex.source, label);
        if (extracted) {
          textureFields = {
            baseColorTextureUri: `textures/${extracted.id}.${extracted.ext}`,
            baseColorTextureMimeType: SUPPORTED_MIME[json.images[tex.source].mimeType]!.mime,
            baseColorTextureColorSpace: 'srgb',
          };
        }
      }
    }
    materials.push({ id, name: gMat.name || undefined, ...(baseColorFactor ? { baseColorFactor } : {}), ...textureFields });
  }

  return { materials, materialIdByIndex, textures };
}
