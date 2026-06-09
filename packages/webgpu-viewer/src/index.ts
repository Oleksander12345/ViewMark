export {
  WebGpuViewer,
  isWebGpuAvailable,
  type WebGpuPickHit,
  type WebGpuViewerOptions,
  type WebGpuViewerStats,
  type StreamingLoadOptions,
} from './viewer';

export {
  buildGpuChunk,
  addChunkToScene,
  removeChunkFromScene,
  type ChunkSource,
  type GpuChunk,
  type GpuSceneResources,
  type TextureLoadFailure,
} from './gpu-resources';

export {
  defaultCamera,
  frameOnBounds,
  computeViewProjection,
  type OrbitCameraState,
} from './camera';

export {
  projectWorldToScreen,
  rayIntersectAabb,
  makePickingRay,
  extractFrustumPlanes,
  aabbIntersectsFrustum,
  mat4Invert,
  type Vec3,
  type Ray,
  type ScreenPoint,
  type FrustumPlanes,
} from './math';

export {
  loadScenePackage,
  loadSceneManifest,
  fetchSceneChunk,
  type LoadedScene,
  type LoadedChunk,
} from './package-loader';

export { VIEWER_SHADER_WGSL } from './shaders';

export {
  prioritizeChunks,
  scoreChunk,
  StreamingProgressTracker,
  type ChunkPriorityInput,
  type ChunkPriorityResult,
  type ChunkLoadState,
  type ViewerCameraState,
} from './chunk-priority';

export {
  StreamingScheduler,
  boundsAround,
  type SchedulerChunk,
  type SchedulerConfig,
  type SchedulePlan,
  type SchedulerSnapshot,
} from './streaming-scheduler';
