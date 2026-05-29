import { NodeIO, type Material as GltfMaterial, type Node, type Primitive } from '@gltf-transform/core';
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
 * Unsupported (recorded as warnings, never crashes):
 *   - Animations / skinning / morph targets
 *   - V-Ray / Corona / KHR_materials_* extensions beyond pbrMetallicRoughness
 *   - Embedded basisu / ktx2 textures (need a transcoder)
 *
 * Failure mode: if a primitive has no POSITION attribute we skip it and
 * record a `geometry.skipped` warning; the rest of the scene still
 * converts.
 */

export type OptimizerWarning = { code: string; message: string };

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

  // Catalog unsupported features once at the top so the dashboard can
  // tell a designer "skinning was dropped" without scanning chunk by chunk.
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

  // Build a stable material registry. Each unique glTF material gets one
  // ViewMark material id; primitives without a material fall back to a
  // single default.
  const materialIndex = new Map<GltfMaterial, string>();
  const materials: VmMaterial[] = [];
  let nextMaterialIdx = 0;
  const defaultMaterialId = 'mat_default';
  materials.push({ id: defaultMaterialId, baseColorFactor: [0.8, 0.8, 0.8, 1] });

  for (const gMat of root.listMaterials()) {
    const id = `mat_${nextMaterialIdx++}`;
    materialIndex.set(gMat, id);
    const bcArr = gMat.getBaseColorFactor();
    const baseColorFactor: VmMaterial['baseColorFactor'] = bcArr
      ? [bcArr[0]!, bcArr[1]!, bcArr[2]!, bcArr[3]!]
      : undefined;
    materials.push({
      id,
      name: gMat.getName() || undefined,
      ...(baseColorFactor ? { baseColorFactor } : {}),
      // v1 does not extract / embed textures yet — we record their
      // presence so the dashboard knows.
    });
    const texture = gMat.getBaseColorTexture();
    if (texture) {
      warnings.push({
        code: 'texture.skipped',
        message: `Base-color texture on material "${gMat.getName() || id}" not packaged in v1.`,
      });
    }
  }

  const chunks = new Map<string, Uint8Array>();
  const chunkRefs: ChunkRef[] = [];
  const objects: SceneObject[] = [];
  let nextChunkIdx = 0;
  let nextObjectIdx = 0;
  let stats = { meshCount: 0, vertexCount: 0, triangleCount: 0 };

  // Walk every scene node once. Multiple scenes are uncommon in glTF,
  // but we honour them all to match scene-analyzer's coverage.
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
    const positions = transformPositions(toFloat32(posAttr.getArray() as Float32Array), world);

    const normAttr = primitive.getAttribute('NORMAL');
    let normals: Float32Array | null = null;
    if (normAttr) {
      normals = transformDirections(toFloat32(normAttr.getArray() as Float32Array), normalMatrix);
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
        // Cast through Uint32Array for any other integer typed array.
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
      textureCount: 0, // v1 doesn't package textures yet
      vertexCount: stats.vertexCount,
      triangleCount: stats.triangleCount,
    },
    warnings,
    materials,
    chunks: chunkRefs,
    objects,
  };

  return { manifest, chunks, warnings };
}

// ---------------------------------------------------------------------------
// Math helpers (small, local — the viewer keeps its own copies for browser code).
// ---------------------------------------------------------------------------

function toFloat32(input: Float32Array): Float32Array {
  // Copy so downstream callers can resize / repurpose without aliasing.
  return input instanceof Float32Array ? new Float32Array(input) : new Float32Array(input);
}

/** Apply a column-major 4×4 to a flat XYZ Float32 array, in place. */
function transformPositions(positions: Float32Array, m: number[]): Float32Array {
  const out = positions; // mutate in place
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

/** Apply a 3×3 to flat XYZ Float32 directions, in place, then normalise. */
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

/**
 * Normal matrix = transpose(inverse(upper-left 3×3 of M)).
 *
 * For uniform-scale matrices this is just the rotation part; for
 * non-uniform scale (common in interior scenes) the inverse-transpose
 * matters. Returned as a column-major 3×3 (length 9).
 */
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
    // Degenerate (zero-scale axis) — return identity so geometry still loads
    // even if lighting on that mesh is wrong.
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

// Re-export for tests that want to assert on bounds without a full optimize run.
export { unionBounds, computeBoundsFromPositions };
export type { Bounds };
