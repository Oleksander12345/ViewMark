export {
  optimizeDocument,
  optimizeGlb,
  optimizeGlbFile,
  computeBoundsFromPositions,
  unionBounds,
  MAX_MERGED_VERTICES,
  INSTANCE_GROUP_MIN,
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

export { createGlbReadIO } from './glb-io';

export { optimizeGlbFileStreaming, StreamingUnsupportedError } from './optimize-streaming';

export { mergeScenePackages } from './merge-packages';

export { probeInstancing, measureInstancing } from './probe';
export type {
  InstancingProbeResult,
  GeometryProbeReport,
  InstancingMeasurement,
  PackageSize,
} from './probe';
