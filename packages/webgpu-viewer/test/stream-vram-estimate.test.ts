import type { Bounds, ChunkRef } from '@viewmark/scene';
import { describe, expect, it } from 'vitest';

import { estimateChunkVramBytes } from '../src/viewer';

/**
 * The streaming VRAM budget evicts chunks by this estimate, so the formula is
 * load-bearing: under-count and the budget is exceeded (OOM risk); over-count
 * and chunks evict too eagerly (thrash). It mirrors what `buildGpuChunk`
 * allocates — positions (vec3 f32) + an always-present UV buffer (vec2 f32) +
 * a u32 index buffer + one 64-byte instance matrix.
 */

const bounds: Bounds = {
  min: { x: 0, y: 0, z: 0 },
  max: { x: 1, y: 1, z: 1 },
  center: { x: 0.5, y: 0.5, z: 0.5 },
  size: { x: 1, y: 1, z: 1 },
  diagonal: Math.sqrt(3),
};

function ref(vertexCount: number, triangleCount: number): ChunkRef {
  return { id: 'c', uri: 'c.bin', bounds, vertexCount, triangleCount };
}

describe('estimateChunkVramBytes', () => {
  it('sums positions + uv + index + instance matrix', () => {
    // 100 verts, 50 tris → 100*12 + 100*8 + 50*3*4 + 64 = 1200+800+600+64 = 2664
    expect(estimateChunkVramBytes(ref(100, 50))).toBe(2664);
  });

  it('is just the instance matrix for an empty chunk', () => {
    expect(estimateChunkVramBytes(ref(0, 0))).toBe(64);
  });

  it('grows monotonically with geometry size', () => {
    expect(estimateChunkVramBytes(ref(1000, 500))).toBeGreaterThan(
      estimateChunkVramBytes(ref(100, 50)),
    );
  });
});
