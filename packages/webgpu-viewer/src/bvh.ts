/**
 * A small bounding-volume hierarchy over scene-object AABBs, used to make
 * picking O(log n) instead of O(n). v1 picking walked all 12k object AABBs per
 * click; on large interiors that is both slow and a main-thread hitch. The BVH
 * is built once (lazily, on first pick) from the already-decoded object bounds
 * and reused until the object set changes.
 *
 * Median-split on the longest centroid axis. Leaves hold up to LEAF_SIZE
 * objects. Traversal prunes any subtree whose box is farther than the best hit
 * so far, and tests leaf objects with the exact same `rayIntersectAabb` the
 * brute-force path used — so a BVH raycast returns the identical closest object,
 * just visiting far fewer of them.
 */
import { rayIntersectAabb, type Ray } from './math';
import type { Bounds } from '@viewmark/scene';

type Vec3 = [number, number, number];

type BvhNode =
  | { leaf: true; min: Vec3; max: Vec3; objects: number[] }
  | { leaf: false; min: Vec3; max: Vec3; left: BvhNode; right: BvhNode };

export type Bvh = { root: BvhNode | null; count: number };

/** Objects with an AABB — the subset of SceneObject the BVH needs. */
export type AabbObject = { bounds: Bounds };

const LEAF_SIZE = 4;

export function buildBvh(objects: readonly AabbObject[]): Bvh {
  const count = objects.length;
  if (count === 0) return { root: null, count: 0 };

  // Precompute centroids once; the builder reorders an index array, never the
  // objects themselves.
  const cx = new Float64Array(count);
  const cy = new Float64Array(count);
  const cz = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const c = objects[i]!.bounds.center;
    cx[i] = c.x;
    cy[i] = c.y;
    cz[i] = c.z;
  }

  const indices = new Array<number>(count);
  for (let i = 0; i < count; i++) indices[i] = i;

  const build = (lo: number, hi: number): BvhNode => {
    // AABB over objects[lo..hi).
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = lo; i < hi; i++) {
      const b = objects[indices[i]!]!.bounds;
      if (b.min.x < min[0]) min[0] = b.min.x;
      if (b.min.y < min[1]) min[1] = b.min.y;
      if (b.min.z < min[2]) min[2] = b.min.z;
      if (b.max.x > max[0]) max[0] = b.max.x;
      if (b.max.y > max[1]) max[1] = b.max.y;
      if (b.max.z > max[2]) max[2] = b.max.z;
    }

    const n = hi - lo;
    if (n <= LEAF_SIZE) {
      return { leaf: true, min, max, objects: indices.slice(lo, hi) };
    }

    // Longest axis of the centroid bounds.
    const cmin: Vec3 = [Infinity, Infinity, Infinity];
    const cmax: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = lo; i < hi; i++) {
      const j = indices[i]!;
      if (cx[j]! < cmin[0]) cmin[0] = cx[j]!;
      if (cy[j]! < cmin[1]) cmin[1] = cy[j]!;
      if (cz[j]! < cmin[2]) cmin[2] = cz[j]!;
      if (cx[j]! > cmax[0]) cmax[0] = cx[j]!;
      if (cy[j]! > cmax[1]) cmax[1] = cy[j]!;
      if (cz[j]! > cmax[2]) cmax[2] = cz[j]!;
    }
    const ext: Vec3 = [cmax[0] - cmin[0], cmax[1] - cmin[1], cmax[2] - cmin[2]];
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
    const key = axis === 0 ? cx : axis === 1 ? cy : cz;

    // Median split. Sort the index slice by centroid on the chosen axis, then
    // split in the middle — robust even when all centroids coincide (the split
    // is positional, so recursion always shrinks).
    const slice = indices.slice(lo, hi).sort((a, b) => key[a]! - key[b]!);
    for (let i = lo; i < hi; i++) indices[i] = slice[i - lo]!;
    const mid = lo + (n >> 1);

    return { leaf: false, min, max, left: build(lo, mid), right: build(mid, hi) };
  };

  return { root: build(0, count), count };
}

/**
 * Closest object hit by `ray`, or null. `objects` must be the same array the
 * BVH was built from (the BVH stores indices into it).
 */
export function raycastBvh(
  bvh: Bvh,
  objects: readonly AabbObject[],
  ray: Ray,
): { index: number; t: number } | null {
  if (!bvh.root) return null;
  let bestT = Infinity;
  let bestIdx = -1;

  const stack: BvhNode[] = [bvh.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const near = boxNearestT(ray, node.min, node.max);
    // Miss, or the whole box is farther than the best hit → prune the subtree.
    if (near === null || near > bestT) continue;
    if (node.leaf) {
      for (const i of node.objects) {
        const t = rayIntersectAabb(ray, objects[i]!.bounds);
        if (t !== null && t < bestT) {
          bestT = t;
          bestIdx = i;
        }
      }
    } else {
      stack.push(node.left, node.right);
    }
  }
  return bestIdx >= 0 ? { index: bestIdx, t: bestT } : null;
}

/**
 * Nearest ray-vs-box distance along the ray (slab method): the entry distance
 * when the origin is outside, 0 when inside, or null on a miss. A conservative
 * lower bound on the distance to anything inside the box — safe for pruning.
 */
function boxNearestT(ray: Ray, min: Vec3, max: Vec3): number | null {
  let tmin = -Infinity;
  let tmax = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const o = ray.origin[axis as 0 | 1 | 2];
    const inv = 1 / ray.direction[axis as 0 | 1 | 2];
    const t1 = (min[axis]! - o) * inv;
    const t2 = (max[axis]! - o) * inv;
    const tlo = Math.min(t1, t2);
    const thi = Math.max(t1, t2);
    if (tlo > tmin) tmin = tlo;
    if (thi < tmax) tmax = thi;
    if (tmax < tmin) return null;
  }
  if (tmax < 0) return null;
  return tmin >= 0 ? tmin : 0;
}
