import { ArcRotateCamera, Engine, Scene, Vector3, WebGPUEngine } from '@babylonjs/core';

import { addDefaultLighting } from './lighting';
import { setStudioBackground } from './helpers';

export type ViewerEngine = {
  engine: Engine | WebGPUEngine;
  scene: Scene;
  camera: ArcRotateCamera;
  dispose: () => void;
};

/**
 * Initialize a Babylon scene with WebGPU when available, falling back to WebGL.
 * Returns the engine + scene plus a disposer the caller must invoke on unmount.
 *
 * The camera here is intentionally generic; the actual framing
 * (target/radius/limits) is set by `frameCameraOnBounds` after the model
 * loads, because we don't know the model's scale until then.
 */
export async function createViewerEngine(
  canvas: HTMLCanvasElement,
  options: { preferWebGPU?: boolean } = {},
): Promise<ViewerEngine> {
  const useWebGPU =
    options.preferWebGPU !== false &&
    typeof navigator !== 'undefined' &&
    'gpu' in navigator &&
    (await WebGPUEngine.IsSupportedAsync);

  let engine: Engine | WebGPUEngine;
  if (useWebGPU) {
    const gpu = new WebGPUEngine(canvas, { antialias: true });
    await gpu.initAsync();
    engine = gpu;
  } else {
    engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });
  }

  const scene = new Scene(engine);
  setStudioBackground(scene);

  const camera = new ArcRotateCamera(
    'viewmark.camera',
    -Math.PI / 4,
    Math.PI / 2.6,
    8,
    Vector3.Zero(),
    scene,
  );
  camera.attachControl(canvas, true);
  camera.wheelDeltaPercentage = 0.01;
  camera.minZ = 0.05;
  camera.maxZ = 1000;
  camera.lowerRadiusLimit = 0.2;

  addDefaultLighting(scene);

  const onResize = () => engine.resize();
  window.addEventListener('resize', onResize);

  engine.runRenderLoop(() => scene.render());

  return {
    engine,
    scene,
    camera,
    dispose: () => {
      window.removeEventListener('resize', onResize);
      scene.dispose();
      engine.dispose();
    },
  };
}
