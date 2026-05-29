import {
  NodeIO,
  type Material as GltfMaterial,
  type Node,
  type Primitive,
  type Texture as GltfTexture,
} from '@gltf-transform/core';
import {
  CURRENT_MANIFEST_VERSION,
  computeBoundsFromPositions,
  encodeChunk,
  unionBounds,
  type Bounds,
  type ChunkRef,
  type Material as VmMaterial,
  type SceneManifest,
  type SceneObject,
} from '@viewmark/scene';

/**
 * GLB → ViewMark Scene Package — v1.
 *
 * One mesh primitive becomes one chunk. Node transforms are baked into
 * positions (and normals, on the SO(3) component) so the viewer can
 * upload the chunk straight to a vertex buffer with an identity model
 * matrix. v2 will introduce instancing + shared chunks.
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
};

export type OptimizeResult = {
  manifest: SceneManifest;
  /** key = chunkId (no extension). Caller writes to `chunks/<id>.bin`. */
  chunks: Map<string, Uint8Array>;
  /** key = textureId (no extension). Caller writes to `textures/<id>.<ext>`. */
  textures: Map<string, ExtractedTexture>;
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
  const io = new NodeIO();
  const doc = await io.readBinary(buffer);
  return optimizeDocument(doc, options);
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

  // ── Geometry chunks ────────────────────────────────────────────────────
  const chunks = new Map<string, Uint8Array>();
  const chunkRefs: ChunkRef[] = [];
  const objects: SceneObject[] = [];
  let nextChunkIdx = 0;
  let nextObjectIdx = 0;
  let stats = { meshCount: 0, vertexCount: 0, triangleCount: 0 };

  for (const scene of root.listScenes()) {
    for (const node of scene.listChildren()) {
      walkNode(node);
    }
  }

  function walkNode(node: Node): void {
    const mesh = node.getMesh();
    if (mesh) {
      const world = node.getWorldMatrix() as number[];
      const normalMatrix = normalMatrixFromWorld(world);

      for (const primitive of mesh.listPrimitives()) {
        const chunkRecord = encodePrimitive(primitive, world, normalMatrix);
        if (!chunkRecord) continue;
        chunks.set(chunkRecord.id, chunkRecord.bin);
        chunkRefs.push(chunkRecord.ref);
        objects.push({
          id: `obj_${nextObjectIdx++}`,
          name: node.getName() || undefined,
          chunkId: chunkRecord.id,
          meshName: mesh.getName() || undefined,
          bounds: chunkRecord.ref.bounds,
        });
        stats.meshCount += 1;
        stats.vertexCount += chunkRecord.ref.vertexCount;
        stats.triangleCount += chunkRecord.ref.triangleCount;
      }
    }
    for (const child of node.listChildren()) {
      walkNode(child);
    }
  }

  function encodePrimitive(
    primitive: Primitive,
    world: number[],
    normalMatrix: number[],
  ): { id: string; bin: Uint8Array; ref: ChunkRef } | null {
    const posAttr = primitive.getAttribute('POSITION');
    if (!posAttr) {
      warnings.push({
        code: 'geometry.skipped',
        message: 'Primitive without POSITION attribute skipped.',
      });
      return null;
    }
    const positions = transformPositions(
      toFloat32(posAttr.getArray() as Float32Array),
      world,
    );

    const normAttr = primitive.getAttribute('NORMAL');
    let normals: Float32Array | null = null;
    if (normAttr) {
      normals = transformDirections(
        toFloat32(normAttr.getArray() as Float32Array),
        normalMatrix,
      );
    }

    const uvAttr = primitive.getAttribute('TEXCOORD_0');
    const uvs = uvAttr ? toFloat32(uvAttr.getArray() as Float32Array) : null;

    const idxAccessor = primitive.getIndices();
    let indices: Uint16Array | Uint32Array | null = null;
    if (idxAccessor) {
      const raw = idxAccessor.getArray();
      if (raw instanceof Uint16Array) {
        indices = new Uint16Array(raw);
      } else if (raw instanceof Uint32Array) {
        indices = new Uint32Array(raw);
      } else if (raw) {
        indices = new Uint32Array(raw as ArrayLike<number>);
      }
    }

    const vertexCount = positions.length / 3;
    const indexCount = indices?.length ?? 0;
    const triangleCount = indexCount > 0 ? indexCount / 3 : vertexCount / 3;
    if (vertexCount === 0) {
      warnings.push({ code: 'geometry.skipped', message: 'Empty primitive skipped.' });
      return null;
    }

    const id = `chunk_${String(nextChunkIdx++).padStart(5, '0')}`;
    const bin = encodeChunk({ positions, normals, uvs, indices });

    const bounds = computeBoundsFromPositions(positions);
    const materialId = primitive.getMaterial()
      ? materialIndex.get(primitive.getMaterial()!) ?? defaultMaterialId
      : defaultMaterialId;

    const ref: ChunkRef = {
      id,
      uri: `chunks/${id}.bin`,
      bounds,
      vertexCount,
      triangleCount: Math.floor(triangleCount),
      materialId,
    };

    return { id, bin, ref };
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
    objects,
  };

  return { manifest, chunks, textures, warnings };
}

// ---------------------------------------------------------------------------
// Math helpers (small, local — the viewer keeps its own copies for browser code).
// ---------------------------------------------------------------------------

function toFloat32(input: Float32Array): Float32Array {
  return input instanceof Float32Array ? new Float32Array(input) : new Float32Array(input);
}

function transformPositions(positions: Float32Array, m: number[]): Float32Array {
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

function transformDirections(dirs: Float32Array, m: number[]): Float32Array {
  for (let i = 0; i < dirs.length; i += 3) {
    const x = dirs[i]!;
    const y = dirs[i + 1]!;
    const z = dirs[i + 2]!;
    let nx = m[0]! * x + m[3]! * y + m[6]! * z;
    let ny = m[1]! * x + m[4]! * y + m[7]! * z;
    let nz = m[2]! * x + m[5]! * y + m[8]! * z;
    const len = Math.hypot(nx, ny, nz) || 1;
    dirs[i] = nx / len;
    dirs[i + 1] = ny / len;
    dirs[i + 2] = nz / len;
  }
  return dirs;
}

function normalMatrixFromWorld(m: number[]): number[] {
  const a00 = m[0]!;
  const a01 = m[1]!;
  const a02 = m[2]!;
  const a10 = m[4]!;
  const a11 = m[5]!;
  const a12 = m[6]!;
  const a20 = m[8]!;
  const a21 = m[9]!;
  const a22 = m[10]!;
  const det =
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20);
  if (Math.abs(det) < 1e-12) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  const invDet = 1 / det;
  return [
    (a11 * a22 - a12 * a21) * invDet,
    -(a01 * a22 - a02 * a21) * invDet,
    (a01 * a12 - a02 * a11) * invDet,
    -(a10 * a22 - a12 * a20) * invDet,
    (a00 * a22 - a02 * a20) * invDet,
    -(a00 * a12 - a02 * a10) * invDet,
    (a10 * a21 - a11 * a20) * invDet,
    -(a00 * a21 - a01 * a20) * invDet,
    (a00 * a11 - a01 * a10) * invDet,
  ];
}

export { unionBounds, computeBoundsFromPositions };
export type { Bounds };
