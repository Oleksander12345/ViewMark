import { SceneLoader, type AbstractMesh, type Scene } from '@babylonjs/core';
import '@babylonjs/loaders/glTF';

export type LoadedModel = {
  meshes: AbstractMesh[];
  rootName: string;
};

/**
 * Load a .glb/.gltf URL into the scene. Returns the loaded meshes so the
 * caller can frame the camera around them.
 */
export async function loadGltfModel(
  scene: Scene,
  url: string,
  opts?: { onProgress?: (loaded: number, total: number) => void },
): Promise<LoadedModel> {
  // Split into directory + filename so SceneLoader resolves resources for .gltf.
  const lastSlash = url.lastIndexOf('/');
  const rootUrl = lastSlash >= 0 ? url.slice(0, lastSlash + 1) : '';
  const sceneFile = lastSlash >= 0 ? url.slice(lastSlash + 1) : url;

  const result = await SceneLoader.ImportMeshAsync('', rootUrl, sceneFile, scene, (evt) => {
    if (opts?.onProgress && evt.lengthComputable) {
      opts.onProgress(evt.loaded, evt.total);
    }
  });

  return { meshes: result.meshes, rootName: sceneFile };
}
