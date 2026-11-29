import type { Bounds } from '@viewmark/scene';

/**
 * Tiny math kernel for the WebGPU viewer.
 *
 * Pure functions, no DOM/GPU dependencies — so they're unit-testable in
 * a Node vitest environment without any browser shim.
 *
 * All 4×4 matrices are stored column-major (WebGPU/WGSL convention) as
 * length-16 Float32Array. All vec3 are length-3 Float32Array.
 */

export type Vec3 = [number, number, number];

export function vec3(x: number, y: number, z: number): Vec3 {
  return [x, y, z];
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vec3Length(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

export function vec3Normalize(v: Vec3): Vec3 {
  const l = vec3Length(v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function vec3Cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function vec3Dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// ---------------------------------------------------------------------------
// Matrix builders (column-major)
// ---------------------------------------------------------------------------

export function mat4Identity(out: Float32Array = new Float32Array(16)): Float32Array {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

/**
 * Right-handed perspective matrix mapped to WebGPU's clip-space depth
 * range of [0, 1] (not OpenGL's [-1, 1]). Using the wrong depth range
 * gives a viewer that "renders nothing" — a classic gotcha.
 */
export function mat4Perspective(
  fovYRad: number,
  aspect: number,
  near: number,
  far: number,
  out: Float32Array = new Float32Array(16),
): Float32Array {
  const f = 1 / Math.tan(fovYRad / 2);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = far / (near - far);
  out[11] = -1;
  out[14] = (near * far) / (near - far);
  return out;
}

/** Right-handed lookAt → view matrix. */
export function mat4LookAt(
  eye: Vec3,
  target: Vec3,
  up: Vec3,
  out: Float32Array = new Float32Array(16),
): Float32Array {
  const z = vec3Normalize(vec3Sub(eye, target));
  const x = vec3Normalize(vec3Cross(up, z));
  const y = vec3Cross(z, x);

  out[0] = x[0];
  out[1] = y[0];
  out[2] = z[0];
  out[3] = 0;
  out[4] = x[1];
  out[5] = y[1];
  out[6] = z[1];
  out[7] = 0;
  out[8] = x[2];
  out[9] = y[2];
  out[10] = z[2];
  out[11] = 0;
  out[12] = -vec3Dot(x, eye);
  out[13] = -vec3Dot(y, eye);
  out[14] = -vec3Dot(z, eye);
  out[15] = 1;
  return out;
}

export function mat4Multiply(
  a: Float32Array,
  b: Float32Array,
  out: Float32Array = new Float32Array(16),
): Float32Array {
  // out = a * b, both column-major
  const a00 = a[0]!,
    a01 = a[1]!,
    a02 = a[2]!,
    a03 = a[3]!;
  const a10 = a[4]!,
    a11 = a[5]!,
    a12 = a[6]!,
    a13 = a[7]!;
  const a20 = a[8]!,
    a21 = a[9]!,
    a22 = a[10]!,
    a23 = a[11]!;
  const a30 = a[12]!,
    a31 = a[13]!,
    a32 = a[14]!,
    a33 = a[15]!;
  for (let i = 0; i < 4; i++) {
    const b0 = b[i * 4]!,
      b1 = b[i * 4 + 1]!,
      b2 = b[i * 4 + 2]!,
      b3 = b[i * 4 + 3]!;
    out[i * 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[i * 4 + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[i * 4 + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[i * 4 + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Projection: world → screen (used by the pin overlay)
// ---------------------------------------------------------------------------

export type ScreenPoint = {
  /** CSS pixel coordinates, origin at canvas top-left. */
  x: number;
  y: number;
  /** True when the point is in front of the camera AND inside [-1,1] NDC XY. */
  visible: boolean;
};

/**
 * Project a world point through a viewProjection matrix into CSS pixels.
 *
 * `canvasWidth` / `canvasHeight` are in CSS pixels (not backing-store
 * pixels). Behind-camera and out-of-frame points return `visible: false`
 * so the caller can hide the corresponding pin element with `display: none`.
 */
export function projectWorldToScreen(
  vp: Float32Array,
  worldPosition: Vec3,
  canvasWidth: number,
  canvasHeight: number,
): ScreenPoint {
  const [x, y, z] = worldPosition;
  const clipX = vp[0]! * x + vp[4]! * y + vp[8]! * z + vp[12]!;
  const clipY = vp[1]! * x + vp[5]! * y + vp[9]! * z + vp[13]!;
  const clipZ = vp[2]! * x + vp[6]! * y + vp[10]! * z + vp[14]!;
  const clipW = vp[3]! * x + vp[7]! * y + vp[11]! * z + vp[15]!;

  if (clipW <= 0) {
    return { x: 0, y: 0, visible: false };
  }

  const ndcX = clipX / clipW;
  const ndcY = clipY / clipW;
  const ndcZ = clipZ / clipW;

  const visible = ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1 && ndcZ >= 0 && ndcZ <= 1;
  return {
    x: (ndcX * 0.5 + 0.5) * canvasWidth,
    y: (1 - (ndcY * 0.5 + 0.5)) * canvasHeight,
    visible,
  };
}

// ---------------------------------------------------------------------------
// AABB raycast (object picking)
// ---------------------------------------------------------------------------

export type Ray = {
  origin: Vec3;
  /** Unit-length direction in world space. */
  direction: Vec3;
};

/**
 * Slab-method ray vs AABB. Returns the entry distance (`t`) when the ray
 * starts outside and enters the box, the exit distance when the ray
 * starts inside, or `null` when the ray misses entirely.
 */
export function rayIntersectAabb(ray: Ray, bounds: Bounds): number | null {
  const inv = [1 / ray.direction[0], 1 / ray.direction[1], 1 / ray.direction[2]];
  let tmin = -Infinity;
  let tmax = Infinity;

  for (let axis = 0; axis < 3; axis++) {
    const oc = ray.origin[axis as 0 | 1 | 2];
    const min = axis === 0 ? bounds.min.x : axis === 1 ? bounds.min.y : bounds.min.z;
    const max = axis === 0 ? bounds.max.x : axis === 1 ? bounds.max.y : bounds.max.z;
    const t1 = (min - oc) * inv[axis]!;
    const t2 = (max - oc) * inv[axis]!;
    const tlo = Math.min(t1, t2);
    const thi = Math.max(t1, t2);
    if (tlo > tmin) tmin = tlo;
    if (thi < tmax) tmax = thi;
    if (tmax < tmin) return null;
  }
  if (tmax < 0) return null;
  return tmin >= 0 ? tmin : tmax;
}

/**
 * Build a world-space ray from a CSS pixel coordinate using an inverted
 * viewProjection. Caller passes the canvas size in CSS pixels.
 */
export function makePickingRay(
  invVp: Float32Array,
  cameraEye: Vec3,
  pixelX: number,
  pixelY: number,
  canvasWidth: number,
  canvasHeight: number,
): Ray {
  const ndcX = (pixelX / canvasWidth) * 2 - 1;
  const ndcY = 1 - (pixelY / canvasHeight) * 2;
  // Far-plane point in NDC; convert with z=1 (WebGPU clip range).
  const far = transformWithDivide(invVp, ndcX, ndcY, 1);
  return {
    origin: cameraEye,
    direction: vec3Normalize(vec3Sub(far, cameraEye)),
  };
}

function transformWithDivide(m: Float32Array, x: number, y: number, z: number): Vec3 {
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  const px = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w;
  const py = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w;
  const pz = (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / w;
  return [px, py, pz];
}

/**
 * General 4×4 inverse. Adapted from glMatrix; the renderer uses it once
 * per pointer event so the perf cost is invisible.
 */
export function mat4Invert(
  m: Float32Array,
  out: Float32Array = new Float32Array(16),
): Float32Array {
  const a00 = m[0]!,
    a01 = m[1]!,
    a02 = m[2]!,
    a03 = m[3]!;
  const a10 = m[4]!,
    a11 = m[5]!,
    a12 = m[6]!,
    a13 = m[7]!;
  const a20 = m[8]!,
    a21 = m[9]!,
    a22 = m[10]!,
    a23 = m[11]!;
  const a30 = m[12]!,
    a31 = m[13]!,
    a32 = m[14]!,
    a33 = m[15]!;

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) {
    return mat4Identity(out);
  }
  det = 1 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

// ---------------------------------------------------------------------------
// Frustum culling (chunk-level)
// ---------------------------------------------------------------------------

export type FrustumPlanes = Float32Array; // 6 × vec4 (a, b, c, d), total 24 floats

/**
 * Extract the 6 clip planes from a column-major viewProjection matrix.
 * Plane order: left, right, bottom, top, near, far.
 * Each plane is stored as (a, b, c, d) where ax+by+cz+d ≥ 0 means the
 * point is on the visible side after normalization.
 */
export function extractFrustumPlanes(
  vp: Float32Array,
  out: FrustumPlanes = new Float32Array(24),
): FrustumPlanes {
  const m00 = vp[0]!,
    m01 = vp[1]!,
    m02 = vp[2]!,
    m03 = vp[3]!;
  const m10 = vp[4]!,
    m11 = vp[5]!,
    m12 = vp[6]!,
    m13 = vp[7]!;
  const m20 = vp[8]!,
    m21 = vp[9]!,
    m22 = vp[10]!,
    m23 = vp[11]!;
  const m30 = vp[12]!,
    m31 = vp[13]!,
    m32 = vp[14]!,
    m33 = vp[15]!;

  // Gribb / Hartmann row-extraction (adapted to column-major storage).
  setPlane(out, 0, m03 + m00, m13 + m10, m23 + m20, m33 + m30); // left
  setPlane(out, 1, m03 - m00, m13 - m10, m23 - m20, m33 - m30); // right
  setPlane(out, 2, m03 + m01, m13 + m11, m23 + m21, m33 + m31); // bottom
  setPlane(out, 3, m03 - m01, m13 - m11, m23 - m21, m33 - m31); // top
  setPlane(out, 4, m02, m12, m22, m32); // near (WebGPU [0,1])
  setPlane(out, 5, m03 - m02, m13 - m12, m23 - m22, m33 - m32); // far

  return out;
}

/**
 * Quick bounding-sphere vs frustum cull. Returns false only when the sphere is
 * fully outside some plane (false-negative-free, conservative). Used for
 * per-instance culling, where building an AABB per instance is wasteful.
 */
export function sphereIntersectsFrustum(
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  planes: FrustumPlanes,
): boolean {
  for (let i = 0; i < 6; i++) {
    const a = planes[i * 4]!;
    const b = planes[i * 4 + 1]!;
    const c = planes[i * 4 + 2]!;
    const d = planes[i * 4 + 3]!;
    if (a * cx + b * cy + c * cz + d < -radius) return false;
  }
  return true;
}

function setPlane(out: FrustumPlanes, i: number, a: number, b: number, c: number, d: number): void {
  const inv = 1 / Math.hypot(a, b, c);
  out[i * 4] = a * inv;
  out[i * 4 + 1] = b * inv;
  out[i * 4 + 2] = c * inv;
  out[i * 4 + 3] = d * inv;
}

/** Quick AABB vs frustum cull. False-negative-free, false-positive-acceptable. */
export function aabbIntersectsFrustum(bounds: Bounds, planes: FrustumPlanes): boolean {
  for (let i = 0; i < 6; i++) {
    const a = planes[i * 4]!;
    const b = planes[i * 4 + 1]!;
    const c = planes[i * 4 + 2]!;
    const d = planes[i * 4 + 3]!;
    // Pick the AABB corner that maximises the plane's signed distance.
    const px = a >= 0 ? bounds.max.x : bounds.min.x;
    const py = b >= 0 ? bounds.max.y : bounds.min.y;
    const pz = c >= 0 ? bounds.max.z : bounds.min.z;
    if (a * px + b * py + c * pz + d < 0) {
      return false; // AABB fully outside this plane → fully outside frustum
    }
  }
  return true;
}
