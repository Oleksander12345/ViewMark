import { Vector3, type AbstractMesh, type ArcRotateCamera, type Scene } from '@babylonjs/core';

export type SceneBounds = {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
  center: { x: number; y: number; z: number };
  size: { x: number; y: number; z: number };
  /** Length of the bounding box diagonal. Cheap proxy for "model scale". */
  diagonal: number;
  /** Whether any geometry contributed to the bounds (false → empty scene). */
  hasGeometry: boolean;
};

/**
 * Aggregate world-space bounds across all visible meshes in the scene.
 *
 * Babylon's glTF importer creates a `__root__` meta-mesh that has no geometry
 * of its own and a huge default bounding box; we filter it out by requiring
 * a non-zero vertex count.
 */
export function computeSceneBounds(scene: Scene): SceneBounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasGeometry = false;

  for (const mesh of scene.meshes) {
    if (!isRenderableMesh(mesh)) continue;
    const info = mesh.getBoundingInfo();
    const bb = info.boundingBox;
    const lo = bb.minimumWorld;
    const hi = bb.maximumWorld;
    if (lo.x < minX) minX = lo.x;
    if (lo.y < minY) minY = lo.y;
    if (lo.z < minZ) minZ = lo.z;
    if (hi.x > maxX) maxX = hi.x;
    if (hi.y > maxY) maxY = hi.y;
    if (hi.z > maxZ) maxZ = hi.z;
    hasGeometry = true;
  }

  if (!hasGeometry) {
    // Empty scene fallback — a unit cube centered on the origin keeps the
    // camera from going to infinity.
    return {
      min: { x: -0.5, y: -0.5, z: -0.5 },
      max: { x: 0.5, y: 0.5, z: 0.5 },
      center: { x: 0, y: 0, z: 0 },
      size: { x: 1, y: 1, z: 1 },
      diagonal: Math.sqrt(3),
      hasGeometry: false,
    };
  }

  const size = { x: maxX - minX, y: maxY - minY, z: maxZ - minZ };
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    size,
    diagonal: Math.sqrt(size.x ** 2 + size.y ** 2 + size.z ** 2),
    hasGeometry: true,
  };
}

export function isRenderableMesh(mesh: AbstractMesh): boolean {
  // Skip the glTF __root__ holder and anything without geometry.
  if (mesh.name === '__root__') return false;
  const verts = typeof mesh.getTotalVertices === 'function' ? mesh.getTotalVertices() : 0;
  return verts > 0;
}

export type FrameCameraOptions = {
  /** Camera angle around the model (radians). Default: ¾ view from front. */
  alpha?: number;
  /** Camera elevation above the model (radians). Default: ~35°. */
  beta?: number;
  /**
   * Multiplier applied to the diagonal when picking the camera distance.
   * Tune higher for "zoomed out", lower for "tight crop".
   */
  radiusFactor?: number;
};

/**
 * Reframe the orbit camera around the current scene bounds.
 *
 * Handles three failure modes that bit us in the first MAX POC:
 *  - the camera faced one face of a small cube, so the model looked flat;
 *  - the radius was hard-coded so very small / very large models broke;
 *  - the near/far planes were stale, clipping geometry on rebound.
 */
export function frameCameraOnBounds(
  camera: ArcRotateCamera,
  bounds: SceneBounds,
  opts: FrameCameraOptions = {},
): void {
  const alpha = opts.alpha ?? -Math.PI / 4;
  const beta = opts.beta ?? Math.PI / 2.6; // ~1.21rad = ~69° — slight downward angle
  const factor = opts.radiusFactor ?? 1.8;

  // Diagonal can be very small (e.g. a 0.1m primitive). Floor it so the
  // orbit limits and wheel deltas stay usable.
  const baseRadius = Math.max(bounds.diagonal * factor, 0.5);

  camera.target = new Vector3(bounds.center.x, bounds.center.y, bounds.center.z);
  camera.alpha = alpha;
  camera.beta = beta;
  camera.radius = baseRadius;

  // Scale interaction limits with the model so a millimeter-sized scene and
  // a 100m scene both feel right.
  camera.lowerRadiusLimit = Math.max(baseRadius * 0.05, 0.05);
  camera.upperRadiusLimit = baseRadius * 20;
  camera.minZ = Math.max(baseRadius * 0.001, 0.01);
  camera.maxZ = baseRadius * 200;
  camera.wheelDeltaPercentage = 0.01;
}
