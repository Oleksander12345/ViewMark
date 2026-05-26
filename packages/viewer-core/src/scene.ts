import {
  ArcRotateCamera,
  Color4,
  Engine,
  HemisphericLight,
  Scene,
  Vector3,
  WebGPUEngine,
} from '@babylonjs/core';

export type ViewerEngine = {
  engine: Engine | WebGPUEngine;
  scene: Scene;
  camera: ArcRotateCamera;
  dispose: () => void;
};

/**
 * Initialize a Babylon scene with WebGPU when available, falling back to WebGL.
 * Returns the engine + scene plus a disposer the caller must invoke on unmount.
 */
export async function createViewerEngine(canvas: HTMLCanvasElement): Promise<ViewerEngine> {
  const useWebGPU =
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
  scene.clearColor = new Color4(0.07, 0.08, 0.1, 1);

  const camera = new ArcRotateCamera(
    'camera',
    Math.PI / 3,
    Math.PI / 3,
    8,
    Vector3.Zero(),
    scene,
  );
  camera.attachControl(canvas, true);
  camera.wheelDeltaPercentage = 0.01;
  camera.minZ = 0.05;
  camera.maxZ = 1000;
  camera.lowerRadiusLimit = 0.2;

  new HemisphericLight('light', new Vector3(0, 1, 0), scene);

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
