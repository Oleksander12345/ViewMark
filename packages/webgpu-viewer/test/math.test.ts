import { describe, expect, it } from 'vitest';

import {
  aabbIntersectsFrustum,
  extractFrustumPlanes,
  mat4Invert,
  projectWorldToScreen,
  rayIntersectAabb,
} from '../src/math';
import { computeViewProjection, defaultCamera, frameOnBounds } from '../src/camera';

describe('projectWorldToScreen', () => {
  it('projects the camera target to the centre of the canvas', () => {
    const camera = defaultCamera();
    const { vp } = computeViewProjection(camera, 800, 600);
    const p = projectWorldToScreen(vp, camera.target, 800, 600);
    expect(p.visible).toBe(true);
    expect(p.x).toBeCloseTo(400, 0);
    expect(p.y).toBeCloseTo(300, 0);
  });

  it('reports points behind the camera as invisible', () => {
    const camera = {
      ...defaultCamera(),
      target: [0, 0, 0] as [number, number, number],
      radius: 1,
      theta: 0,
      phi: Math.PI / 2,
    };
    const { vp } = computeViewProjection(camera, 200, 200);
    // A point far behind the camera (opposite direction of view) should be invisible.
    const p = projectWorldToScreen(vp, [0, 0, 50], 200, 200);
    expect(p.visible).toBe(false);
  });
});

describe('frameOnBounds', () => {
  it('frames a unit box and places target at centre', () => {
    const cam = frameOnBounds(defaultCamera(), {
      min: { x: -1, y: -1, z: -1 },
      max: { x: 1, y: 1, z: 1 },
      center: { x: 0, y: 0, z: 0 },
      size: { x: 2, y: 2, z: 2 },
      diagonal: Math.sqrt(12),
    });
    expect(cam.target).toEqual([0, 0, 0]);
    expect(cam.radius).toBeGreaterThan(0);
  });
});

describe('rayIntersectAabb', () => {
  const unit = {
    min: { x: -1, y: -1, z: -1 },
    max: { x: 1, y: 1, z: 1 },
    center: { x: 0, y: 0, z: 0 },
    size: { x: 2, y: 2, z: 2 },
    diagonal: Math.sqrt(12),
  };

  it('returns entry distance for a hit', () => {
    const t = rayIntersectAabb({ origin: [0, 0, -5], direction: [0, 0, 1] }, unit);
    expect(t).not.toBeNull();
    expect(t!).toBeCloseTo(4);
  });

  it('returns null for a miss', () => {
    const t = rayIntersectAabb({ origin: [5, 5, -5], direction: [0, 0, 1] }, unit);
    expect(t).toBeNull();
  });

  it('returns null for a ray pointed away from the box', () => {
    const t = rayIntersectAabb({ origin: [0, 0, -5], direction: [0, 0, -1] }, unit);
    expect(t).toBeNull();
  });
});

describe('frustum culling', () => {
  it('keeps an AABB inside the view', () => {
    const cam = defaultCamera();
    const { vp } = computeViewProjection(cam, 200, 200);
    const planes = extractFrustumPlanes(vp);
    const inside = {
      min: { x: cam.target[0] - 0.5, y: cam.target[1] - 0.5, z: cam.target[2] - 0.5 },
      max: { x: cam.target[0] + 0.5, y: cam.target[1] + 0.5, z: cam.target[2] + 0.5 },
      center: { x: cam.target[0], y: cam.target[1], z: cam.target[2] },
      size: { x: 1, y: 1, z: 1 },
      diagonal: Math.sqrt(3),
    };
    expect(aabbIntersectsFrustum(inside, planes)).toBe(true);
  });

  it('culls an AABB clearly behind the camera', () => {
    const cam = defaultCamera();
    const { vp, eye } = computeViewProjection(cam, 200, 200);
    const planes = extractFrustumPlanes(vp);
    // Place the box far past the camera in the *opposite* direction of the target.
    const dirAway = [eye[0] - cam.target[0], eye[1] - cam.target[1], eye[2] - cam.target[2]];
    const dx = dirAway[0]! * 100;
    const dy = dirAway[1]! * 100;
    const dz = dirAway[2]! * 100;
    const farBehind = {
      min: { x: eye[0] + dx - 1, y: eye[1] + dy - 1, z: eye[2] + dz - 1 },
      max: { x: eye[0] + dx + 1, y: eye[1] + dy + 1, z: eye[2] + dz + 1 },
      center: { x: eye[0] + dx, y: eye[1] + dy, z: eye[2] + dz },
      size: { x: 2, y: 2, z: 2 },
      diagonal: Math.sqrt(12),
    };
    expect(aabbIntersectsFrustum(farBehind, planes)).toBe(false);
  });
});

describe('mat4Invert', () => {
  it('inverts identity to identity', () => {
    const id = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const out = new Float32Array(16);
    mat4Invert(id, out);
    expect(Array.from(out)).toEqual(Array.from(id));
  });
});
