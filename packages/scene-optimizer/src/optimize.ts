import { createHash } from 'node:crypto';

import {
  type Material as GltfMaterial,
  type Node,
  type Primitive,
  type Texture as GltfTexture,
} from '@gltf-transform/core';
import { simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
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
import type {
  OptimizerFallbackEvent,
  ProcessingPlan,
  SceneMetadataFacts,
} from '@viewmark/shared';

import { createGlbReadIO } from './glb-io';

/**
 * GLB → ViewMark Scene Package — v1.
 *
 * Primitives sharing a material are **merged** into a small number of
 * large chunks instead of one-chunk-per-primitive. A scene with 12k
 * spheres across 5 materials becomes ~5–10 chunks rather than 12k — which
 * collapses both the HTTP request count (one fetch per chunk) and the
 * per-frame draw-call count (one draw per chunk) by three orders of
 * magnitude. See {@link MAX_MERGED_VERTICES} for the per-chunk cap that
 * splits very large materials so a single GPU buffer stays bounded.
 *
 * Node transforms are baked into positions so the viewer uploads each
 * chunk straight to a vertex buffer with an identity model matrix. Each
 * source mesh still becomes a `SceneObject` (carrying its own bounds +
 * name) pointing at the merged chunk, so picking, comments, and per-mesh
 * QA issues keep mesh-level granularity.
 *
 * Normals are intentionally dropped: the viewer's shader derives a flat
 * per-triangle normal from screen-space derivatives and never binds a
 * NORMAL vertex buffer, so shipping normals was ~⅓ of every chunk's bytes
 * for zero rendering effect.
 *
 * v2 will introduce instancing + shared chunks.
 *
 * Texture support (v1):
 *   - `pbrMetallicRoughness.baseColorTexture` only.
 *   - Supported MIME: image/png, image/jpeg, image/webp.
 *   - Image bytes are extracted from the glTF buffer and surfaced via
 *     `OptimizeResult.textures` so the worker can upload them next to
 *     the chunks. The manifest carries the basename URI only — no
 *     filesystem paths ever cross the package boundary.
 *
 * Unsupported (recorded as warnings, never crashes):
 *   - Animations / skinning / morph targets
 *   - V-Ray / Corona / KHR_materials_* extensions beyond pbrMetallicRoughness
 *   - Normal / metal-roughness / emissive textures (v1.2)
 *   - KTX2 / Basis Universal (M11 in the renderer roadmap)
 *
 * Failure mode: a primitive without POSITION is skipped with a
 * `geometry.skipped` warning; a missing or unsupported texture image is
 * skipped with a `texture.*` warning. The package still builds.
 */

export type OptimizerWarning = { code: string; message: string };

/** Supported texture MIME types in v1. Matches the manifest schema. */
type SupportedMime = 'image/png' | 'image/jpeg' | 'image/webp';

const SUPPORTED_MIME: Record<string, { mime: SupportedMime; ext: string }> = {
  'image/png': { mime: 'image/png', ext: 'png' },
  'image/jpeg': { mime: 'image/jpeg', ext: 'jpg' },
  'image/webp': { mime: 'image/webp', ext: 'webp' },
};

/**
 * A texture extracted from the source glTF. The optimizer hands these
 * back to the caller (`uploadScenePackage`) which writes them under
 * `<base>/textures/<id>.<ext>`. The manifest carries the basename only —
 * never an absolute / host path — so the public viewer payload can
 * never leak server filesystem details.
 */
export type ExtractedTexture = {
  id: string;
  bytes: Uint8Array;
  mimeType: SupportedMime;
  ext: string;
};

export type OptimizeOptions = {
  /** Stamped onto the manifest's `generatedAt`. Defaults to now. */
  generatedAt?: Date;
  /** Stamped onto the manifest's `generator` for traceability. */
  generator?: string;
  /** Scene unit hint — best-effort, currently always 'unknown' for GLB. */
  units?: 'meters' | 'centimeters' | 'unknown';
  /**
   * Adaptive triangle decimation (meshopt). Reduces geometry only when a
   * scene's triangle count exceeds the budget, so light scenes pass
   * through untouched while a 11M-triangle stress scene is brought down to
   * an interactive level. Pass `false` to disable. Defaults to enabled.
   */
  decimate?:
    | false
    | {
        /** Skip decimation below this total. Default 2,000,000. */
        targetTriangles?: number;
        /** Max relative geometric error meshopt may introduce (0–1). Default 0.05. */
        error?: number;
      };
  /**
   * GPU instancing (opt-in, default off). When enabled, primitives sharing
   * byte-identical LOCAL geometry under the same material are collapsed into a
   * single instanced chunk: the geometry is stored once in local space plus a
   * per-instance world-matrix list, instead of baking N world-space copies.
   * Groups below {@link INSTANCE_GROUP_MIN} fall back to the merge path.
   *
   * Off by default so existing viewers (which don't yet read the INSTANCED
   * flag) keep working until the renderer supports it. A probe on the 300 MB
   * stress scene found 12k spheres collapse to 25 local geometries.
   */
  instance?: boolean;
  /**
   * Generate coarser LOD index buffers per chunk (opt-in, default off). The
   * viewer picks a level by an object's screen-space size, cutting the
   * triangles a weak GPU rasterises for distant geometry. Each level reuses the
   * chunk's positions — only the index buffer shrinks (meshopt simplify).
   *
   * `true` uses the defaults below; pass an object to tune.
   */
  lod?:
    | boolean
    | {
        /** Target index-count ratios for the extra levels. Default [0.4, 0.12]. */
        ratios?: number[];
        /** Max relative geometric error per level (0–1). Default 0.2. */
        error?: number;
        /** Skip LOD generation below this base triangle count. Default 64. */
        minTriangles?: number;
      };
  /**
   * Use the streaming (mesh-by-mesh, read-from-disk) collector instead of
   * expanding the whole GLB into a gltf-transform Document. Caps peak RAM at
   * roughly one merge bucket regardless of scene size — the lever for 2–5 GB
   * scenes. Only affects {@link optimizeGlbFile} (it needs a file path). Falls
   * back to the buffered path for geometry the streaming reader can't handle
   * (compressed / sparse / interleaved / instancing). Default off.
   */
  streaming?: boolean;
  /**
   * Streaming-only chunk sink. When set, the streaming collector hands each
   * encoded chunk to this callback (e.g. gzip + upload) and does NOT retain it
   * in {@link OptimizeResult.chunks} — so peak RAM stays flat with scene size
   * instead of accumulating the whole output set. The chunk's `ChunkRef` is
   * still recorded in the manifest. Ignored by the buffered path (which
   * accumulates as before) and by the merge path (chunk ids are renumbered at
   * merge, so chunks must be held). Receives the raw encoded bytes.
   */
  onChunk?: (id: string, bytes: Uint8Array) => void | Promise<void>;
  processingPlan?: ProcessingPlan;
  metadataFacts?: SceneMetadataFacts;
  onFallbackEvent?: (event: OptimizerFallbackEvent) => void;
  modelVersionId?: string;
  jobId?: string;
  attempt?: number;
};

/** Minimum identical-geometry copies before a group is worth instancing. */
export const INSTANCE_GROUP_MIN = 8;

/** Shared empty array for the non-instancing path (localPositions unused there). */
const EMPTY_F32 = new Float32Array(0);

/** Resolved LOD generation config. */
export type LodConfig = { ratios: number[]; error: number; minIndexCount: number };

export function resolveLodConfig(opt: OptimizeOptions['lod']): LodConfig | null {
  if (!opt) return null;
  const o = opt === true ? {} : opt;
  return {
    ratios: o.ratios ?? [0.4, 0.12],
    error: o.error ?? 0.2,
    minIndexCount: Math.max(3, (o.minTriangles ?? 64) * 3),
  };
}

/**
 * Build coarser LOD index buffers for one geometry via meshopt simplify. Each
 * level indexes the SAME positions; only the index buffer shrinks. Requires
 * `MeshoptSimplifier.ready` to have resolved. Returns [] when the geometry is
 * too small or cannot be simplified further.
 */
export function buildLodIndices(
  positions: Float32Array,
  indices: Uint32Array,
  cfg: LodConfig,
): Uint32Array[] {
  if (indices.length < cfg.minIndexCount) return [];
  const out: Uint32Array[] = [];
  let prevLen = indices.length;
  for (const ratio of cfg.ratios) {
    const target = Math.max(3, Math.floor((indices.length * ratio) / 3) * 3);
    if (target >= prevLen) continue;
    const [lod] = MeshoptSimplifier.simplify(indices, positions, 3, target, cfg.error);
    if (lod.length >= 3 && lod.length < prevLen) {
      out.push(lod);
      prevLen = lod.length;
    }
  }
  return out;
}

/** Default triangle budget above which adaptive decimation kicks in. */
export const DEFAULT_DECIMATION_TARGET = 2_000_000;
const MIN_DECIMATION_RATIO = 0.05;

export type OptimizeResult = {
  manifest: SceneManifest;
  /** key = chunkId (no extension). Caller writes to `chunks/<id>.bin`. */
  chunks: Map<string, Uint8Array>;
  /** key = textureId (no extension). Caller writes to `textures/<id>.<ext>`. */
  textures: Map<string, ExtractedTexture>;
  /**
   * The scene's object table. Split out of the manifest into its own sidecar
   * (`objects.json`) — the manifest only carries `objectsUri`. The caller
   * (persist) writes this to `<base>/objects.json`. ~99.9% of the old
   * manifest's bytes lived here.
   */
  objects: SceneObject[];
  /** Non-fatal warnings. Also embedded in `manifest.warnings`. */
  warnings: OptimizerWarning[];
};

/**
 * Top-level entry: read a GLB buffer, return an in-memory package.
 *
 * The caller is responsible for uploading the chunks + manifest to
 * storage. Splitting concerns this way lets unit tests run without a
 * storage backend.
 */
export async function optimizeGlb(
  buffer: Uint8Array,
  options: OptimizeOptions = {},
): Promise<OptimizeResult> {
  // createGlbReadIO registers the standard KHR/EXT extensions (so GLBs that use
  // them parse instead of throwing "Missing required extension") AND the meshopt
  // decoder (so EXT_meshopt_compression geometry decodes on read). We rebake the
  // geometry into our own chunk format, so the viewer never decodes meshopt.
  const io = await createGlbReadIO();
  const doc = await io.readBinary(buffer);
  return optimizeDocument(doc, options);
}

/**
 * Like {@link optimizeGlb} but reads the GLB **from a file on disk** instead of
 * an in-RAM buffer. Preferred for large scenes: the caller streams the asset to
 * a temp file (bounded RAM, no `Buffer.concat`), and gltf-transform's transient
 * read buffer is freed once parsing finishes — so during the heavy
 * `optimizeDocument` stage we no longer hold a separate full-GLB copy alive.
 * On a 262 MB scene this trims the global peak by the base-buffer term (~1×).
 */
export async function optimizeGlbFile(
  filePath: string,
  options: OptimizeOptions = {},
): Promise<OptimizeResult> {
  if (options.streaming) {
    // Dynamic import breaks the optimize ↔ optimize-streaming cycle (the
    // streaming module reuses merge/morton/lod helpers from here).
    const streaming = await import('./optimize-streaming');
    try {
      return await streaming.optimizeGlbFileStreaming(filePath, options);
    } catch (err) {
      if (!(err instanceof streaming.StreamingUnsupportedError)) throw err;
      const event = createBufferedFallbackEvent(options, err.message);
      options.onFallbackEvent?.(event);
      if (event.actionTaken !== 'continued_buffered') {
        throw new Error(`Buffered fallback blocked by processing policy: ${err.message}`);
      }
      // Geometry the streaming reader can't handle → buffered path below, but
      // now the fallback is visible to worker logs / runtime reports.
    }
  }
  const io = await createGlbReadIO();
  const doc = await io.read(filePath);
  return optimizeDocument(doc, options);
}

function createBufferedFallbackEvent(
  options: OptimizeOptions,
  fallbackReason: string,
): OptimizerFallbackEvent {
  const policy = options.processingPlan?.optimizerPolicy;
  const blocked = policy === 'disallow_buffered' || policy === 'require_streaming';
  const mem = process.memoryUsage();
  const estimatedBufferedBytes = options.metadataFacts?.source?.sizeBytes
    ? options.metadataFacts.source.sizeBytes * 6
    : options.metadataFacts?.geometry?.estimatedDecodedGeometryBytes;
  const memoryBudgetMb = options.processingPlan?.memoryBudgetMb;
  const overBudget =
    policy === 'allow_buffered_if_budget' &&
    estimatedBufferedBytes !== undefined &&
    memoryBudgetMb !== undefined &&
    estimatedBufferedBytes > memoryBudgetMb * 1024 * 1024;
  const actionTaken = blocked
    ? 'blocked_by_policy'
    : overBudget
      ? 'reroute_required'
      : 'continued_buffered';
  return {
    event: 'optimizer.buffered_fallback',
    severity: actionTaken === 'continued_buffered' ? 'warning' : 'error',
    ...(options.modelVersionId ? { modelVersionId: options.modelVersionId } : {}),
    ...(options.jobId ? { jobId: options.jobId } : {}),
    ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
    plannedOptimizerMode: options.streaming ? 'streaming' : 'unknown',
    actualOptimizerMode: 'buffered',
    fallbackExpected: false,
    fallbackReason,
    triggeringFeature: inferFallbackFeature(fallbackReason),
    fallbackType: actionTaken === 'blocked_by_policy'
      ? 'blocked_buffered_fallback'
      : 'unexpected_buffered_fallback',
    ...(policy ? { optimizerPolicy: policy } : {}),
    ...(estimatedBufferedBytes !== undefined ? { estimatedBufferedBytes } : {}),
    ...(memoryBudgetMb !== undefined ? { memoryBudgetMb } : {}),
    rssBeforeMb: bytesToMb(mem.rss),
    heapUsedMb: bytesToMb(mem.heapUsed),
    actionTaken,
    metadataEstimateConfidence: options.metadataFacts?.estimateConfidence,
    metadataRiskSignals: options.metadataFacts?.riskSignals,
  };
}

function inferFallbackFeature(reason: string): string | undefined {
  const lower = reason.toLowerCase();
  if (lower.includes('compressed')) return 'compressed_geometry';
  if (lower.includes('sparse')) return 'sparse_accessor';
  if (lower.includes('interleaved')) return 'interleaved_buffer_view';
  if (lower.includes('instancing')) return 'instancing';
  return undefined;
}

function bytesToMb(bytes: number): number {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

export async function optimizeDocument(
  doc: import('@gltf-transform/core').Document,
  options: OptimizeOptions = {},
): Promise<OptimizeResult> {
  const root = doc.getRoot();
  const warnings: OptimizerWarning[] = [];

  if (root.listAnimations().length > 0) {
    warnings.push({
      code: 'animation.unsupported',
      message: `${root.listAnimations().length} animation(s) dropped — v1 viewer is static.`,
    });
  }
  if (root.listSkins().length > 0) {
    warnings.push({
      code: 'skinning.unsupported',
      message: `${root.listSkins().length} skin(s) dropped — v1 viewer has no skeleton support.`,
    });
  }

  // ── Adaptive decimation ────────────────────────────────────────────────
  // Only heavy scenes are touched: we derive a ratio toward a triangle
  // budget and let meshopt's error bound stop it from distorting shapes.
  // The transform mutates `doc` in place, so the geometry collected below
  // is already simplified.
  let decimation: { fromTriangles: number; toTriangles: number; ratio: number } | null = null;
  if (options.decimate !== false) {
    const target = options.decimate?.targetTriangles ?? DEFAULT_DECIMATION_TARGET;
    const error = options.decimate?.error ?? 0.05;
    const totalTriangles = countDocumentTriangles(root);
    if (totalTriangles > target) {
      const ratio = Math.max(MIN_DECIMATION_RATIO, target / totalTriangles);
      try {
        await MeshoptSimplifier.ready;
        await doc.transform(
          weld(),
          simplify({ simplifier: MeshoptSimplifier, ratio, error }),
        );
        decimation = {
          fromTriangles: totalTriangles,
          toTriangles: countDocumentTriangles(root),
          ratio,
        };
      } catch (err) {
        warnings.push({
          code: 'decimation.failed',
          message: `Decimation skipped: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }

  // ── Texture registry ───────────────────────────────────────────────────
  // Each unique glTF Texture object gets one ViewMark texture id `tex_<n>`.
  // We extract on first reference from a material rather than walking
  // `root.listTextures()` so we only pay for textures actually rendered.
  const textureIndex = new Map<GltfTexture, ExtractedTexture>();
  const textures = new Map<string, ExtractedTexture>();
  let nextTextureIdx = 0;

  function ensureTextureExtracted(
    tex: GltfTexture,
    materialLabel: string,
  ): ExtractedTexture | null {
    const cached = textureIndex.get(tex);
    if (cached) return cached;
    const mime = tex.getMimeType();
    const support = SUPPORTED_MIME[mime];
    if (!support) {
      warnings.push({
        code: 'texture.unsupported-mime',
        message: `Material "${materialLabel}" base-color texture skipped: unsupported MIME "${mime || 'unknown'}".`,
      });
      return null;
    }
    const image = tex.getImage();
    if (!image || image.byteLength === 0) {
      warnings.push({
        code: 'texture.missing-image',
        message: `Material "${materialLabel}" base-color texture had no embedded image data.`,
      });
      return null;
    }
    try {
      const id = `tex_${String(nextTextureIdx++).padStart(5, '0')}`;
      const record: ExtractedTexture = {
        id,
        // Copy out of the glTF buffer so the GC can reclaim the doc later.
        bytes: new Uint8Array(image),
        mimeType: support.mime,
        ext: support.ext,
      };
      textureIndex.set(tex, record);
      textures.set(id, record);
      return record;
    } catch (err) {
      warnings.push({
        code: 'texture.extract-failed',
        message: `Material "${materialLabel}" base-color texture skipped: ${err instanceof Error ? err.message : String(err)}`,
      });
      return null;
    }
  }

  // ── Material registry ──────────────────────────────────────────────────
  const materialIndex = new Map<GltfMaterial, string>();
  const materials: VmMaterial[] = [];
  let nextMaterialIdx = 0;
  const defaultMaterialId = 'mat_default';
  materials.push({ id: defaultMaterialId, baseColorFactor: [0.8, 0.8, 0.8, 1] });

  for (const gMat of root.listMaterials()) {
    const id = `mat_${nextMaterialIdx++}`;
    materialIndex.set(gMat, id);
    const label = gMat.getName() || id;

    const bcArr = gMat.getBaseColorFactor();
    const baseColorFactor: VmMaterial['baseColorFactor'] = bcArr
      ? [bcArr[0]!, bcArr[1]!, bcArr[2]!, bcArr[3]!]
      : undefined;

    let textureFields: Pick<
      VmMaterial,
      'baseColorTextureUri' | 'baseColorTextureMimeType' | 'baseColorTextureColorSpace'
    > = {};
    const baseColorTex = gMat.getBaseColorTexture();
    if (baseColorTex) {
      const extracted = ensureTextureExtracted(baseColorTex, label);
      if (extracted) {
        textureFields = {
          baseColorTextureUri: `textures/${extracted.id}.${extracted.ext}`,
          baseColorTextureMimeType: extracted.mimeType,
          // glTF's base-colour texture is sRGB by spec — recording it
          // here means the renderer can pick a matching texture view
          // format and avoid double-gamma issues.
          baseColorTextureColorSpace: 'srgb',
        };
      }
    }

    materials.push({
      id,
      name: gMat.getName() || undefined,
      ...(baseColorFactor ? { baseColorFactor } : {}),
      ...textureFields,
    });
  }

  // ── Geometry: collect primitives, then merge by material ───────────────
  // We collect transformed geometry first (one record per primitive) and
  // merge afterwards so the merge can group by material and bucket by a
  // vertex cap. Normals are never read — see the module docstring.
  const instance = options.instance === true;
  const collected: CollectedPrim[] = [];

  for (const scene of root.listScenes()) {
    for (const node of scene.listChildren()) {
      walkNode(node);
    }
  }

  function walkNode(node: Node): void {
    const mesh = node.getMesh();
    if (mesh) {
      const world = node.getWorldMatrix() as number[];
      const meshName = mesh.getName() || undefined;
      const nodeName = node.getName() || undefined;
      for (const primitive of mesh.listPrimitives()) {
        const prim = collectPrimitive(primitive, world, meshName, nodeName);
        if (prim) collected.push(prim);
      }
    }
    for (const child of node.listChildren()) {
      walkNode(child);
    }
  }

  function collectPrimitive(
    primitive: Primitive,
    world: number[],
    meshName: string | undefined,
    nodeName: string | undefined,
  ): CollectedPrim | null {
    const posAttr = primitive.getAttribute('POSITION');
    if (!posAttr) {
      warnings.push({
        code: 'geometry.skipped',
        message: 'Primitive without POSITION attribute skipped.',
      });
      return null;
    }
    // World positions feed bounds + the merge path. The instancing path also
    // needs the LOCAL (pre-transform) positions for dedup, so keep a separate
    // copy ONLY then — otherwise transform in place to avoid a second full copy
    // of every vertex (meaningful heap headroom on large scenes).
    const src = toFloat32(posAttr.getArray() as Float32Array);
    let localPositions: Float32Array;
    let positions: Float32Array;
    if (instance) {
      localPositions = src;
      positions = transformPositions(new Float32Array(src), world);
    } else {
      localPositions = EMPTY_F32;
      positions = transformPositions(src, world);
    }
    const vertexCount = positions.length / 3;
    if (vertexCount === 0) {
      warnings.push({ code: 'geometry.skipped', message: 'Empty primitive skipped.' });
      return null;
    }

    const uvAttr = primitive.getAttribute('TEXCOORD_0');
    const uvs = uvAttr ? toFloat32(uvAttr.getArray() as Float32Array) : null;

    // Normalise indices to uint32 so the merge can rebase them by a vertex
    // offset that may exceed 65535. Non-indexed primitives get a trivial
    // 0..n-1 index list, unifying the merge path.
    let indices: Uint32Array;
    const idxAccessor = primitive.getIndices();
    const raw = idxAccessor?.getArray();
    if (raw) {
      indices = raw instanceof Uint32Array ? new Uint32Array(raw) : new Uint32Array(raw);
    } else {
      indices = new Uint32Array(vertexCount);
      for (let i = 0; i < vertexCount; i++) indices[i] = i;
    }

    const materialId = primitive.getMaterial()
      ? materialIndex.get(primitive.getMaterial()!) ?? defaultMaterialId
      : defaultMaterialId;

    const finalUvs = uvs && uvs.length === vertexCount * 2 ? uvs : null;

    return {
      positions,
      localPositions,
      worldMatrix: world,
      geometryHash: instance ? hashGeometry(localPositions, indices, finalUvs) : '',
      uvs: finalUvs,
      indices,
      vertexCount,
      triangleCount: Math.floor(indices.length / 3),
      bounds: computeBoundsFromPositions(positions),
      materialId,
      meshName,
      nodeName,
    };
  }

  const lodConfig = resolveLodConfig(options.lod);
  // meshopt must be ready before buildMergedChunks (which calls simplify synchronously).
  if (lodConfig) await MeshoptSimplifier.ready;
  const { chunks, chunkRefs, objects, stats } = buildMergedChunks(collected, instance, lodConfig);

  if (decimation) {
    const pct = Math.round((1 - decimation.toTriangles / decimation.fromTriangles) * 100);
    warnings.push({
      code: 'geometry.decimated',
      message: `Decimated ${decimation.fromTriangles.toLocaleString('en-US')} → ${decimation.toTriangles.toLocaleString('en-US')} triangles (−${pct}%) to keep the scene interactive.`,
    });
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
    // Objects move to the `objects.json` sidecar; the manifest only points
    // at it. Keeping `objects` empty here is what shrinks the manifest from
    // megabytes to a few KB and removes the bulk of Zod validation time.
    objectsUri: OBJECTS_SIDECAR_FILENAME,
    objects: [],
  };

  return { manifest, chunks, textures, objects, warnings };
}

// ---------------------------------------------------------------------------
// Math helpers (small, local — the viewer keeps its own copies for browser code).
// ---------------------------------------------------------------------------

function toFloat32(input: Float32Array): Float32Array {
  return input instanceof Float32Array ? new Float32Array(input) : new Float32Array(input);
}

/**
 * sha1 over LOCAL positions + indices + UVs. Two primitives with the same hash
 * are byte-identical geometry (ignoring their world transform) and so can share
 * one instanced chunk. Index element width and UV presence are mixed in so a
 * u16-vs-u32 list, or geometry with vs without UVs, never collide.
 */
function hashGeometry(
  localPositions: Float32Array,
  indices: Uint32Array,
  uvs: Float32Array | null,
): string {
  const h = createHash('sha1');
  h.update(Buffer.from(localPositions.buffer, localPositions.byteOffset, localPositions.byteLength));
  h.update(Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength));
  if (uvs) h.update(Buffer.from(uvs.buffer, uvs.byteOffset, uvs.byteLength));
  else h.update(Buffer.from('no-uv'));
  return h.digest('hex');
}

export function transformPositions(positions: Float32Array, m: number[]): Float32Array {
  const out = positions;
  for (let i = 0; i < out.length; i += 3) {
    const x = out[i]!;
    const y = out[i + 1]!;
    const z = out[i + 2]!;
    out[i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    out[i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    out[i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  }
  return out;
}

/** Sum triangles across every mesh primitive in the document. */
function countDocumentTriangles(root: ReturnType<import('@gltf-transform/core').Document['getRoot']>): number {
  let total = 0;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const count = idx ? idx.getCount() : (prim.getAttribute('POSITION')?.getCount() ?? 0);
      total += Math.floor(count / 3);
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// Geometry merge (by material, with a per-chunk vertex cap)
// ---------------------------------------------------------------------------

/**
 * Upper bound on vertices per merged chunk. This balances two costs: too
 * large and every chunk's AABB spans the whole scene so frustum culling
 * can never prune anything; too small and we lose the draw-call savings
 * the merge exists for. 256k keeps each chunk a tight, Morton-sorted
 * spatial cluster (a designer zoomed into a corner culls the rest) while
 * still collapsing thousands of meshes into a few dozen chunks.
 */
export const MAX_MERGED_VERTICES = 256_000;

/** Transformed, normal-stripped geometry for one source primitive. */
type CollectedPrim = {
  /** World-space positions (transform baked) — used by the merge path + bounds. */
  positions: Float32Array;
  /** Local-space positions (pre-transform) — used by the instancing path. */
  localPositions: Float32Array;
  /** Column-major 4×4 node world matrix (this prim's instance transform). */
  worldMatrix: number[];
  /** sha1 of local positions + indices + UVs — the instancing dedup key. */
  geometryHash: string;
  uvs: Float32Array | null;
  /** uint32, primitive-local (rebased during merge). */
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
  bounds: Bounds;
  materialId: string;
  meshName?: string;
  nodeName?: string;
};

type MergedChunks = {
  chunks: Map<string, Uint8Array>;
  chunkRefs: ChunkRef[];
  objects: SceneObject[];
  stats: { meshCount: number; vertexCount: number; triangleCount: number };
};

function buildMergedChunks(
  prims: CollectedPrim[],
  instance: boolean,
  lod: LodConfig | null,
): MergedChunks {
  const chunks = new Map<string, Uint8Array>();
  const chunkRefs: ChunkRef[] = [];
  const objects: SceneObject[] = [];
  const stats = { meshCount: 0, vertexCount: 0, triangleCount: 0 };
  let nextChunkIdx = 0;
  let nextObjectIdx = 0;

  const pushObject = (p: CollectedPrim, chunkId: string): void => {
    objects.push({
      id: `obj_${nextObjectIdx++}`,
      ...(p.nodeName ? { name: p.nodeName } : {}),
      chunkId,
      ...(p.meshName ? { meshName: p.meshName } : {}),
      bounds: p.bounds,
    });
    stats.meshCount += 1;
    stats.vertexCount += p.vertexCount;
    stats.triangleCount += p.triangleCount;
  };

  // ── Instancing pass (opt-in) ─────────────────────────────────────────────
  // Collapse byte-identical local geometry under one material into a single
  // instanced chunk. Groups too small to be worth it fall through to merge.
  let mergeInput = prims;
  if (instance) {
    const byGeom = new Map<string, CollectedPrim[]>();
    for (const p of prims) {
      const key = `${p.materialId} ${p.geometryHash}`;
      const g = byGeom.get(key);
      if (g) g.push(p);
      else byGeom.set(key, [p]);
    }
    const rest: CollectedPrim[] = [];
    for (const group of byGeom.values()) {
      if (group.length < INSTANCE_GROUP_MIN) {
        rest.push(...group);
        continue;
      }
      // One instanced chunk: geometry stored once (local), N world matrices.
      const id = `chunk_${String(nextChunkIdx++).padStart(5, '0')}`;
      const rep = group[0]!;
      const instances = new Float32Array(group.length * 16);
      group.forEach((p, i) => instances.set(p.worldMatrix, i * 16));
      chunks.set(
        id,
        encodeChunk({
          positions: rep.localPositions,
          normals: null,
          uvs: rep.uvs,
          indices: rep.indices,
          quantize: true,
          instances,
          lodIndices: lod ? buildLodIndices(rep.localPositions, rep.indices, lod) : undefined,
        }),
      );
      chunkRefs.push({
        id,
        uri: `chunks/${id}.bin`,
        // World-space union over all instances so frustum culling still works.
        bounds: unionBounds(group.map((p) => p.bounds)),
        vertexCount: rep.vertexCount, // ONE stored copy
        triangleCount: rep.triangleCount, // ONE stored copy
        materialId: rep.materialId,
        instanceCount: group.length,
      });
      // One object per instance, in matrix order (the viewer maps a picked
      // instanceIndex back to the object by this same ordering).
      for (const p of group) pushObject(p, id);
    }
    mergeInput = rest;
  }

  // Group by material, preserving first-seen order for deterministic ids.
  const groups = new Map<string, CollectedPrim[]>();
  for (const p of mergeInput) {
    let g = groups.get(p.materialId);
    if (!g) {
      g = [];
      groups.set(p.materialId, g);
    }
    g.push(p);
  }

  const sceneBounds =
    mergeInput.length > 0 ? unionBounds(mergeInput.map((p) => p.bounds)) : unionBounds([]);

  const flushBucket = (bucket: CollectedPrim[], materialId: string): void => {
    if (bucket.length === 0) return;
    const id = `chunk_${String(nextChunkIdx++).padStart(5, '0')}`;
    const merged = mergeBucket(bucket);
    chunks.set(
      id,
      encodeChunk({
        positions: merged.positions,
        normals: null,
        uvs: merged.uvs,
        indices: merged.indices,
        // Quantise positions to int16 by default: ~50% fewer bytes per chunk.
        // Decode happens on the CPU in the loader (transparent to GPU path).
        quantize: true,
        lodIndices: lod ? buildLodIndices(merged.positions, merged.indices, lod) : undefined,
      }),
    );
    chunkRefs.push({
      id,
      uri: `chunks/${id}.bin`,
      bounds: merged.bounds,
      vertexCount: merged.vertexCount,
      triangleCount: merged.triangleCount,
      materialId,
    });
    for (const p of bucket) pushObject(p, id);
  };

  for (const [materialId, groupPrims] of groups) {
    mortonSortByCenter(groupPrims, sceneBounds);
    let bucket: CollectedPrim[] = [];
    let bucketVerts = 0;
    for (const p of groupPrims) {
      if (bucketVerts > 0 && bucketVerts + p.vertexCount > MAX_MERGED_VERTICES) {
        flushBucket(bucket, materialId);
        bucket = [];
        bucketVerts = 0;
      }
      bucket.push(p);
      bucketVerts += p.vertexCount;
    }
    flushBucket(bucket, materialId);
  }

  return { chunks, chunkRefs, objects, stats };
}

/** Minimal geometry shape a merge bucket needs — shared with the streaming path. */
export type MergeablePrim = {
  positions: Float32Array;
  uvs: Float32Array | null;
  indices: Uint32Array;
  vertexCount: number;
};

/** Concatenate a bucket's geometry into one chunk, rebasing indices. */
export function mergeBucket(bucket: readonly MergeablePrim[]): {
  positions: Float32Array;
  uvs: Float32Array | null;
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
  bounds: Bounds;
} {
  let totalVerts = 0;
  let totalIndices = 0;
  let allHaveUvs = true;
  for (const p of bucket) {
    totalVerts += p.vertexCount;
    totalIndices += p.indices.length;
    if (!p.uvs) allHaveUvs = false;
  }

  const positions = new Float32Array(totalVerts * 3);
  // UVs only when every primitive carries them — a partial set can't be
  // packed into a single attribute buffer, so we drop UVs for the whole
  // chunk rather than zero-fill (textured materials always carry UVs).
  const uvs = allHaveUvs ? new Float32Array(totalVerts * 2) : null;
  const indices = new Uint32Array(totalIndices);

  let vOff = 0;
  let iOff = 0;
  for (const p of bucket) {
    positions.set(p.positions, vOff * 3);
    if (uvs && p.uvs) uvs.set(p.uvs, vOff * 2);
    for (let k = 0; k < p.indices.length; k++) {
      indices[iOff + k] = p.indices[k]! + vOff;
    }
    vOff += p.vertexCount;
    iOff += p.indices.length;
  }

  return {
    positions,
    uvs,
    indices,
    vertexCount: totalVerts,
    triangleCount: Math.floor(totalIndices / 3),
    bounds: computeBoundsFromPositions(positions),
  };
}

/**
 * Sort primitives in place by the Morton (Z-order) code of their bounds
 * centre, quantised into a 10-bit-per-axis grid over the scene bounds.
 * This clusters spatially-near primitives so vertex-cap buckets stay
 * compact and frustum culling can reject whole chunks.
 */
export function mortonSortByCenter<T extends { bounds: Bounds }>(
  prims: T[],
  sceneBounds: Bounds,
): void {
  if (prims.length < 2) return;
  const { min, size } = sceneBounds;
  const sx = size.x || 1;
  const sy = size.y || 1;
  const sz = size.z || 1;
  const quant = (v: number, lo: number, span: number): number =>
    Math.max(0, Math.min(1023, Math.floor(((v - lo) / span) * 1023)));

  const keyed = prims.map((p) => ({
    p,
    key: morton3(
      quant(p.bounds.center.x, min.x, sx),
      quant(p.bounds.center.y, min.y, sy),
      quant(p.bounds.center.z, min.z, sz),
    ),
  }));
  keyed.sort((a, b) => a.key - b.key);
  for (let i = 0; i < keyed.length; i++) prims[i] = keyed[i]!.p;
}

/** Interleave the low 10 bits of x, y, z into a 30-bit Morton code. */
function morton3(x: number, y: number, z: number): number {
  return (part1by2(x) << 2) | (part1by2(y) << 1) | part1by2(z);
}

/** Spread the low 10 bits of `n` so two zero bits sit between each. */
function part1by2(n: number): number {
  n &= 0x3ff;
  n = (n | (n << 16)) & 0x30000ff;
  n = (n | (n << 8)) & 0x300f00f;
  n = (n | (n << 4)) & 0x30c30c3;
  n = (n | (n << 2)) & 0x9249249;
  return n;
}

export { unionBounds, computeBoundsFromPositions };
export type { Bounds };
