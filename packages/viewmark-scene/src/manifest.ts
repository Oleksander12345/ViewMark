import {
  BoundsSchema,
  SCENE_PACKAGE_VERSION,
  SceneManifestSchema,
  SceneObjectsTableSchema,
  type Bounds,
  type SceneManifest,
  type SceneObjectsTable,
} from './types';

/**
 * Strict parse of a manifest blob. Throws with a Zod-friendly message
 * on schema failure. Use over raw JSON.parse so a corrupt manifest
 * surfaces a clear error in the worker / viewer.
 */
export function parseManifest(input: unknown): SceneManifest {
  return SceneManifestSchema.parse(input);
}

/**
 * Permissive parse: returns `null` instead of throwing. Used by the
 * viewer route where a corrupt manifest should fall back to the GLB
 * preview rather than crash the page.
 */
export function tryParseManifest(input: unknown): SceneManifest | null {
  const r = SceneManifestSchema.safeParse(input);
  return r.success ? r.data : null;
}

/**
 * Strict parse of the objects sidecar (`objects.json`). Mirrors
 * {@link parseManifest} for the split-out object table.
 */
export function parseObjectsTable(input: unknown): SceneObjectsTable {
  return SceneObjectsTableSchema.parse(input);
}

/**
 * Resolve the effective object table for a manifest, regardless of layout:
 *   - legacy package → inline `manifest.objects`.
 *   - split package  → caller must have fetched the sidecar; pass it as
 *     `sidecar`. When `objectsUri` is set but no sidecar is supplied yet,
 *     returns `[]` (objects not loaded — picking stays disabled until then).
 */
export function resolveObjects(
  manifest: SceneManifest,
  sidecar?: SceneObjectsTable | null,
): SceneObjectsTable {
  if (manifest.objectsUri) return sidecar ?? [];
  return manifest.objects;
}

/**
 * Combine N bounds into one enclosing bounds. Returns an "empty" bounds
 * centered at origin when called with no inputs — easier than every
 * caller having to special-case empty scenes.
 */
export function unionBounds(boxes: ReadonlyArray<Bounds>): Bounds {
  if (boxes.length === 0) {
    return {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 },
      center: { x: 0, y: 0, z: 0 },
      size: { x: 0, y: 0, z: 0 },
      diagonal: 0,
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const b of boxes) {
    if (b.min.x < minX) minX = b.min.x;
    if (b.min.y < minY) minY = b.min.y;
    if (b.min.z < minZ) minZ = b.min.z;
    if (b.max.x > maxX) maxX = b.max.x;
    if (b.max.y > maxY) maxY = b.max.y;
    if (b.max.z > maxZ) maxZ = b.max.z;
  }
  return finalizeBounds(minX, minY, minZ, maxX, maxY, maxZ);
}

/** Compute bounds for a flat XYZ positions array. */
export function computeBoundsFromPositions(positions: Float32Array): Bounds {
  if (positions.length === 0) return unionBounds([]);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return finalizeBounds(minX, minY, minZ, maxX, maxY, maxZ);
}

function finalizeBounds(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): Bounds {
  const sizeX = maxX - minX;
  const sizeY = maxY - minY;
  const sizeZ = maxZ - minZ;
  return BoundsSchema.parse({
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    size: { x: sizeX, y: sizeY, z: sizeZ },
    diagonal: Math.hypot(sizeX, sizeY, sizeZ),
  });
}

export const CURRENT_MANIFEST_VERSION = SCENE_PACKAGE_VERSION;
