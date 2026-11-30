import {
  decodeChunk,
  type ChunkRef,
  type Material,
  type SceneManifest,
  type SceneObject,
} from '@viewmark/scene';

import {
  createBaseColorSampler,
  createDummyWhiteTexture,
  loadTexture,
  resolveTextureFormat,
} from './texture-loader';

/**
 * GPU-side resources backing a scene package. Owned by `WebGpuViewer` and
 * disposed when the viewer unloads / unmounts.
 *
 * Material bind group layout (single-pipeline contract):
 *   binding 0 → uniform buffer { baseColor: vec4<f32>, hasTexture: u32, … pad }
 *   binding 1 → texture_2d<f32>   (real or 1×1 dummy)
 *   binding 2 → sampler           (shared)
 *
 * Texture acquisition is async; the constructor only sets up GPU buffers
 * for geometry. Call `loadSceneTextures()` after creation to fetch and
 * bind real textures.
 */

export type GpuChunk = {
  ref: ChunkRef;
  /** Position vertex buffer (vec3<f32>). */
  vbo: GPUBuffer;
  /** UV vertex buffer — real or zero-filled placeholder. */
  uvBuffer: GPUBuffer;
  /** True when uvBuffer carries real source UVs. */
  hasUvs: boolean;
  /** Index buffer (uint16/uint32) or null when non-indexed. */
  ibo: GPUBuffer | null;
  indexFormat: GPUIndexFormat | null;
  indexCount: number;
  drawCount: number;
  /**
   * Per-instance world matrices (vertex buffer, stepMode 'instance', 64 bytes
   * each). Ordinary chunks get one identity matrix; instanced chunks get one
   * per copy. Always non-null so the render loop has a single draw path.
   */
  instanceBuffer: GPUBuffer;
  instanceCount: number;
  /**
   * Extra coarser LOD index buffers (LOD1, LOD2, …); LOD0 is `ibo`/`indexCount`.
   * Empty when the chunk carries no LODs.
   */
  lodExtraIbos: Array<{ ibo: GPUBuffer; indexFormat: GPUIndexFormat; indexCount: number }>;
  /**
   * Per-instance world bounding spheres + matrices for per-instance frustum
   * culling and LOD selection. Null when instanceCount <= 1 (nothing to pick).
   * `instanceMatrices` is the CPU copy used to repack the visible subset.
   */
  instanceMatrices: Float32Array | null;
  instanceCenters: Float32Array | null; // N × 3 world centres
  instanceRadii: Float32Array | null; // N world radii
  materialId: string | null;
};

/** Column-major identity 4×4 — the implicit transform for non-instanced chunks. */
const IDENTITY_MAT4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export type GpuMaterial = {
  id: string;
  doubleSided: boolean;
  /** Uniform buffer (vec4 baseColor + u32 hasTexture + pad → 32 bytes). */
  uniformBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  /** Real texture URL if the material declared one; null otherwise. */
  textureUri: string | null;
  /** Owned texture (real or dummy). Disposed on scene unload. */
  texture: GPUTexture;
  textureIsDummy: boolean;
};

/** Manifests texture load outcomes; surfaced via viewer stats. */
export type TextureLoadFailure = {
  materialId: string;
  uri: string;
  reason: string;
};

export type SceneSharedResources = {
  dummyTexture: GPUTexture;
  sampler: GPUSampler;
};

export type GpuSceneResources = {
  chunks: Map<string, GpuChunk>;
  materials: Map<string, GpuMaterial>;
  objects: SceneObject[];
  shared: SceneSharedResources;
  textureFailures: TextureLoadFailure[];
};

export type ChunkSource = {
  ref: ChunkRef;
  binary: ArrayBuffer | Uint8Array;
};

/** Material uniform layout: vec4 baseColor + u32 hasTexture + 3 × u32 pad = 32 bytes. */
const MATERIAL_UNIFORM_BYTES = 32;

/**
 * Build the GPU buffers backing a single chunk (position/UV/index/instance
 * + per-instance cull spheres). The per-chunk unit of {@link createSceneResources},
 * exported so the streaming path can upload chunks one at a time as the
 * scheduler pulls them in (see {@link addChunkToScene}). Owns no material
 * state — materials are shared scene-wide and built once.
 */
export function buildGpuChunk(device: GPUDevice, src: ChunkSource): GpuChunk {
  const decoded = decodeChunk(src.binary);

  const vbo = device.createBuffer({
    size: alignTo(decoded.positions.byteLength, 4),
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    mappedAtCreation: true,
  });
  new Float32Array(vbo.getMappedRange()).set(decoded.positions);
  vbo.unmap();

  let uvBuffer: GPUBuffer;
  let hasUvs = false;
  if (decoded.uvs && decoded.uvs.length === decoded.vertexCount * 2) {
    uvBuffer = device.createBuffer({
      size: alignTo(decoded.uvs.byteLength, 4),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    new Float32Array(uvBuffer.getMappedRange()).set(decoded.uvs);
    uvBuffer.unmap();
    hasUvs = true;
  } else {
    // Per-chunk zero-filled UV buffer sized to the chunk's vertex count.
    // We can't share a single 8-byte buffer because the pipeline uses
    // `arrayStride: 8`, so each vertex reads `vertexIdx × 8` bytes
    // forward. Untextured chunks pay 8 bytes/vertex extra.
    uvBuffer = device.createBuffer({
      size: alignTo(decoded.vertexCount * 8, 4),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    // mappedAtCreation = true returns a zero-filled buffer per the
    // WebGPU spec, so we just unmap without writing anything.
    uvBuffer.unmap();
  }

  let ibo: GPUBuffer | null = null;
  let indexFormat: GPUIndexFormat | null = null;
  const lodExtraIbos: GpuChunk['lodExtraIbos'] = [];
  if (decoded.indices) {
    const base = makeIndexBuffer(device, decoded.indices);
    ibo = base.ibo;
    indexFormat = base.indexFormat;
    // Coarser LOD levels index the same positions; one GPU index buffer each.
    for (const lvl of decoded.lodIndices) lodExtraIbos.push(makeIndexBuffer(device, lvl));
  }

  // Instance matrices: the chunk's own when instanced, else one identity so
  // the (LOCAL · matrix) vertex path also produces correct world-space
  // positions for ordinary, already-baked chunks.
  const instanceData =
    decoded.instances && decoded.instanceCount > 0 ? decoded.instances : IDENTITY_MAT4;
  const instanceCount = decoded.instances && decoded.instanceCount > 0 ? decoded.instanceCount : 1;
  const instanceBuffer = device.createBuffer({
    size: alignTo(instanceData.byteLength, 4),
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    mappedAtCreation: true,
  });
  new Float32Array(instanceBuffer.getMappedRange()).set(instanceData);
  instanceBuffer.unmap();

  // Per-instance world bounding spheres (for cull + LOD). Only meaningful
  // when there is a real cloud of instances to pick between.
  let instanceMatrices: Float32Array | null = null;
  let instanceCenters: Float32Array | null = null;
  let instanceRadii: Float32Array | null = null;
  if (decoded.instances && decoded.instanceCount > 1) {
    const n = decoded.instanceCount;
    const m = decoded.instances;
    const [lcx, lcy, lcz, lr] = localSphere(decoded.positions);
    // Copy the matrices off the (large) chunk buffer so it can be GC'd.
    instanceMatrices = new Float32Array(m);
    instanceCenters = new Float32Array(n * 3);
    instanceRadii = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * 16;
      instanceCenters[i * 3] = m[o]! * lcx + m[o + 4]! * lcy + m[o + 8]! * lcz + m[o + 12]!;
      instanceCenters[i * 3 + 1] = m[o + 1]! * lcx + m[o + 5]! * lcy + m[o + 9]! * lcz + m[o + 13]!;
      instanceCenters[i * 3 + 2] =
        m[o + 2]! * lcx + m[o + 6]! * lcy + m[o + 10]! * lcz + m[o + 14]!;
      const s0 = Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!);
      const s1 = Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!);
      const s2 = Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!);
      instanceRadii[i] = lr * Math.max(s0, s1, s2);
    }
  }

  return {
    ref: src.ref,
    vbo,
    uvBuffer,
    hasUvs,
    ibo,
    indexFormat,
    indexCount: decoded.indexCount,
    drawCount: decoded.indexCount > 0 ? decoded.indexCount : decoded.vertexCount,
    instanceBuffer,
    instanceCount,
    lodExtraIbos,
    instanceMatrices,
    instanceCenters,
    instanceRadii,
    materialId: src.ref.materialId ?? null,
  };
}

/**
 * Add an already-built chunk to a live scene's chunk map. The streaming
 * scheduler's counterpart to {@link removeChunkFromScene}: as the camera
 * moves, fetched chunks are uploaded via {@link buildGpuChunk} then dropped
 * in here; the render loop picks them up on the next frame. Replacing an
 * existing id destroys the old chunk's buffers first so a re-fetch can't leak.
 */
export function addChunkToScene(scene: GpuSceneResources, chunk: GpuChunk): void {
  const existing = scene.chunks.get(chunk.ref.id);
  if (existing) destroyGpuChunk(existing);
  scene.chunks.set(chunk.ref.id, chunk);
}

/**
 * Drop a chunk from a live scene and destroy its GPU buffers — what the
 * scheduler calls to evict an out-of-view chunk under VRAM pressure. No-op
 * if the id isn't loaded.
 */
export function removeChunkFromScene(scene: GpuSceneResources, chunkId: string): void {
  const chunk = scene.chunks.get(chunkId);
  if (!chunk) return;
  destroyGpuChunk(chunk);
  scene.chunks.delete(chunkId);
}

/**
 * Build GPU buffers for every chunk in the manifest, plus material
 * uniforms (with a dummy texture bound until `loadSceneTextures` runs).
 *
 * Decoupled from texture fetch so the renderer can start drawing the
 * untextured pass immediately and swap in real textures asynchronously.
 */
export function createSceneResources(
  device: GPUDevice,
  manifest: SceneManifest,
  sources: ChunkSource[],
  materialLayout: GPUBindGroupLayout,
): GpuSceneResources {
  const shared = createSharedResources(device);

  // ── chunks ───────────────────────────────────────────────────────────
  const chunks = new Map<string, GpuChunk>();
  for (const src of sources) {
    chunks.set(src.ref.id, buildGpuChunk(device, src));
  }

  // ── materials ────────────────────────────────────────────────────────
  // We bind the dummy texture up-front so the pipeline is immediately
  // drawable. `loadSceneTextures()` swaps in real textures + rebuilds
  // bind groups as they finish loading.
  const materials = new Map<string, GpuMaterial>();
  for (const mat of manifest.materials) {
    materials.set(mat.id, createMaterial(device, mat, materialLayout, shared));
  }
  if (!materials.has('mat_default')) {
    materials.set(
      'mat_default',
      createMaterial(
        device,
        { id: 'mat_default', baseColorFactor: [0.8, 0.8, 0.8, 1] },
        materialLayout,
        shared,
      ),
    );
  }

  return {
    chunks,
    materials,
    objects: manifest.objects,
    shared,
    textureFailures: [],
  };
}

export function createMaterial(
  device: GPUDevice,
  material: Material,
  layout: GPUBindGroupLayout,
  shared: SceneSharedResources,
): GpuMaterial {
  const uniformBuffer = device.createBuffer({
    size: MATERIAL_UNIFORM_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  writeMaterialUniform(device, uniformBuffer, material.baseColorFactor, false);

  const textureUri = material.baseColorTextureUri ?? null;
  const texture = shared.dummyTexture;
  const bindGroup = device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: texture.createView() },
      { binding: 2, resource: shared.sampler },
    ],
  });

  return {
    id: material.id,
    doubleSided: material.doubleSided ?? false,
    uniformBuffer,
    bindGroup,
    textureUri,
    texture,
    textureIsDummy: true,
  };
}

/**
 * Async pass: walk every material that declared a texture URI, fetch +
 * upload, and rebuild that material's bind group with the real texture.
 *
 * `resolveUrl` is injected by the viewer so this module stays
 * framework-free (the viewer knows the manifest URL; we just need to
 * resolve relative URIs against it).
 *
 * Returns the list of failures so the dev overlay can render them. The
 * material remains pointed at the dummy texture on failure — the scene
 * still renders, just with the baseColorFactor only.
 */
export async function loadSceneTextures(
  device: GPUDevice,
  scene: GpuSceneResources,
  manifest: SceneManifest,
  layout: GPUBindGroupLayout,
  resolveUrl: (relativeUri: string) => string,
  signal?: AbortSignal,
): Promise<TextureLoadFailure[]> {
  const failures: TextureLoadFailure[] = [];
  await Promise.all(
    manifest.materials.map(async (mat) => {
      if (!mat.baseColorTextureUri) return;
      const gpuMat = scene.materials.get(mat.id);
      if (!gpuMat) return;
      const url = resolveUrl(mat.baseColorTextureUri);
      const format = resolveTextureFormat(mat.baseColorTextureColorSpace);
      const result = await loadTexture(device, url, format, signal);
      if (!result.ok) {
        failures.push({
          materialId: mat.id,
          uri: mat.baseColorTextureUri,
          reason: result.reason,
        });
        return;
      }
      // Swap in the real texture + bind group, dispose the dummy view
      // (the shared dummy texture itself is reused by other materials).
      gpuMat.texture = result.texture;
      gpuMat.textureIsDummy = false;
      gpuMat.bindGroup = device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: gpuMat.uniformBuffer } },
          { binding: 1, resource: result.texture.createView() },
          { binding: 2, resource: scene.shared.sampler },
        ],
      });
      writeMaterialUniform(device, gpuMat.uniformBuffer, mat.baseColorFactor, true);
    }),
  );
  scene.textureFailures = failures;
  return failures;
}

export function disposeSceneResources(scene: GpuSceneResources | null): void {
  if (!scene) return;
  for (const c of scene.chunks.values()) destroyGpuChunk(c);
  for (const m of scene.materials.values()) {
    m.uniformBuffer.destroy();
    if (!m.textureIsDummy) m.texture.destroy();
  }
  scene.shared.dummyTexture.destroy();
  scene.chunks.clear();
  scene.materials.clear();
  scene.objects.length = 0;
  scene.textureFailures.length = 0;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Destroy every GPU buffer owned by a chunk. Shared by eviction + full dispose. */
function destroyGpuChunk(chunk: GpuChunk): void {
  chunk.vbo.destroy();
  chunk.uvBuffer.destroy();
  chunk.ibo?.destroy();
  for (const lod of chunk.lodExtraIbos) lod.ibo.destroy();
  chunk.instanceBuffer.destroy();
}

function createSharedResources(device: GPUDevice): SceneSharedResources {
  return {
    dummyTexture: createDummyWhiteTexture(device),
    sampler: createBaseColorSampler(device),
  };
}

function writeMaterialUniform(
  device: GPUDevice,
  buffer: GPUBuffer,
  baseColorFactor: Material['baseColorFactor'],
  hasTexture: boolean,
): void {
  // Layout: vec4 baseColor + u32 hasTexture + 3 × u32 pad = 32 bytes.
  const data = new ArrayBuffer(MATERIAL_UNIFORM_BYTES);
  const f32 = new Float32Array(data);
  const u32 = new Uint32Array(data);
  const factor = baseColorFactor ?? [1, 1, 1, 1];
  f32[0] = factor[0]!;
  f32[1] = factor[1]!;
  f32[2] = factor[2]!;
  f32[3] = factor[3]!;
  u32[4] = hasTexture ? 1 : 0;
  device.queue.writeBuffer(buffer, 0, data);
}

function alignTo(value: number, alignment: number): number {
  const r = value % alignment;
  return r === 0 ? value : value + (alignment - r);
}

function makeIndexBuffer(
  device: GPUDevice,
  indices: Uint16Array | Uint32Array,
): { ibo: GPUBuffer; indexFormat: GPUIndexFormat; indexCount: number } {
  const is16 = indices instanceof Uint16Array;
  const ibo = device.createBuffer({
    size: alignTo(indices.byteLength, 4),
    usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    mappedAtCreation: true,
  });
  const mapped = ibo.getMappedRange();
  if (is16) new Uint16Array(mapped).set(indices as Uint16Array);
  else new Uint32Array(mapped).set(indices as Uint32Array);
  ibo.unmap();
  return { ibo, indexFormat: is16 ? 'uint16' : 'uint32', indexCount: indices.length };
}

/** Local-space bounding sphere [cx, cy, cz, radius] from a positions array. */
function localSphere(positions: Float32Array): [number, number, number, number] {
  let mnx = Infinity,
    mny = Infinity,
    mnz = Infinity;
  let mxx = -Infinity,
    mxy = -Infinity,
    mxz = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!,
      y = positions[i + 1]!,
      z = positions[i + 2]!;
    if (x < mnx) mnx = x;
    if (x > mxx) mxx = x;
    if (y < mny) mny = y;
    if (y > mxy) mxy = y;
    if (z < mnz) mnz = z;
    if (z > mxz) mxz = z;
  }
  return [
    (mnx + mxx) / 2,
    (mny + mxy) / 2,
    (mnz + mxz) / 2,
    0.5 * Math.hypot(mxx - mnx, mxy - mny, mxz - mnz),
  ];
}
