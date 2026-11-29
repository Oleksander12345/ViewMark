import { encodeChunk, type Bounds, type ChunkRef, type SceneManifest } from '@viewmark/scene';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addChunkToScene,
  buildGpuChunk,
  createSceneResources,
  disposeSceneResources,
  removeChunkFromScene,
  type ChunkSource,
} from '../src/gpu-resources';

/**
 * gpu-resources runs against the WebGPU device interface, so there's no browser
 * here — we drive it with a minimal recording fake. It implements only the
 * device surface the module actually touches (createBuffer/Texture/Sampler/
 * BindGroup + queue writes) and tracks `destroyed` on every buffer so we can
 * assert the incremental add/remove + full-dispose paths free their GPU memory.
 *
 * `GPUBufferUsage` / `GPUTextureUsage` are browser globals the module ORs into
 * usage flags at call time; node doesn't define them, so we stub them for the
 * test (the exact bit values are irrelevant — they're never validated here).
 */

type FakeBuffer = {
  size: number;
  destroyed: boolean;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
};
type FakeTexture = { destroyed: boolean; createView(): object; destroy(): void };

function createFakeDevice() {
  const buffers: FakeBuffer[] = [];
  const textures: FakeTexture[] = [];
  const device = {
    createBuffer(desc: { size: number }): FakeBuffer {
      const data = new ArrayBuffer(desc.size);
      const buf: FakeBuffer = {
        size: desc.size,
        destroyed: false,
        getMappedRange: () => data,
        unmap: () => {},
        destroy() {
          this.destroyed = true;
        },
      };
      buffers.push(buf);
      return buf;
    },
    createTexture(): FakeTexture {
      const tex: FakeTexture = {
        destroyed: false,
        createView: () => ({}),
        destroy() {
          this.destroyed = true;
        },
      };
      textures.push(tex);
      return tex;
    },
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    queue: { writeBuffer: () => {}, writeTexture: () => {} },
  };
  return { device: device as unknown as GPUDevice, buffers, textures };
}

// Dummy bind-group layout — the fake's createBindGroup ignores it.
const fakeLayout = {} as unknown as GPUBindGroupLayout;

function bounds(): Bounds {
  return {
    min: { x: -1, y: -1, z: -1 },
    max: { x: 1, y: 1, z: 1 },
    center: { x: 0, y: 0, z: 0 },
    size: { x: 2, y: 2, z: 2 },
    diagonal: 2 * Math.sqrt(3),
  };
}

/** A single indexed triangle, optionally with UVs / instance matrices. */
function makeChunkSource(
  id: string,
  opts: { uvs?: boolean; instances?: number; materialId?: string } = {},
): ChunkSource {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const uvs = opts.uvs ? new Float32Array([0, 0, 1, 0, 0, 1]) : undefined;
  let instances: Float32Array | undefined;
  if (opts.instances && opts.instances > 0) {
    instances = new Float32Array(opts.instances * 16);
    for (let i = 0; i < opts.instances; i++) {
      // Column-major identity, translated +i on X so the instances are distinct.
      instances.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i, 0, 0, 1], i * 16);
    }
  }
  const binary = encodeChunk({ positions, indices, uvs, instances });
  const ref: ChunkRef = {
    id,
    uri: `${id}.bin`,
    bounds: bounds(),
    vertexCount: 3,
    triangleCount: 1,
    ...(opts.materialId ? { materialId: opts.materialId } : {}),
    ...(opts.instances ? { instanceCount: opts.instances } : {}),
  };
  return { ref, binary };
}

function emptyScene(materialIds: string[] = []): SceneManifest {
  return {
    version: 1,
    chunks: [],
    materials: materialIds.map((id) => ({
      id,
      baseColorFactor: [1, 1, 1, 1] as [number, number, number, number],
    })),
    objects: [],
    bounds: bounds(),
    stats: { objectCount: 0, chunkCount: 0, vertexCount: 0, triangleCount: 0, textureCount: 0 },
  } as unknown as SceneManifest;
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).GPUBufferUsage = {
    VERTEX: 0x20,
    INDEX: 0x10,
    UNIFORM: 0x40,
    COPY_DST: 0x08,
    COPY_SRC: 0x04,
  };
  (globalThis as Record<string, unknown>).GPUTextureUsage = {
    TEXTURE_BINDING: 0x04,
    COPY_DST: 0x02,
  };
});

afterAll(() => {
  delete (globalThis as Record<string, unknown>).GPUBufferUsage;
  delete (globalThis as Record<string, unknown>).GPUTextureUsage;
});

describe('buildGpuChunk', () => {
  it('builds an indexed, non-instanced chunk with one identity instance', () => {
    const { device } = createFakeDevice();
    const chunk = buildGpuChunk(device, makeChunkSource('c0', { materialId: 'mat_a' }));

    expect(chunk.ref.id).toBe('c0');
    expect(chunk.materialId).toBe('mat_a');
    expect(chunk.indexCount).toBe(3);
    expect(chunk.drawCount).toBe(3);
    expect(chunk.indexFormat).toBe('uint16');
    expect(chunk.ibo).not.toBeNull();
    expect(chunk.lodExtraIbos).toEqual([]);
    // No source instances → one synthetic identity instance, no cull spheres.
    expect(chunk.instanceCount).toBe(1);
    expect(chunk.instanceMatrices).toBeNull();
    expect(chunk.instanceCenters).toBeNull();
    expect(chunk.instanceRadii).toBeNull();
  });

  it('flags real UVs vs the zero-filled placeholder', () => {
    const { device } = createFakeDevice();
    expect(buildGpuChunk(device, makeChunkSource('c0', { uvs: true })).hasUvs).toBe(true);
    expect(buildGpuChunk(device, makeChunkSource('c1', { uvs: false })).hasUvs).toBe(false);
  });

  it('derives per-instance cull spheres for an instanced chunk', () => {
    const { device } = createFakeDevice();
    const chunk = buildGpuChunk(device, makeChunkSource('c0', { instances: 3 }));

    expect(chunk.instanceCount).toBe(3);
    expect(chunk.instanceMatrices).not.toBeNull();
    expect(chunk.instanceCenters).toHaveLength(3 * 3);
    expect(chunk.instanceRadii).toHaveLength(3);
    // Each instance translated +i on X → centres step by 1 on X.
    const cx = chunk.instanceCenters!;
    expect(cx[3]! - cx[0]!).toBeCloseTo(1, 5);
    expect(cx[6]! - cx[3]!).toBeCloseTo(1, 5);
  });

  it('allocates GPU buffers (vbo, uv, ibo, instance) via the device', () => {
    const { device, buffers } = createFakeDevice();
    buildGpuChunk(device, makeChunkSource('c0', { uvs: true }));
    // position + uv + index + instance = 4 buffers, none freed yet.
    expect(buffers.length).toBe(4);
    expect(buffers.every((b) => !b.destroyed)).toBe(true);
  });
});

describe('addChunkToScene / removeChunkFromScene', () => {
  it('adds a built chunk into a live scene', () => {
    const { device } = createFakeDevice();
    const scene = createSceneResources(device, emptyScene(), [], fakeLayout);
    expect(scene.chunks.size).toBe(0);

    addChunkToScene(scene, buildGpuChunk(device, makeChunkSource('c0')));
    expect(scene.chunks.has('c0')).toBe(true);
    expect(scene.chunks.size).toBe(1);
  });

  it('destroys the old chunk buffers when an id is re-added', () => {
    const { device } = createFakeDevice();
    const scene = createSceneResources(device, emptyScene(), [], fakeLayout);
    const first = buildGpuChunk(device, makeChunkSource('c0'));
    addChunkToScene(scene, first);
    addChunkToScene(scene, buildGpuChunk(device, makeChunkSource('c0')));

    expect(scene.chunks.size).toBe(1);
    expect(first.vbo as unknown as { destroyed: boolean }).toMatchObject({ destroyed: true });
  });

  it('evicts a chunk and frees its buffers', () => {
    const { device } = createFakeDevice();
    const scene = createSceneResources(device, emptyScene(), [], fakeLayout);
    const chunk = buildGpuChunk(device, makeChunkSource('c0', { uvs: true }));
    addChunkToScene(scene, chunk);

    removeChunkFromScene(scene, 'c0');
    expect(scene.chunks.has('c0')).toBe(false);
    expect(chunk.vbo as unknown as { destroyed: boolean }).toMatchObject({ destroyed: true });
    expect(chunk.uvBuffer as unknown as { destroyed: boolean }).toMatchObject({ destroyed: true });
    expect(chunk.instanceBuffer as unknown as { destroyed: boolean }).toMatchObject({
      destroyed: true,
    });
  });

  it('is a no-op when evicting an unknown chunk id', () => {
    const { device } = createFakeDevice();
    const scene = createSceneResources(device, emptyScene(), [], fakeLayout);
    expect(() => removeChunkFromScene(scene, 'nope')).not.toThrow();
    expect(scene.chunks.size).toBe(0);
  });
});

describe('createSceneResources ↔ buildGpuChunk parity (refactor regression)', () => {
  it('builds the same chunk set eagerly as incremental adds would', () => {
    const { device } = createFakeDevice();
    const sources = [
      makeChunkSource('c0', { materialId: 'mat_a' }),
      makeChunkSource('c1', { uvs: true }),
    ];
    const scene = createSceneResources(device, emptyScene(['mat_a']), sources, fakeLayout);

    expect([...scene.chunks.keys()].sort()).toEqual(['c0', 'c1']);
    expect(scene.chunks.get('c0')!.materialId).toBe('mat_a');
    expect(scene.chunks.get('c1')!.hasUvs).toBe(true);
  });

  it('disposeSceneResources frees every chunk buffer', () => {
    const { device, buffers } = createFakeDevice();
    const scene = createSceneResources(
      device,
      emptyScene(),
      [makeChunkSource('c0'), makeChunkSource('c1', { uvs: true })],
      fakeLayout,
    );
    disposeSceneResources(scene);
    // Every chunk buffer is destroyed; the map is cleared.
    expect(buffers.filter((b) => !b.destroyed).length).toBe(0);
    expect(scene.chunks.size).toBe(0);
  });
});
