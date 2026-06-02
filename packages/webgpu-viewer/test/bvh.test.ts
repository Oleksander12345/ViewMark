import { describe, expect, it } from 'vitest';

import type { Bounds } from '@viewmark/scene';

import { buildBvh, raycastBvh, type AabbObject } from '../src/bvh';
import { rayIntersectAabb, vec3Normalize, type Ray } from '../src/math';

// Deterministic LCG so the fuzz comparison is reproducible.
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function makeObj(min: [number, number, number], max: [number, number, number]): AabbObject {
  const size = { x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] };
  const bounds: Bounds = {
    min: { x: min[0], y: min[1], z: min[2] },
    max: { x: max[0], y: max[1], z: max[2] },
    center: { x: (min[0] + max[0]) / 2, y: (min[1] + max[1]) / 2, z: (min[2] + max[2]) / 2 },
    size,
    diagonal: Math.hypot(size.x, size.y, size.z),
  };
  return { bounds };
}

/** Brute-force closest hit — the reference the BVH must match. */
function bruteForce(objects: AabbObject[], ray: Ray): { index: number; t: number } | null {
  let best: { index: number; t: number } | null = null;
  objects.forEach((o, i) => {
    const t = rayIntersectAabb(ray, o.bounds);
    if (t != null && (!best || t < best.t)) best = { index: i, t };
  });
  return best;
}

describe('bvh — picking acceleration', () => {
  it('returns null for an empty scene', () => {
    const bvh = buildBvh([]);
    expect(bvh.root).toBeNull();
    expect(raycastBvh(bvh, [], { origin: [0, 0, 0], direction: [0, 0, 1] })).toBeNull();
  });

  it('matches brute force on a fuzz of random scenes and rays', () => {
    const rand = lcg(0xC0FFEE);
    for (let scene = 0; scene < 20; scene++) {
      const n = 5 + Math.floor(rand() * 250);
      const objects: AabbObject[] = [];
      for (let i = 0; i < n; i++) {
        const cx = rand() * 200 - 100;
        const cy = rand() * 200 - 100;
        const cz = rand() * 200 - 100;
        const hx = 0.5 + rand() * 4;
        const hy = 0.5 + rand() * 4;
        const hz = 0.5 + rand() * 4;
        objects.push(makeObj([cx - hx, cy - hy, cz - hz], [cx + hx, cy + hy, cz + hz]));
      }
      const bvh = buildBvh(objects);
      expect(bvh.count).toBe(n);

      for (let r = 0; r < 30; r++) {
        // Mix of rays from outside and a few from inside the cloud.
        const origin: [number, number, number] = [
          rand() * 400 - 200,
          rand() * 400 - 200,
          rand() * 400 - 200,
        ];
        const dir = vec3Normalize([rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]);
        const ray: Ray = { origin, direction: dir };

        const brute = bruteForce(objects, ray);
        const fromBvh = raycastBvh(bvh, objects, ray);

        // Same hit/miss outcome, and the same closest distance (tie-break on
        // index can legitimately differ between methods, so compare distance).
        expect(Boolean(fromBvh)).toBe(Boolean(brute));
        if (brute && fromBvh) {
          expect(fromBvh.t).toBeCloseTo(brute.t, 5);
        }
      }
    }
  });

  it('finds the single closest box along a known ray', () => {
    const objects = [
      makeObj([9, -1, -1], [11, 1, 1]), // far
      makeObj([1, -1, -1], [3, 1, 1]), // near
      makeObj([4, -1, -1], [6, 1, 1]), // middle
    ];
    const bvh = buildBvh(objects);
    const hit = raycastBvh(bvh, objects, { origin: [-5, 0, 0], direction: [1, 0, 0] });
    expect(hit).not.toBeNull();
    expect(hit!.index).toBe(1); // the near box at x∈[1,3]
    expect(hit!.t).toBeCloseTo(6, 5); // distance from x=-5 to x=1
  });
});
