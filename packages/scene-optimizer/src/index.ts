export {
  optimizeDocument,
  optimizeGlb,
  computeBoundsFromPositions,
  unionBounds,
  MAX_MERGED_VERTICES,
} from './optimize';
export type {
  Bounds,
  OptimizeOptions,
  OptimizeResult,
  OptimizerWarning,
} from './optimize';

export {
  uploadScenePackage,
  buildViewerAssetMetadata,
} from './persist';
export type {
  ScenePackageStorage,
  UploadScenePackageInput,
  UploadScenePackageResult,
  ViewerAssetMetadata,
} from './persist';

export { runScenePackageBuild } from './runner';
export type { RunScenePackageInput, RunScenePackageResult } from './runner';
