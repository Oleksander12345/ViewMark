import type { Bounds } from '@viewmark/scene';

import {
  mat4Identity,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  type Vec3,
} from './math';

/**
 * Spherical-orbit camera. Pure state + view/projection builder — no
 * pointer events; the viewer wires the canvas listeners.
 *
 * Conventions:
 *   - Right-handed, Y-up.
 *   - Theta is azimuth around Y (radians), 0 looks down +Z.
 *   - Phi is polar angle from +Y, in (0, π).
 *   - Radius is distance from `target`.
 */
export type OrbitCameraState = {
  target: Vec3;
  radius: number;
  /** Azimuth. */
  theta: number;
  /** Polar angle from +Y, clamped to (epsilon, π - epsilon). */
  phi: number;
  fovYDeg: number;
  near: number;
  far: number;
};

export const DEFAULT_CAMERA: OrbitCameraState = {
  target: [0, 0, 0],
  radius: 5,
  theta: -Math.PI / 4,
  phi: Math.PI / 2.6,
  fovYDeg: 50,
  near: 0.05,
  far: 1000,
};

export function defaultCamera(): OrbitCameraState {
  return {
    ...DEFAULT_CAMERA,
    target: [...DEFAULT_CAMERA.target],
  };
}

/** Frame the camera on a scene's bounds so the whole model is visible. */
export function frameOnBounds(camera: OrbitCameraState, bounds: Bounds): OrbitCameraState {
  const diag = bounds.diagonal || 1;
  const fovY = (camera.fovYDeg * Math.PI) / 180;
  // Distance for the bounding sphere to fit vertically; +20% breathing room.
  const dist = (diag * 0.5) / Math.tan(fovY / 2);
  return {
    ...camera,
    target: [bounds.center.x, bounds.center.y, bounds.center.z],
    radius: Math.max(diag * 0.05, dist * 1.2),
    far: Math.max(camera.far, diag * 50),
  };
}

export function computeEye(camera: OrbitCameraState): Vec3 {
  const sinPhi = Math.sin(camera.phi);
  const cosPhi = Math.cos(camera.phi);
  return [
    camera.target[0] + camera.radius * sinPhi * Math.cos(camera.theta),
    camera.target[1] + camera.radius * cosPhi,
    camera.target[2] + camera.radius * sinPhi * Math.sin(camera.theta),
  ];
}

const _proj = new Float32Array(16);
const _view = new Float32Array(16);
const _vp = new Float32Array(16);

/**
 * Compute `viewProjection` for the given camera + viewport. Returns the
 * shared internal buffer; copy if the caller needs to keep it.
 */
export function computeViewProjection(
  camera: OrbitCameraState,
  viewportWidth: number,
  viewportHeight: number,
): { vp: Float32Array; view: Float32Array; proj: Float32Array; eye: Vec3 } {
  const aspect = viewportWidth / Math.max(1, viewportHeight);
  const fovY = (camera.fovYDeg * Math.PI) / 180;
  mat4Perspective(fovY, aspect, camera.near, camera.far, _proj);

  const eye = computeEye(camera);
  mat4LookAt(eye, camera.target, [0, 1, 0], _view);

  mat4Multiply(_proj, _view, _vp);

  return { vp: _vp, view: _view, proj: _proj, eye };
}

/** Identity helper used when the viewer hasn't loaded a model yet. */
export function identityVP(): Float32Array {
  return mat4Identity();
}

// ---------------------------------------------------------------------------
// Input deltas (orbit / pan / zoom)
// ---------------------------------------------------------------------------

const PHI_EPSILON = 0.01;

export function orbit(camera: OrbitCameraState, dx: number, dy: number): OrbitCameraState {
  return {
    ...camera,
    theta: camera.theta - dx,
    phi: clamp(camera.phi - dy, PHI_EPSILON, Math.PI - PHI_EPSILON),
  };
}

export function dolly(camera: OrbitCameraState, factor: number): OrbitCameraState {
  return {
    ...camera,
    radius: Math.max(camera.near * 2, camera.radius * factor),
  };
}

export function pan(camera: OrbitCameraState, dxWorld: number, dyWorld: number): OrbitCameraState {
  // Move target along the camera's right + up axes (computed on the fly).
  const sinPhi = Math.sin(camera.phi);
  const cosPhi = Math.cos(camera.phi);
  const forward: Vec3 = [
    sinPhi * Math.cos(camera.theta),
    cosPhi,
    sinPhi * Math.sin(camera.theta),
  ];
  // World up = (0,1,0); right = forward × up; recompute up' = right × forward.
  const right: Vec3 = normaliseInline([
    forward[2] * 1 - forward[1] * 0,
    forward[0] * 0 - forward[2] * 0,
    forward[1] * 0 - forward[0] * 1,
  ]);
  const upWorld: Vec3 = normaliseInline([
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ]);
  return {
    ...camera,
    target: [
      camera.target[0] + right[0] * dxWorld + upWorld[0] * dyWorld,
      camera.target[1] + right[1] * dxWorld + upWorld[1] * dyWorld,
      camera.target[2] + right[2] * dxWorld + upWorld[2] * dyWorld,
    ],
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normaliseInline(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
