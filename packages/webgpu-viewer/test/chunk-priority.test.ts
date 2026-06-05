import { describe, expect, it } from 'vitest';

import {
  prioritizeChunks,
  scoreChunk,
  StreamingProgressTracker,
  type ChunkPriorityInput,
  type ViewerCameraState,
} from '../src/chunk-priority';

/**
 * The chunk-priority module is the unit-testable core of the future
 * streaming chunk loader (M12). The shipped viewer doesn't use it yet;
 * these tests pin the ordering invariants so that when the loader does
 * adopt the queue, the behaviour matches the docs.
 */

function camera(eye: [number, number, number]): ViewerCameraState {
  return {
    eyeWorld: eye,
    forwardWorld: [0, 0, -1],
    halfFovRadians: Math.PI / 4,
  };
}

function chunk(
  id: string,
  min: [number, number, number],
  max: [number, number, number],
): ChunkPriorityInput {
  const center = {
    x: (min[0] + max[0]) / 2,
    y: (min[1] + max[1]) / 2,
    z: (min[2] + max[2]) / 2,
  };
  const size = { x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] };
  const diagonal = Math.hypot(size.x, size.y, size.z);
  return {
    id,
    bounds: {
      min: { x: min[0], y: min[1], z: min[2] },
      max: { x: max[0], y: max[1], z: max[2] },
      center,
      size,
      diagonal,
    },
  };
}

describe('scoreChunk', () => {
  it('in-frustum chunks always outrank out-of-frustum chunks', () => {
    const cam = camera([0, 0, 10]);
    const inFront = chunk('front', [-1, -1, -10], [1, 1, -8]);
    const behind = chunk('behind', [-1, -1, 100], [1, 1, 102]);
    const f = scoreChunk(inFront, cam);
    const b = scoreChunk(behind, cam);
    expect(f.inFrustum).toBe(true);
    expect(b.inFrustum).toBe(false);
    expect(f.priority).toBeGreaterThan(b.priority);
  });

  it('within the same tier, closer chunks score higher', () => {
    const cam = camera([0, 0, 10]);
    const near = chunk('near', [-1, -1, -10], [1, 1, -8]);
    const far = chunk('far', [-1, -1, -1000], [1, 1, -998]);
    expect(scoreChunk(near, cam).priority).toBeGreaterThan(scoreChunk(far, cam).priority);
  });

  it('larger chunks get a small boost over same-distance smaller ones', () => {
    const cam = camera([0, 0, 10]);
    const small = chunk('s', [-0.5, -0.5, -10], [0.5, 0.5, -8]);
    const big = chunk('b', [-5, -5, -10], [5, 5, -8]);
    expect(scoreChunk(big, cam).priority).toBeGreaterThan(scoreChunk(small, cam).priority);
  });

  it('reports the unsigned distance to the chunk centre', () => {
    const cam = camera([0, 0, 0]);
    const c = chunk('c', [-1, -1, -5], [1, 1, -3]);
    expect(scoreChunk(c, cam).distanceToCenter).toBeCloseTo(4, 5);
  });
});

describe('prioritizeChunks', () => {
  it('returns chunks sorted highest-priority first', () => {
    const cam = camera([0, 0, 10]);
    const chunks = [
      chunk('far-front', [-1, -1, -1000], [1, 1, -998]),
      chunk('near-front', [-1, -1, -10], [1, 1, -8]),
      chunk('behind', [-1, -1, 100], [1, 1, 102]),
    ];
    const ordered = prioritizeChunks(chunks, cam).map((c) => c.id);
    expect(ordered).toEqual(['near-front', 'far-front', 'behind']);
  });

  it('handles an empty input', () => {
    expect(prioritizeChunks([], camera([0, 0, 0]))).toEqual([]);
  });
});

describe('StreamingProgressTracker', () => {
  it('counts pending, inflight, loaded, and failed correctly', () => {
    const t = new StreamingProgressTracker(['a', 'b', 'c', 'd']);
    t.markInflight('a');
    t.markLoaded('a', true, 100);
    t.markInflight('b');
    t.markFailed('b');
    const snap = t.snapshot();
    expect(snap.total).toBe(4);
    expect(snap.loaded).toBe(1);
    expect(snap.failed).toBe(1);
    expect(snap.pending).toBe(2);
    expect(snap.inflight).toBe(0);
  });

  it('records time-to-first-visible-chunk only once', () => {
    const t = new StreamingProgressTracker(['a', 'b']);
    t.markLoaded('a', true, 250);
    t.markLoaded('b', true, 500);
    expect(t.snapshot().timeToFirstVisibleMs).toBe(250);
  });

  it('records time-to-first-frame independently', () => {
    const t = new StreamingProgressTracker(['a']);
    t.markFirstFrame(300);
    expect(t.snapshot().timeToFirstFrameMs).toBe(300);
  });

  it('ignores marks on unknown chunk ids (no throw)', () => {
    const t = new StreamingProgressTracker(['a']);
    expect(() => t.markLoaded('unknown', true, 100)).not.toThrow();
    expect(t.snapshot().loaded).toBe(0);
  });
});
