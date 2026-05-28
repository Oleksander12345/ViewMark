import type { PerMeshBounds } from './types';

export type AabbOverlap = {
  size: { x: number; y: number; z: number };
  volume: number;
  center: { x: number; y: number; z: number };
};

/**
 * Compute axis-aligned bounding-box overlap between two `PerMeshBounds`.
 *
 * Returns `null` when the boxes don't actually overlap (any axis gap > 0).
 * Touching faces (gap == 0) also return `null` — we don't want
 * touching-but-not-intersecting pairs to flood the rule output.
 */
export function intersectAabb(
  a: PerMeshBounds,
  b: PerMeshBounds,
): AabbOverlap | null {
  const minX = Math.max(a.min.x, b.min.x);
  const minY = Math.max(a.min.y, b.min.y);
  const minZ = Math.max(a.min.z, b.min.z);
  const maxX = Math.min(a.max.x, b.max.x);
  const maxY = Math.min(a.max.y, b.max.y);
  const maxZ = Math.min(a.max.z, b.max.z);

  const sx = maxX - minX;
  const sy = maxY - minY;
  const sz = maxZ - minZ;

  if (sx <= 0 || sy <= 0 || sz <= 0) return null;

  return {
    size: { x: sx, y: sy, z: sz },
    volume: sx * sy * sz,
    center: {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      z: (minZ + maxZ) / 2,
    },
  };
}

/**
 * Case-insensitive substring match against any of the keywords.
 * Used to gate furniture / wall / ceiling / etc. rules without committing
 * to a full taxonomy.
 */
export function nameMatchesAny(name: string, keywords: readonly string[]): boolean {
  if (!name) return false;
  const lower = name.toLowerCase();
  for (const k of keywords) {
    if (lower.includes(k)) return true;
  }
  return false;
}

export function aabbVolume(b: PerMeshBounds): number {
  return b.size.x * b.size.y * b.size.z;
}
