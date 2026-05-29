import {
  decodeChunk,
  type ChunkRef,
  type Material,
  type SceneManifest,
  type SceneObject,
} from '@viewmark/scene';

/**
 * GPU-side resources backing a scene package. Owned by `WebGpuViewer` and
 * disposed when the viewer unloads / unmounts. Kept in a separate module
 * so unit tests can mock GPUDevice without pulling in the whole viewer.
 */

export type GpuChunk = {
  ref: ChunkRef;
  /** Vertex buffer (positions, vec3<f32>). */
  vbo: GPUBuffer;
  /** Index buffer or null when non-indexed. */
  ibo: GPUBuffer | null;
  indexFormat: GPUIndexFormat | null;
  indexCount: number;
  drawCount: number;
  materialId: string | null;
};

export type GpuMaterial = {
  id: string;
  buffer: GPUBuffer;
  bindGroup: GPUBindGroup;
};

export type GpuSceneResources = {
  chunks: Map<string, GpuChunk>;
  materials: Map<string, GpuMaterial>;
  objects: SceneObject[];
};

export type ChunkSource = {
  ref: ChunkRef;
  binary: ArrayBuffer | Uint8Array;
};

/**
 * Build GPU buffers for every chunk in the manifest. The caller has
 * already fetched the binary payloads — we don't issue network requests
 * here so the function stays pure for unit-test stubbing.
 */
export function createSceneResources(
  device: GPUDevice,
  manifest: SceneManifest,
  sources: ChunkSource[],
  materialLayout: GPUBindGroupLayout,
): GpuSceneResources {
  const chunks = new Map<string, GpuChunk>();
  for (const src of sources) {
    const decoded = decodeChunk(src.binary);

    const vbo = device.createBuffer({
      size: alignTo(decoded.positions.byteLength, 4),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    new Float32Array(vbo.getMappedRange()).set(decoded.positions);
    vbo.unmap();

    let ibo: GPUBuffer | null = null;
    let indexFormat: GPUIndexFormat | null = null;
    if (decoded.indices) {
      const is16 = decoded.indices instanceof Uint16Array;
      indexFormat = is16 ? 'uint16' : 'uint32';
      ibo = device.createBuffer({
        // Uint16 buffers must be a multiple of 4 bytes for WebGPU.
        size: alignTo(decoded.indices.byteLength, 4),
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        mappedAtCreation: true,
      });
      const mapped = ibo.getMappedRange();
      if (is16) {
        new Uint16Array(mapped).set(decoded.indices as Uint16Array);
      } else {
        new Uint32Array(mapped).set(decoded.indices as Uint32Array);
      }
      ibo.unmap();
    }

    chunks.set(src.ref.id, {
      ref: src.ref,
      vbo,
      ibo,
      indexFormat,
      indexCount: decoded.indexCount,
      drawCount: decoded.indexCount > 0 ? decoded.indexCount : decoded.vertexCount,
      materialId: src.ref.materialId ?? null,
    });
  }

  const materials = new Map<string, GpuMaterial>();
  for (const mat of manifest.materials) {
    materials.set(mat.id, createMaterial(device, mat, materialLayout));
  }
  // Always ensure a fallback material so chunks with no material still draw.
  if (!materials.has('mat_default')) {
    materials.set(
      'mat_default',
      createMaterial(
        device,
        { id: 'mat_default', baseColorFactor: [0.8, 0.8, 0.8, 1] },
        materialLayout,
      ),
    );
  }

  return { chunks, materials, objects: manifest.objects };
}

export function createMaterial(
  device: GPUDevice,
  material: Material,
  layout: GPUBindGroupLayout,
): GpuMaterial {
  const buffer = device.createBuffer({
    size: 16, // vec4<f32>
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const factor = material.baseColorFactor ?? [0.8, 0.8, 0.8, 1];
  device.queue.writeBuffer(buffer, 0, new Float32Array(factor));
  const bindGroup = device.createBindGroup({
    layout,
    entries: [{ binding: 0, resource: { buffer } }],
  });
  return { id: material.id, buffer, bindGroup };
}

export function disposeSceneResources(scene: GpuSceneResources | null): void {
  if (!scene) return;
  for (const c of scene.chunks.values()) {
    c.vbo.destroy();
    c.ibo?.destroy();
  }
  for (const m of scene.materials.values()) {
    m.buffer.destroy();
  }
  scene.chunks.clear();
  scene.materials.clear();
  scene.objects.length = 0;
}

function alignTo(value: number, alignment: number): number {
  const r = value % alignment;
  return r === 0 ? value : value + (alignment - r);
}
