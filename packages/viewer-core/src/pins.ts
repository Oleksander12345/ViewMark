import { Matrix, Vector3, type Scene } from '@babylonjs/core';

export type ScreenPin = {
  id: string;
  x: number;
  y: number;
  visible: boolean;
};

export type PinSource = {
  id: string;
  position: { x: number; y: number; z: number };
};

/**
 * Project a list of 3D pin positions to 2D screen-space coordinates so the
 * caller (typically a React overlay) can render DOM markers over the canvas.
 */
export function projectPins(scene: Scene, pins: PinSource[]): ScreenPin[] {
  const engine = scene.getEngine();
  const camera = scene.activeCamera;
  if (!camera) return [];

  const width = engine.getRenderWidth();
  const height = engine.getRenderHeight();
  const transform = scene.getTransformMatrix();
  const viewport = camera.viewport.toGlobal(width, height);
  const identity = Matrix.Identity();

  return pins.map((pin) => {
    const v = Vector3.Project(
      new Vector3(pin.position.x, pin.position.y, pin.position.z),
      identity,
      transform,
      viewport,
    );
    // z within [0,1] means in front of the camera; >=1 means behind.
    const visible = v.z > 0 && v.z < 1;
    return { id: pin.id, x: v.x, y: v.y, visible };
  });
}
