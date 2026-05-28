import { Color3, DirectionalLight, HemisphericLight, Vector3, type Scene } from '@babylonjs/core';

export type LightingOptions = {
  /** Disable the directional rim light (e.g. for flat preview). */
  directional?: boolean;
  /** Sun direction. Default points down-forward. */
  sunDirection?: Vector3;
};

/**
 * Two-light setup that reads as "3D" for interior scenes without looking
 * cartoonish: a soft hemispheric fill + a single directional rim.
 *
 * Avoids PBR-heavy environment lighting because most converted .max scenes
 * arrive without IBL setup; for a final polish we'll attach an HDRI later.
 */
export function addDefaultLighting(scene: Scene, opts: LightingOptions = {}): void {
  const hemi = new HemisphericLight('viewmark.hemi', new Vector3(0, 1, 0), scene);
  hemi.intensity = 0.85;
  hemi.diffuse = new Color3(1, 1, 0.97);
  hemi.groundColor = new Color3(0.32, 0.34, 0.4);

  if (opts.directional !== false) {
    const dir = opts.sunDirection ?? new Vector3(-0.4, -1, -0.6);
    const sun = new DirectionalLight('viewmark.sun', dir, scene);
    sun.intensity = 0.6;
    sun.diffuse = new Color3(1, 0.97, 0.9);
  }
}
