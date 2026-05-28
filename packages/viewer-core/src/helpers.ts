import {
  AxesViewer,
  Color3,
  Color4,
  MeshBuilder,
  StandardMaterial,
  Vector3,
  type Mesh,
  type Scene,
} from '@babylonjs/core';

import type { SceneBounds } from './framing';

export type DevHelperOptions = {
  grid?: boolean;
  axes?: boolean;
  /** Draw a wireframe box at the scene's world-space bounds. */
  boundingBox?: boolean;
};

export type DevHelpers = {
  dispose: () => void;
};

/**
 * Optional dev helpers. Off by default in production viewer; toggled on in
 * the share-link URL or via a dashboard preview pane.
 */
export function addDevHelpers(
  scene: Scene,
  bounds: SceneBounds,
  opts: DevHelperOptions = {},
): DevHelpers {
  const toDispose: Array<{ dispose: () => void }> = [];

  if (opts.grid) {
    const gridSize = Math.max(bounds.diagonal * 4, 4);
    const grid = MeshBuilder.CreateGround(
      'viewmark.grid',
      { width: gridSize, height: gridSize, subdivisions: 1 },
      scene,
    );
    grid.position.x = bounds.center.x;
    grid.position.z = bounds.center.z;
    grid.position.y = bounds.min.y;
    grid.isPickable = false;
    const mat = new StandardMaterial('viewmark.grid.mat', scene);
    mat.diffuseColor = new Color3(0.18, 0.2, 0.25);
    mat.alpha = 0.4;
    mat.wireframe = true;
    grid.material = mat;
    toDispose.push(grid as Mesh);
  }

  if (opts.axes) {
    const axes = new AxesViewer(scene, Math.max(bounds.diagonal * 0.2, 0.5));
    toDispose.push({ dispose: () => axes.dispose() });
  }

  if (opts.boundingBox && bounds.hasGeometry) {
    const box = MeshBuilder.CreateBox(
      'viewmark.bbox',
      { width: bounds.size.x, height: bounds.size.y, depth: bounds.size.z },
      scene,
    );
    box.position = new Vector3(bounds.center.x, bounds.center.y, bounds.center.z);
    box.isPickable = false;
    const mat = new StandardMaterial('viewmark.bbox.mat', scene);
    mat.wireframe = true;
    mat.emissiveColor = new Color3(0.4, 0.65, 1);
    mat.alpha = 0.5;
    box.material = mat;
    toDispose.push(box as Mesh);
  }

  return {
    dispose: () => {
      for (const item of toDispose) {
        try {
          item.dispose();
        } catch {
          /* ignore */
        }
      }
    },
  };
}

/**
 * Slightly nicer clear color than pure dark — soft gradient look thanks to
 * Babylon's clearColor alpha blending with the canvas backdrop.
 */
export function setStudioBackground(scene: Scene): void {
  scene.clearColor = new Color4(0.07, 0.08, 0.1, 1);
}
