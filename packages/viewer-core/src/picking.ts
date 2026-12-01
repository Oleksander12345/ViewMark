import type { ArcRotateCamera, Scene } from '@babylonjs/core';
import type { CameraSnapshot, CommentAnchor } from '@viewmark/shared';

/**
 * Convert a pointer-down event into a 3D anchor by raycasting against the
 * scene. Returns null if nothing was hit.
 */
export function pickAnchor(scene: Scene, camera: ArcRotateCamera): CommentAnchor | null {
  const pick = scene.pick(scene.pointerX, scene.pointerY);
  if (!pick || !pick.hit || !pick.pickedPoint) {
    return null;
  }
  const p = pick.pickedPoint;
  const n = pick.getNormal(true) ?? pick.getNormal(true, false);

  const snapshot: CameraSnapshot = {
    position: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
    target: { x: camera.target.x, y: camera.target.y, z: camera.target.z },
    fov: camera.fov,
  };

  return {
    meshName: pick.pickedMesh?.name ?? null,
    position: { x: p.x, y: p.y, z: p.z },
    normal: n ? { x: n.x, y: n.y, z: n.z } : null,
    camera: snapshot,
  };
}
