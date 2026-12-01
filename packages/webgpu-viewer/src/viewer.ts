import type { Bounds, ChunkRef, SceneManifest } from '@viewmark/scene';

import {
  computeEye,
  computeViewProjection,
  defaultCamera,
  dolly,
  frameOnBounds,
  orbit,
  pan,
  type OrbitCameraState,
} from './camera';
import {
  addChunkToScene,
  buildGpuChunk,
  createSceneResources,
  disposeSceneResources,
  loadSceneTextures,
  removeChunkFromScene,
  type ChunkSource,
  type GpuChunk,
  type GpuSceneResources,
  type TextureLoadFailure,
} from './gpu-resources';
import { type ViewerCameraState } from './chunk-priority';
import { StreamingScheduler } from './streaming-scheduler';
import {
  aabbIntersectsFrustum,
  extractFrustumPlanes,
  mat4Invert,
  makePickingRay,
  projectWorldToScreen,
  sphereIntersectsFrustum,
  type FrustumPlanes,
  type Vec3,
  type ScreenPoint,
} from './math';
import {
  fetchSceneChunk,
  loadObjectsTable,
  loadSceneManifest,
  loadScenePackage,
  type LoadOptions,
  type LoadedScene,
} from './package-loader';
import { buildBvh, raycastBvh, type Bvh } from './bvh';
import { VIEWER_SHADER_WGSL } from './shaders';

// LOD switch thresholds in *pixels of on-screen bounding-sphere radius*:
// below LOD1 → drop to the medium level, below LOD2 → the coarsest.
const LOD1_PIXEL_RADIUS = 24;
const LOD2_PIXEL_RADIUS = 8;
// Per-render scratch for LOD bucketing (single-threaded render path). Sized to
// a generous max level count; only the first `levelCount` slots are used.
const MAX_LOD_LEVELS = 8;
const LOD_SCRATCH_COUNTS = new Int32Array(MAX_LOD_LEVELS);
const LOD_SCRATCH_OFFSETS = new Int32Array(MAX_LOD_LEVELS);
const LOD_SCRATCH_CURSOR = new Int32Array(MAX_LOD_LEVELS);

export type WebGpuViewerOptions = {
  /** Default true. When false, the viewer renders but doesn't run the camera input loop. */
  enableInput?: boolean;
  /** Backing-store DPR cap. Defaults to `min(window.devicePixelRatio, 2)`. */
  maxDevicePixelRatio?: number;
  /** Enable AABB-vs-frustum culling at chunk granularity. Default true. */
  enableFrustumCulling?: boolean;
  /**
   * Backing-store resolution multiplier applied while the camera is
   * actively moving, restored to 1 shortly after input stops. Trades
   * sharpness for fill-rate on heavy scenes. Default 0.6; set to 1 to
   * disable dynamic resolution.
   */
  interactiveResolutionScale?: number;
  /**
   * Dev profiling. When true, the loader computes extra size metrics and the
   * viewer prints a one-shot scene-load timing/size summary to the console
   * after the first frame. Off by default; the web app enables it under
   * `?dev=1`. Never enable in production — it adds a stringify+parse pass.
   */
  logTimings?: boolean;
  /**
   * Factory that returns a fresh `Worker` for off-thread objects decode.
   * When provided, the 37 ms binary decode runs in the worker so the main
   * thread stays responsive when picking activates. Example usage in a
   * Next.js app:
   *
   * ```ts
   * workerFactory: () => new Worker(
   *   new URL('@viewmark/webgpu-viewer/objects-decode-worker', import.meta.url)
   * )
   * ```
   *
   * When absent the decode runs inline on the main thread (current default).
   */
  workerFactory?: () => Worker;
};

/** Idle gap (ms) after the last camera input before full resolution is restored. */
const INTERACTION_IDLE_MS = 180;

/**
 * Opt-in spatial streaming for {@link WebGpuViewer.loadScenePackage}. When
 * `streaming` is true the viewer fetches the manifest only, then pulls chunks
 * on demand — camera-first, under an optional VRAM budget — instead of
 * downloading + GPU-uploading every chunk up front. This is what lets a
 * 2-5 GB Scene Package open in a browser. Default (omitted/false) keeps the
 * eager load-everything path, which is correct and lower-risk for small scenes.
 */
export type StreamingLoadOptions = {
  streaming?: boolean;
  /** Max concurrent chunk fetches while streaming. Default {@link DEFAULT_STREAM_INFLIGHT}. */
  maxInflightChunks?: number;
  /**
   * Approximate VRAM byte budget. When the loaded chunk set exceeds it, the
   * farthest / out-of-view chunks are evicted (and re-fetched if they return
   * to view). 0 / undefined = load-and-keep (no eviction).
   */
  vramBudgetBytes?: number;
};

/** Default concurrent chunk fetches on the streaming path. */
const DEFAULT_STREAM_INFLIGHT = 8;

/**
 * Estimate a chunk's GPU footprint from its manifest counts, for the streaming
 * VRAM budget. Mirrors what {@link buildGpuChunk} allocates: positions
 * (vec3 f32) + a UV buffer that's always present (real or zero-filled vec2 f32)
 * + an index buffer (≈ triangleCount·3 · u32) + one 64-byte instance matrix.
 * Deliberately an over-estimate (assumes u32 indices) so the budget stays safe.
 */
export function estimateChunkVramBytes(chunk: ChunkRef): number {
  const verts = chunk.vertexCount;
  const tris = chunk.triangleCount;
  return verts * 12 + verts * 8 + tris * 3 * 4 + 64;
}

export type WebGpuPickHit = {
  objectId: string;
  chunkId: string;
  meshName?: string;
  /** Distance from ray origin to the first AABB intersection. */
  distance: number;
  /** World-space point at the first AABB intersection. */
  position: { x: number; y: number; z: number };
};

export type WebGpuViewerStats = {
  renderer: 'webgpu';
  adapter: string | null;
  device: string | null;
  manifestLoadMs: number | null;
  chunksLoadMs: number | null;
  gpuUploadMs: number | null;
  textureLoadMs: number | null;
  timeToFirstFrameMs: number | null;
  /** Fine-grained load breakdown for split-manifest profiling (dev). */
  manifestFetchMs: number | null;
  manifestParseMs: number | null;
  manifestValidateMs: number | null;
  manifestBytes: number | null;
  objectCount: number | null;
  /** Populated only under `logTimings` (the split-decision metrics). */
  objectsBytes: number | null;
  renderCriticalBytes: number | null;
  objectsParseMs: number | null;
  /** Frame time over the recent EWMA window (CPU/wall-clock). */
  frameTimeMs: number;
  fps: number;
  /**
   * GPU render-pass time from WebGPU timestamp queries, in ms. `null` when the
   * 'timestamp-query' feature is unavailable or no frame has been measured yet.
   * Measured on rendered frames only (render-on-demand → updates during orbit).
   */
  gpuFrameTimeMs: number | null;
  chunkCount: number;
  visibleChunkCount: number;
  drawCallsLastFrame: number;
  vertexCount: number;
  triangleCount: number;
  textureCount: number;
  pinCommentCount: number;
  pinIssueCount: number;
  textureFailures: TextureLoadFailure[];
};

/**
 * WebGPU-native ViewMark viewer.
 *
 * Owns the canvas, GPU device, scene resources, and render loop. Lifecycle:
 *
 *   const viewer = new WebGpuViewer();
 *   await viewer.init(canvasEl);
 *   await viewer.loadScenePackage(manifestUrl);
 *   viewer.startRenderLoop();
 *   // ... handle user input ...
 *   viewer.dispose();
 *
 * Pin overlay is the application's responsibility — call
 * `projectWorldToScreen(pos)` once per frame from a React effect or
 * `onBeforeFrame` callback and update DOM transforms.
 *
 * No Babylon/Three/PlayCanvas dependency. The class can also be
 * instantiated in headless mode for `getStats()` polling without a
 * canvas — `init()` is what binds to one.
 */
export class WebGpuViewer {
  private opts: Required<Pick<WebGpuViewerOptions, 'enableInput' | 'enableFrustumCulling'>> & {
    maxDevicePixelRatio: number;
    interactiveResolutionScale: number;
    logTimings: boolean;
    workerFactory?: () => Worker;
  };

  // --- render-on-demand + dynamic resolution -------------------------------
  /** When false, the RAF tick skips GPU work entirely (static scene idle). */
  private dirty = true;
  /** True while the camera is actively moving (drops backing resolution). */
  private interacting = false;
  private lastInteractionTs = 0;
  /** Current backing-store multiplier (1 idle, <1 mid-interaction). */
  private resolutionScale = 1;

  // --- GPU state -----------------------------------------------------------
  private adapter: GPUAdapter | null = null;
  private device: GPUDevice | null = null;
  private context: GPUCanvasContext | null = null;
  private format: GPUTextureFormat = 'bgra8unorm';
  private depthTexture: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private pipelines: { singleSided: GPURenderPipeline; doubleSided: GPURenderPipeline } | null =
    null;
  private cameraLayout: GPUBindGroupLayout | null = null;
  private materialLayout: GPUBindGroupLayout | null = null;
  private cameraBuffer: GPUBuffer | null = null;
  private cameraBindGroup: GPUBindGroup | null = null;
  private scene: GpuSceneResources | null = null;
  /** Stored so re-runs of the texture load can resolve relative URIs. */
  private lastManifestUrl: string | null = null;

  // --- spatial streaming (opt-in) -----------------------------------------
  /** Non-null while a scene is loaded in streaming mode. Drives the per-frame fetch/evict. */
  private scheduler: StreamingScheduler | null = null;
  /** Manifest chunk refs by id — needed to resolve a chunk's URI + build it on arrival. */
  private streamChunkRefs: Map<string, ChunkRef> | null = null;
  /** Aborts in-flight chunk fetches when the scene is replaced / disposed. */
  private streamAbort: AbortController | null = null;
  /** Set when the camera moved or a fetch resolved, so the next tick re-plans. */
  private streamReplan = false;
  /** BVH over object AABBs for O(log n) picking; rebuilt when objects change. */
  private bvh: Bvh | null = null;
  private bvhObjects: GpuSceneResources['objects'] | null = null;
  /** Reused scratch for repacking the visible-instance matrices per render. */
  private instanceScratch = new Float32Array(0);
  private levelScratch = new Int32Array(0);
  // GPU-timing (WebGPU timestamp queries) — null/false when unsupported.
  private timestampsSupported = false;
  private timestampQuerySet: GPUQuerySet | null = null;
  private timestampResolve: GPUBuffer | null = null;
  private timestampReadback: GPUBuffer | null = null;
  private timestampReadPending = false;

  // --- camera + frame state -----------------------------------------------
  private canvas: HTMLCanvasElement | null = null;
  private camera: OrbitCameraState = defaultCamera();
  private rafHandle: number | null = null;
  private running = false;
  private input: InputListeners | null = null;
  private vpScratch = new Float32Array(16);
  private invVpScratch = new Float32Array(16);
  private cachedEye: Vec3 = [0, 0, 0];
  private frustum: FrustumPlanes = new Float32Array(24);

  // --- stats / instrumentation --------------------------------------------
  private statsState = createStatsState();

  // --- application-facing callbacks ---------------------------------------
  private onFrameCallbacks: Array<(stats: WebGpuViewerStats) => void> = [];

  constructor(options: WebGpuViewerOptions = {}) {
    this.opts = {
      enableInput: options.enableInput ?? true,
      enableFrustumCulling: options.enableFrustumCulling ?? true,
      maxDevicePixelRatio: options.maxDevicePixelRatio ?? 2,
      interactiveResolutionScale: options.interactiveResolutionScale ?? 0.6,
      logTimings: options.logTimings ?? false,
      workerFactory: options.workerFactory,
    };
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /**
   * Acquire a WebGPU device + configure the swap chain. Throws if the
   * browser doesn't expose `navigator.gpu` or `requestAdapter` returns null
   * (call `isWebGpuAvailable()` ahead of time for a graceful UI fallback).
   */
  async init(canvas: HTMLCanvasElement): Promise<void> {
    if (!isWebGpuAvailable()) {
      throw new Error('WebGPU is not available in this browser.');
    }
    const gpu = navigator.gpu!;

    this.canvas = canvas;
    // Cast through `unknown` to sidestep a benign clash with Babylon's
    // partial internal GPU* interfaces (it ships its own `GPUAdapter`
    // declaration in `@babylonjs/core/Engines/engine.d.ts`). The runtime
    // value is the standard WebGPU adapter; this cast only exists for
    // TypeScript's two-definitions-of-the-same-thing diagnostic and goes
    // away once Babylon is removed from the dependency tree.
    const adapter = (await gpu.requestAdapter()) as unknown as GPUAdapter | null;
    this.adapter = adapter;
    if (!this.adapter) throw new Error('Failed to acquire a WebGPU adapter.');
    // Opt into GPU timestamp queries when the adapter supports them, for the
    // GPU-frame-time HUD. Degrades cleanly (stat stays null) when absent.
    this.timestampsSupported = this.adapter.features?.has?.('timestamp-query') ?? false;
    this.device = await this.adapter.requestDevice(
      this.timestampsSupported ? { requiredFeatures: ['timestamp-query'] } : undefined,
    );
    if (this.timestampsSupported) {
      this.timestampQuerySet = this.device.createQuerySet({ type: 'timestamp', count: 2 });
      this.timestampResolve = this.device.createBuffer({
        size: 16, // 2 × u64
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.timestampReadback = this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
    }

    this.format = gpu.getPreferredCanvasFormat();
    this.context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!this.context) throw new Error('Failed to acquire a WebGPU canvas context.');
    this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });

    this.statsState.adapterName = this.adapter.info?.vendor ?? null;
    this.statsState.deviceName = this.adapter.info?.device ?? null;

    this.buildPipeline();
    this.resize();

    if (this.opts.enableInput) {
      this.input = attachInput(canvas, this);
    }
  }

  dispose(): void {
    this.stopRenderLoop();
    if (this.input) {
      this.input.detach();
      this.input = null;
    }
    this.resetStreaming();
    disposeSceneResources(this.scene);
    this.scene = null;
    this.depthTexture?.destroy();
    this.depthTexture = null;
    this.depthView = null;
    this.cameraBuffer?.destroy();
    this.cameraBuffer = null;
    this.timestampQuerySet?.destroy();
    this.timestampQuerySet = null;
    this.timestampResolve?.destroy();
    this.timestampResolve = null;
    this.timestampReadback?.destroy();
    this.timestampReadback = null;
    this.context = null;
    this.device?.destroy();
    this.device = null;
    this.adapter = null;
    this.canvas = null;
    this.onFrameCallbacks.length = 0;
  }

  /**
   * Reconfigure depth + viewport when the host changes the canvas size.
   * Safe to call multiple times; idempotent on the same backing size.
   */
  resize(): void {
    if (!this.canvas || !this.device) return;
    const dpr =
      Math.min(
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
        this.opts.maxDevicePixelRatio,
      ) * this.resolutionScale;
    const cssW = this.canvas.clientWidth || 1;
    const cssH = this.canvas.clientHeight || 1;
    const w = Math.max(1, Math.floor(cssW * dpr));
    const h = Math.max(1, Math.floor(cssH * dpr));
    if (this.canvas.width === w && this.canvas.height === h && this.depthTexture) return;
    this.canvas.width = w;
    this.canvas.height = h;
    if (this.depthTexture) this.depthTexture.destroy();
    this.depthTexture = this.device.createTexture({
      size: { width: w, height: h, depthOrArrayLayers: 1 },
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTexture.createView();
    // A real backing-store change needs a repaint (the external
    // ResizeObserver calls this directly, not via the render loop).
    this.dirty = true;
  }

  /** Flag that the scene needs a repaint on the next render-loop tick. */
  markDirty(): void {
    this.dirty = true;
    // A repaint usually means the camera moved → streaming should re-plan
    // which chunks are now in view. Cheap: the tick gate collapses repeats.
    if (this.scheduler) this.streamReplan = true;
  }

  /**
   * Record live camera input. Marks the frame dirty and, on the first
   * event of a gesture, drops to the interactive resolution scale. The
   * render loop restores full resolution once input goes idle.
   */
  noteInteraction(): void {
    this.lastInteractionTs = perf();
    if (!this.interacting) {
      this.interacting = true;
      this.applyResolutionScale();
    }
    this.dirty = true;
  }

  private applyResolutionScale(): void {
    const target = this.interacting ? this.opts.interactiveResolutionScale : 1;
    if (target === this.resolutionScale) return;
    this.resolutionScale = target;
    this.resize();
  }

  // -------------------------------------------------------------------------
  // Scene loading
  // -------------------------------------------------------------------------

  async loadScenePackage(
    manifestUrl: string,
    options?: Pick<LoadOptions, 'signal' | 'concurrency' | 'onChunkProgress'> &
      StreamingLoadOptions,
  ): Promise<SceneManifest> {
    if (options?.streaming) {
      return this.loadScenePackageStreaming(manifestUrl, options);
    }
    const loaded = await loadScenePackage(manifestUrl, {
      ...options,
      instrument: this.opts.logTimings,
    });
    this.lastManifestUrl = manifestUrl;
    this.applyLoadedScene(loaded);
    // Texture fetch races the first frame: the scene is already drawable
    // with the dummy texture, but we want to swap in real textures ASAP.
    // We deliberately don't await this — `getStats().textureFailures`
    // surfaces failures and the dev overlay renders them.
    if (this.scene && this.device && this.materialLayout) {
      void this.kickOffTextureLoad(loaded.manifest, manifestUrl);
    }
    // Split packages keep the object table in a sidecar — pull it in lazily
    // (it's needed for picking/anchoring, not the first frame).
    if (loaded.manifest.objectsUri) {
      void this.kickOffObjectsLoad(loaded.manifest, manifestUrl);
    }
    return loaded.manifest;
  }

  private async kickOffObjectsLoad(manifest: SceneManifest, manifestUrl: string): Promise<void> {
    if (!manifest.objectsUri) return;
    const url = new URL(manifest.objectsUri, manifestUrl).toString();
    try {
      const res = await loadObjectsTable(url, undefined, this.opts.workerFactory);
      // Attach for picking. Objects don't affect the rendered image, so no
      // repaint is needed; picking simply starts returning hits.
      if (this.scene) this.scene.objects = res.objects;
      // Build the picking BVH now (off the first-frame path) so the first
      // click is instant rather than paying the build then.
      this.ensureBvh(res.objects);
      this.statsState.objectCount = res.objects.length;
      if (this.opts.logTimings && typeof console !== 'undefined') {
        const src = res.fromCache ? '(IndexedDB cache)' : '(network)';

        console.log(
          `[ViewMark perf] objects sidecar ${src}: fetch ${res.fetchMs.toFixed(1)} ms · decode ${res.parseMs.toFixed(1)} ms · ${(res.bytes / 1_048_576).toFixed(2)} MB · ${res.objects.length} objects (off first-frame path)`,
        );
      }
    } catch (err) {
      // Non-fatal: rendering is unaffected; picking/anchoring stay disabled.
      if (typeof console !== 'undefined') {
        console.warn('[ViewMark] objects sidecar load failed:', err);
      }
    }
  }

  private async kickOffTextureLoad(manifest: SceneManifest, manifestUrl: string): Promise<void> {
    if (!this.scene || !this.device || !this.materialLayout) return;
    const t0 = perf();
    const failures = await loadSceneTextures(
      this.device,
      this.scene,
      manifest,
      this.materialLayout,
      (relative) => new URL(relative, manifestUrl).toString(),
    );
    this.statsState.textureLoadMs = perf() - t0;
    this.statsState.textureFailures = failures.map((f) => ({ ...f }));
    // Textures swap in asynchronously after the first frame — repaint so
    // they appear even if the camera is sitting still.
    this.markDirty();
  }

  /**
   * Load a scene that's already in memory — useful for tests and for the
   * future worker-based loader. The caller has already done the parse +
   * fetch; we just upload to the GPU.
   */
  loadInMemoryScene(loaded: LoadedScene): SceneManifest {
    this.applyLoadedScene(loaded);
    return loaded.manifest;
  }

  private applyLoadedScene(loaded: LoadedScene): void {
    if (!this.device || !this.materialLayout) {
      throw new Error('Viewer not initialised. Call init() before loadScenePackage.');
    }
    this.resetStreaming();
    disposeSceneResources(this.scene);

    const t0 = perf();
    const sources: ChunkSource[] = loaded.chunks.map((c) => {
      const ref = loaded.manifest.chunks.find((cr) => cr.id === c.id);
      if (!ref) throw new Error(`Manifest is missing chunk ref for ${c.id}`);
      return { ref, binary: c.binary };
    });
    this.scene = createSceneResources(this.device, loaded.manifest, sources, this.materialLayout);
    const t1 = perf();

    this.statsState.manifestLoadMs = loaded.timing.manifestMs;
    this.statsState.chunksLoadMs = loaded.timing.chunksMs;
    this.statsState.manifestFetchMs = loaded.timing.manifestFetchMs;
    this.statsState.manifestParseMs = loaded.timing.manifestParseMs;
    this.statsState.manifestValidateMs = loaded.timing.manifestValidateMs;
    this.statsState.manifestBytes = loaded.timing.manifestBytes;
    this.statsState.objectCount = loaded.timing.objectCount;
    this.statsState.objectsBytes = loaded.timing.objectsBytes ?? null;
    this.statsState.renderCriticalBytes = loaded.timing.renderCriticalBytes ?? null;
    this.statsState.objectsParseMs = loaded.timing.objectsParseMs ?? null;
    this.statsState.gpuUploadMs = t1 - t0;
    this.statsState.textureLoadMs = null;
    this.statsState.textureFailures = [];
    this.statsState.chunkCount = loaded.manifest.chunks.length;
    this.statsState.vertexCount = loaded.manifest.stats.vertexCount;
    this.statsState.triangleCount = loaded.manifest.stats.triangleCount;
    this.statsState.textureCount = loaded.manifest.stats.textureCount;
    this.statsState.timeToFirstFrameMs = null; // reset; updated on first frame

    this.frameOnBounds(loaded.manifest.bounds);
  }

  // -------------------------------------------------------------------------
  // Spatial streaming (opt-in)
  // -------------------------------------------------------------------------

  /**
   * Streaming load: fetch the manifest, stand up an empty GPU scene (materials
   * + shared resources, no geometry), and let the render loop pull chunks in
   * camera-first via {@link StreamingScheduler}. The first frame paints as soon
   * as the nearest chunks arrive, so a 2-5 GB package is interactive long
   * before it's fully downloaded — and never holds more than the VRAM budget.
   */
  private async loadScenePackageStreaming(
    manifestUrl: string,
    options: StreamingLoadOptions & Pick<LoadOptions, 'signal'>,
  ): Promise<SceneManifest> {
    if (!this.device || !this.materialLayout) {
      throw new Error('Viewer not initialised. Call init() before loadScenePackage.');
    }
    // Tear down any prior scene + abort its in-flight fetches.
    this.resetStreaming();
    disposeSceneResources(this.scene);
    this.scene = null;

    const abort = new AbortController();
    this.streamAbort = abort;
    if (options.signal) {
      if (options.signal.aborted) abort.abort();
      else options.signal.addEventListener('abort', () => abort.abort(), { once: true });
    }

    const t0 = perf();
    const manifest = await loadSceneManifest(manifestUrl, abort.signal);
    this.lastManifestUrl = manifestUrl;

    // Empty scene: materials + shared dummy texture/sampler, zero chunks. The
    // scheduler fills geometry in over subsequent frames.
    this.scene = createSceneResources(this.device, manifest, [], this.materialLayout);

    this.streamChunkRefs = new Map(manifest.chunks.map((c) => [c.id, c]));
    this.scheduler = new StreamingScheduler(
      manifest.chunks.map((c) => ({
        id: c.id,
        bounds: c.bounds,
        bytes: estimateChunkVramBytes(c),
      })),
      {
        maxInflight: Math.max(1, options.maxInflightChunks ?? DEFAULT_STREAM_INFLIGHT),
        maxLoadedBytes: options.vramBudgetBytes ?? 0,
      },
    );
    this.streamReplan = true;

    // Stats: the manifest is loaded; chunk geometry streams in afterwards.
    this.statsState.manifestLoadMs = perf() - t0;
    this.statsState.chunksLoadMs = null;
    this.statsState.gpuUploadMs = null;
    this.statsState.textureLoadMs = null;
    this.statsState.textureFailures = [];
    this.statsState.chunkCount = manifest.chunks.length;
    this.statsState.objectCount = manifest.stats.objectCount;
    this.statsState.vertexCount = manifest.stats.vertexCount;
    this.statsState.triangleCount = manifest.stats.triangleCount;
    this.statsState.textureCount = manifest.stats.textureCount;
    this.statsState.timeToFirstFrameMs = null;

    this.frameOnBounds(manifest.bounds);

    // Textures bind to the already-built materials; objects sidecar is lazy.
    if (this.scene && this.device && this.materialLayout) {
      void this.kickOffTextureLoad(manifest, manifestUrl);
    }
    if (manifest.objectsUri) void this.kickOffObjectsLoad(manifest, manifestUrl);

    return manifest;
  }

  /**
   * Per-frame streaming step: plan against the current camera, evict over-budget
   * chunks (freeing VRAM first), then kick off fetches for newly-visible ones.
   * Gated by `streamReplan` so a still camera with no in-flight work costs nothing.
   */
  private streamTick(): void {
    if (!this.scheduler || !this.scene || !this.device) return;
    if (!this.streamReplan) return;
    this.streamReplan = false;

    const plan = this.scheduler.plan(this.streamingCameraState());

    for (const id of plan.evict) {
      removeChunkFromScene(this.scene, id);
      this.scheduler.markEvicted(id);
    }
    if (plan.evict.length > 0) this.markDirty();

    for (const id of plan.fetch) {
      this.scheduler.markInflight(id);
      void this.fetchAndAddChunk(id);
    }
  }

  /** Fetch one chunk, upload it, and splice it into the live scene. */
  private async fetchAndAddChunk(id: string): Promise<void> {
    const ref = this.streamChunkRefs?.get(id);
    const url = this.lastManifestUrl;
    const abort = this.streamAbort;
    if (!ref || !url) {
      this.scheduler?.markFailed(id);
      return;
    }
    try {
      const loaded = await fetchSceneChunk(url, { id, uri: ref.uri }, { signal: abort?.signal });
      // The scene may have been replaced/disposed (or this stream aborted)
      // while the fetch was in flight — bail without touching stale state.
      if (abort?.signal.aborted || this.streamAbort !== abort || !this.scene || !this.device) {
        return;
      }
      addChunkToScene(this.scene, buildGpuChunk(this.device, { ref, binary: loaded.binary }));
      this.scheduler?.markLoaded(id);
      this.streamReplan = true; // a freed slot / new geometry → re-plan next tick
      this.markDirty();
    } catch (err) {
      if (abort?.signal.aborted) return; // expected on teardown, not a failure
      this.scheduler?.markFailed(id);
      if (typeof console !== 'undefined') {
        console.warn(`[ViewMark] streaming chunk ${id} failed:`, err);
      }
    }
  }

  /** Project the orbit camera into the POJO the scheduler/priority core needs. */
  private streamingCameraState(): ViewerCameraState {
    const eye = computeEye(this.camera);
    const t = this.camera.target;
    const dx = t[0] - eye[0];
    const dy = t[1] - eye[1];
    const dz = t[2] - eye[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return {
      eyeWorld: [eye[0], eye[1], eye[2]],
      forwardWorld: [dx / len, dy / len, dz / len],
      halfFovRadians: (this.camera.fovYDeg * Math.PI) / 180 / 2,
    };
  }

  /** Drop streaming state + abort in-flight fetches. Idempotent. */
  private resetStreaming(): void {
    this.streamAbort?.abort();
    this.streamAbort = null;
    this.scheduler = null;
    this.streamChunkRefs = null;
    this.streamReplan = false;
  }

  // -------------------------------------------------------------------------
  // Camera control
  // -------------------------------------------------------------------------

  setCamera(state: Partial<OrbitCameraState>): void {
    this.camera = { ...this.camera, ...state };
    this.markDirty();
  }

  getCamera(): OrbitCameraState {
    return this.camera;
  }

  resetCamera(): void {
    if (this.scene) {
      // Re-frame on the loaded scene; otherwise back to the default pose.
      const bounds = unionObjectBounds(this.scene.objects);
      if (bounds) this.frameOnBounds(bounds);
      else this.camera = defaultCamera();
    } else {
      this.camera = defaultCamera();
    }
    this.markDirty();
  }

  frameOnBounds(bounds: Bounds): void {
    this.camera = frameOnBounds(this.camera, bounds);
    this.markDirty();
  }

  /** Apply an orbit drag delta in radians. */
  orbit(dxRad: number, dyRad: number): void {
    this.camera = orbit(this.camera, dxRad, dyRad);
    this.markDirty();
  }

  dolly(factor: number): void {
    this.camera = dolly(this.camera, factor);
    this.markDirty();
  }

  pan(dxWorld: number, dyWorld: number): void {
    this.camera = pan(this.camera, dxWorld, dyWorld);
    this.markDirty();
  }

  // -------------------------------------------------------------------------
  // World-to-screen + picking
  // -------------------------------------------------------------------------

  projectWorldToScreen(worldPosition: Vec3): ScreenPoint {
    if (!this.canvas) return { x: 0, y: 0, visible: false };
    const { vp } = computeViewProjection(
      this.camera,
      this.canvas.clientWidth || 1,
      this.canvas.clientHeight || 1,
    );
    return projectWorldToScreen(
      vp,
      worldPosition,
      this.canvas.clientWidth || 1,
      this.canvas.clientHeight || 1,
    );
  }

  /**
   * Bounding-box picking via a BVH over object AABBs — O(log n) instead of
   * walking all 12k objects per click. The returned point is the ray's entry
   * point on the object bounds; exact triangle picking remains a separate
   * enhancement because retaining full CPU geometry breaks the streaming RAM
   * budget for large scenes.
   */
  pick(screenX: number, screenY: number): WebGpuPickHit | null {
    if (!this.canvas || !this.scene) return null;
    const objects = this.scene.objects;
    if (objects.length === 0) return null;

    const { vp, eye } = computeViewProjection(
      this.camera,
      this.canvas.clientWidth || 1,
      this.canvas.clientHeight || 1,
    );
    this.cachedEye = eye;
    mat4Invert(vp, this.invVpScratch);
    const ray = makePickingRay(
      this.invVpScratch,
      eye,
      screenX,
      screenY,
      this.canvas.clientWidth || 1,
      this.canvas.clientHeight || 1,
    );

    this.ensureBvh(objects);
    const hit = this.bvh ? raycastBvh(this.bvh, objects, ray) : null;
    if (!hit) return null;
    const obj = objects[hit.index]!;
    return {
      objectId: obj.id,
      chunkId: obj.chunkId,
      ...(obj.meshName ? { meshName: obj.meshName } : {}),
      distance: hit.t,
      position: {
        x: ray.origin[0] + ray.direction[0] * hit.t,
        y: ray.origin[1] + ray.direction[1] * hit.t,
        z: ray.origin[2] + ray.direction[2] * hit.t,
      },
    };
  }

  /**
   * Build the picking BVH if missing or stale. Stale = the objects array
   * reference changed (e.g. the lazy sidecar replaced the empty inline table).
   * Build is ~a few ms for 12k objects, paid once off the first-frame path.
   */
  private ensureBvh(objects: GpuSceneResources['objects']): void {
    if (this.bvh && this.bvhObjects === objects) return;
    this.bvh = buildBvh(objects);
    this.bvhObjects = objects;
  }

  // -------------------------------------------------------------------------
  // Render loop
  // -------------------------------------------------------------------------

  startRenderLoop(): void {
    if (this.running) return;
    this.running = true;
    this.dirty = true;
    this.statsState.lastFrameTs = perf();
    this.statsState.firstFrameStartedAt = perf();
    const tick = () => {
      if (!this.running) return;
      // Streaming: plan + issue chunk fetches/evictions for the current camera
      // before deciding whether to repaint. No-op when not in streaming mode.
      if (this.scheduler) this.streamTick();
      // Restore full resolution once the camera has been still for a beat.
      if (this.interacting && perf() - this.lastInteractionTs > INTERACTION_IDLE_MS) {
        this.interacting = false;
        this.applyResolutionScale();
      }
      // Render-on-demand: a static scene with a still camera does zero GPU
      // work, so a heavy model stops pinning the GPU when nobody's moving.
      if (this.dirty) {
        this.dirty = false;
        this.renderOnce();
      }
      this.rafHandle = requestAnimationFrame(tick);
    };
    this.rafHandle = requestAnimationFrame(tick);
  }

  stopRenderLoop(): void {
    this.running = false;
    if (this.rafHandle != null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafHandle);
    }
    this.rafHandle = null;
  }

  onFrame(cb: (stats: WebGpuViewerStats) => void): () => void {
    this.onFrameCallbacks.push(cb);
    return () => {
      const i = this.onFrameCallbacks.indexOf(cb);
      if (i >= 0) this.onFrameCallbacks.splice(i, 1);
    };
  }

  // -------------------------------------------------------------------------
  // Single-frame draw
  // -------------------------------------------------------------------------

  private renderOnce(): void {
    if (!this.device || !this.context || !this.pipelines || !this.scene || !this.depthView) {
      return;
    }

    this.resize();

    const { vp, eye } = computeViewProjection(
      this.camera,
      this.canvas!.clientWidth || 1,
      this.canvas!.clientHeight || 1,
    );
    this.cachedEye = eye;
    this.vpScratch.set(vp);

    // Camera uniform: 4×4 viewProjection + vec3 eye + pad
    const cameraData = new Float32Array(20);
    cameraData.set(vp, 0);
    cameraData[16] = eye[0];
    cameraData[17] = eye[1];
    cameraData[18] = eye[2];
    cameraData[19] = 0;
    this.device.queue.writeBuffer(this.cameraBuffer!, 0, cameraData);

    // Frustum planes for chunk culling.
    if (this.opts.enableFrustumCulling) {
      extractFrustumPlanes(this.vpScratch, this.frustum);
    }

    // Only time the pass when no readback is still in flight (the readback
    // buffer is mapped) — otherwise we'd resolve/copy into a busy buffer.
    const timeThisFrame = this.timestampsSupported && !this.timestampReadPending;

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0.043, g: 0.05, b: 0.071, a: 1 }, // matches ink-950
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      ...(timeThisFrame
        ? {
            timestampWrites: {
              querySet: this.timestampQuerySet!,
              beginningOfPassWriteIndex: 0,
              endOfPassWriteIndex: 1,
            },
          }
        : {}),
    });

    let activePipeline = this.pipelines.singleSided;
    pass.setPipeline(activePipeline);
    pass.setBindGroup(0, this.cameraBindGroup!);

    // World-units → pixels factor for screen-space LOD selection.
    const viewportH = this.canvas!.clientHeight || 1;
    const fovY = (this.camera.fovYDeg * Math.PI) / 180;
    const projScale = viewportH / (2 * Math.tan(fovY / 2));

    let visibleCount = 0;
    let drawCalls = 0;

    // Draw per chunk. Instanced chunks run a per-instance cull + LOD pass;
    // everything else is one draw at a chunk-level LOD.
    for (const chunk of this.scene.chunks.values()) {
      if (
        this.opts.enableFrustumCulling &&
        !aabbIntersectsFrustum(chunk.ref.bounds, this.frustum)
      ) {
        continue;
      }
      const mat =
        (chunk.materialId && this.scene.materials.get(chunk.materialId)) ||
        this.scene.materials.get('mat_default');
      if (!mat) continue;
      const pipeline = mat.doubleSided ? this.pipelines.doubleSided : this.pipelines.singleSided;
      if (pipeline !== activePipeline) {
        pass.setPipeline(pipeline);
        activePipeline = pipeline;
      }
      pass.setBindGroup(1, mat.bindGroup);
      pass.setVertexBuffer(0, chunk.vbo);
      pass.setVertexBuffer(1, chunk.uvBuffer);

      if (chunk.instanceCount > 1 && chunk.instanceMatrices) {
        const calls = this.drawInstancedLod(pass, chunk, eye, projScale);
        if (calls > 0) {
          visibleCount += 1;
          drawCalls += calls;
        }
        continue;
      }

      // Single instance (identity or a baked merged chunk): one draw, with a
      // chunk-level LOD picked from its on-screen size.
      pass.setVertexBuffer(2, chunk.instanceBuffer);
      const lod = this.pickChunkLod(chunk, eye, projScale);
      if (lod) {
        pass.setIndexBuffer(lod.ibo, lod.indexFormat);
        pass.drawIndexed(lod.indexCount, chunk.instanceCount);
      } else {
        pass.draw(chunk.drawCount, chunk.instanceCount);
      }
      visibleCount += 1;
      drawCalls += 1;
    }

    pass.end();
    if (timeThisFrame) {
      encoder.resolveQuerySet(this.timestampQuerySet!, 0, 2, this.timestampResolve!, 0);
      encoder.copyBufferToBuffer(this.timestampResolve!, 0, this.timestampReadback!, 0, 16);
    }
    this.device.queue.submit([encoder.finish()]);

    if (timeThisFrame) this.readGpuTimestamps();

    this.recordFrameStats(visibleCount, drawCalls);
  }

  /**
   * Map the timestamp readback buffer (async, 1 frame stale) and compute the
   * GPU render-pass time. Guarded by `timestampReadPending` so we never map a
   * buffer that a copy is about to write. WebGPU timestamps are nanoseconds.
   */
  private readGpuTimestamps(): void {
    const buf = this.timestampReadback;
    if (!buf) return;
    this.timestampReadPending = true;
    buf
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        const ticks = new BigUint64Array(buf.getMappedRange().slice(0));
        const deltaNs = Number(ticks[1]! - ticks[0]!);
        buf.unmap();
        if (deltaNs >= 0 && Number.isFinite(deltaNs)) {
          this.statsState.gpuFrameTimeMs = deltaNs / 1_000_000;
        }
        this.timestampReadPending = false;
      })
      .catch(() => {
        this.timestampReadPending = false;
      });
  }

  /**
   * Per-instance frustum cull + LOD for one instanced chunk. Classifies every
   * instance by its on-screen size (culled instances dropped), repacks the
   * visible matrices grouped by LOD level into a scratch buffer, uploads once,
   * and issues one drawIndexed per non-empty level (firstInstance offsets).
   * Returns the number of draw calls issued.
   */
  private drawInstancedLod(
    pass: GPURenderPassEncoder,
    chunk: GpuChunk,
    eye: Vec3,
    projScale: number,
  ): number {
    const n = chunk.instanceCount;
    const m = chunk.instanceMatrices!;
    const centers = chunk.instanceCenters!;
    const radii = chunk.instanceRadii!;
    const levelCount = 1 + chunk.lodExtraIbos.length;
    const cull = this.opts.enableFrustumCulling;

    if (this.levelScratch.length < n) this.levelScratch = new Int32Array(n);
    const level = this.levelScratch;
    const counts = LOD_SCRATCH_COUNTS;
    for (let l = 0; l < levelCount; l++) counts[l] = 0;

    // Pass 1 — classify each instance into a LOD level (or -1 = culled).
    let visible = 0;
    for (let i = 0; i < n; i++) {
      const cx = centers[i * 3]!,
        cy = centers[i * 3 + 1]!,
        cz = centers[i * 3 + 2]!;
      const r = radii[i]!;
      if (cull && !sphereIntersectsFrustum(cx, cy, cz, r, this.frustum)) {
        level[i] = -1;
        continue;
      }
      const dx = cx - eye[0],
        dy = cy - eye[1],
        dz = cz - eye[2];
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
      const pixelRadius = (r * projScale) / dist;
      let lv = pixelRadius < LOD2_PIXEL_RADIUS ? 2 : pixelRadius < LOD1_PIXEL_RADIUS ? 1 : 0;
      if (lv > levelCount - 1) lv = levelCount - 1;
      level[i] = lv;
      counts[lv] = counts[lv]! + 1;
      visible++;
    }
    if (visible === 0) return 0;

    // Contiguous offset per level in the repacked buffer.
    const offsets = LOD_SCRATCH_OFFSETS;
    const cursor = LOD_SCRATCH_CURSOR;
    let acc = 0;
    for (let l = 0; l < levelCount; l++) {
      offsets[l] = acc;
      cursor[l] = acc;
      acc += counts[l]!;
    }

    // Pass 2 — repack visible matrices grouped by level.
    if (this.instanceScratch.length < visible * 16)
      this.instanceScratch = new Float32Array(visible * 16);
    const scratch = this.instanceScratch;
    for (let i = 0; i < n; i++) {
      const lv = level[i]!;
      if (lv < 0) continue;
      const dst = cursor[lv]! * 16;
      const o = i * 16;
      for (let k = 0; k < 16; k++) scratch[dst + k] = m[o + k]!;
      cursor[lv] = cursor[lv]! + 1;
    }

    this.device!.queue.writeBuffer(chunk.instanceBuffer, 0, scratch, 0, visible * 16);
    pass.setVertexBuffer(2, chunk.instanceBuffer);

    let calls = 0;
    for (let l = 0; l < levelCount; l++) {
      const count = counts[l]!;
      if (count === 0) continue;
      const lod = l === 0 ? chunk : chunk.lodExtraIbos[l - 1]!;
      pass.setIndexBuffer(lod.ibo!, lod.indexFormat!);
      pass.drawIndexed(lod.indexCount, count, 0, 0, offsets[l]!);
      calls++;
    }
    return calls;
  }

  /**
   * Pick a single LOD level for a non-instanced chunk by its on-screen size,
   * returning that level's index buffer (or null when the chunk is non-indexed).
   */
  private pickChunkLod(
    chunk: GpuChunk,
    eye: Vec3,
    projScale: number,
  ): { ibo: GPUBuffer; indexFormat: GPUIndexFormat; indexCount: number } | null {
    if (!chunk.ibo || !chunk.indexFormat) return null;
    const base = { ibo: chunk.ibo, indexFormat: chunk.indexFormat, indexCount: chunk.indexCount };
    if (chunk.lodExtraIbos.length === 0) return base;
    const c = chunk.ref.bounds.center;
    const r = chunk.ref.bounds.diagonal * 0.5;
    const dx = c.x - eye[0],
      dy = c.y - eye[1],
      dz = c.z - eye[2];
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
    const pixelRadius = (r * projScale) / dist;
    const last = chunk.lodExtraIbos.length; // level index of coarsest
    let lv = pixelRadius < LOD2_PIXEL_RADIUS ? 2 : pixelRadius < LOD1_PIXEL_RADIUS ? 1 : 0;
    if (lv > last) lv = last;
    return lv === 0 ? base : chunk.lodExtraIbos[lv - 1]!;
  }

  // -------------------------------------------------------------------------
  // Stats
  // -------------------------------------------------------------------------

  getStats(): WebGpuViewerStats {
    return {
      renderer: 'webgpu',
      adapter: this.statsState.adapterName,
      device: this.statsState.deviceName,
      manifestLoadMs: this.statsState.manifestLoadMs,
      chunksLoadMs: this.statsState.chunksLoadMs,
      gpuUploadMs: this.statsState.gpuUploadMs,
      textureLoadMs: this.statsState.textureLoadMs,
      timeToFirstFrameMs: this.statsState.timeToFirstFrameMs,
      manifestFetchMs: this.statsState.manifestFetchMs,
      manifestParseMs: this.statsState.manifestParseMs,
      manifestValidateMs: this.statsState.manifestValidateMs,
      manifestBytes: this.statsState.manifestBytes,
      objectCount: this.statsState.objectCount,
      objectsBytes: this.statsState.objectsBytes,
      renderCriticalBytes: this.statsState.renderCriticalBytes,
      objectsParseMs: this.statsState.objectsParseMs,
      frameTimeMs: this.statsState.frameTimeMs,
      fps: this.statsState.fps,
      gpuFrameTimeMs: this.statsState.gpuFrameTimeMs,
      chunkCount: this.statsState.chunkCount,
      visibleChunkCount: this.statsState.visibleChunkCount,
      drawCallsLastFrame: this.statsState.drawCallsLastFrame,
      vertexCount: this.statsState.vertexCount,
      triangleCount: this.statsState.triangleCount,
      textureCount: this.statsState.textureCount,
      pinCommentCount: this.statsState.pinCommentCount,
      pinIssueCount: this.statsState.pinIssueCount,
      textureFailures: this.statsState.textureFailures.map((f) => ({ ...f })),
    };
  }

  setPinCounts(comments: number, issues: number): void {
    this.statsState.pinCommentCount = comments;
    this.statsState.pinIssueCount = issues;
  }

  /**
   * One-shot copy-paste-friendly profiling dump, printed once after the first
   * frame when `logTimings` is on. Answers: where does load time go, and how
   * much of the manifest is the `objects` array (the split candidate)?
   */
  private logLoadSummary(): void {
    if (typeof console === 'undefined') return;
    const s = this.statsState;
    const ms = (v: number | null) => (v == null ? '—' : `${v.toFixed(1)} ms`);
    const mb = (v: number | null) => (v == null ? '—' : `${(v / 1_048_576).toFixed(2)} MB`);
    const pct = (part: number | null, whole: number | null) =>
      part == null || !whole ? '—' : `${((part / whole) * 100).toFixed(1)}%`;

    const lines = [
      '[ViewMark perf] scene load breakdown',
      `  manifest fetch      : ${ms(s.manifestFetchMs)}`,
      `  manifest JSON.parse : ${ms(s.manifestParseMs)}`,
      `  manifest validate   : ${ms(s.manifestValidateMs)}`,
      `  chunks fetch (${s.chunkCount})   : ${ms(s.chunksLoadMs)}`,
      `  gpu upload          : ${ms(s.gpuUploadMs)}`,
      `  time-to-first-frame : ${ms(s.timeToFirstFrameMs)}`,
      '  --- manifest size ---',
      `  total               : ${mb(s.manifestBytes)} (${s.objectCount ?? '—'} objects)`,
      `  objects array       : ${mb(s.objectsBytes)} (${pct(s.objectsBytes, s.manifestBytes)})  <- split candidate`,
      `  render-critical     : ${mb(s.renderCriticalBytes)} (${pct(s.renderCriticalBytes, s.manifestBytes)})`,
      `  objects parse cost  : ${ms(s.objectsParseMs)}  (removable from first frame by split)`,
      '  --- scene ---',
      `  chunks ${s.chunkCount} · verts ${s.vertexCount.toLocaleString('en-US')} · tris ${s.triangleCount.toLocaleString('en-US')} · textures ${s.textureCount}`,
      `  adapter ${s.adapterName ?? '—'} / ${s.deviceName ?? '—'}`,
    ];

    console.log(lines.join('\n'));
    // Structured copy for those who prefer the object form.

    console.log('[ViewMark perf] raw:', {
      manifestFetchMs: s.manifestFetchMs,
      manifestParseMs: s.manifestParseMs,
      manifestValidateMs: s.manifestValidateMs,
      chunksLoadMs: s.chunksLoadMs,
      gpuUploadMs: s.gpuUploadMs,
      timeToFirstFrameMs: s.timeToFirstFrameMs,
      manifestBytes: s.manifestBytes,
      objectCount: s.objectCount,
      objectsBytes: s.objectsBytes,
      renderCriticalBytes: s.renderCriticalBytes,
      objectsParseMs: s.objectsParseMs,
      chunkCount: s.chunkCount,
      vertexCount: s.vertexCount,
      triangleCount: s.triangleCount,
      textureCount: s.textureCount,
    });
  }

  private recordFrameStats(visibleChunks: number, drawCalls: number): void {
    const now = perf();
    const dt = now - this.statsState.lastFrameTs;
    this.statsState.lastFrameTs = now;
    // EWMA so the dev overlay isn't jittery.
    this.statsState.frameTimeMs =
      this.statsState.frameTimeMs === 0 ? dt : this.statsState.frameTimeMs * 0.9 + dt * 0.1;
    this.statsState.fps = this.statsState.frameTimeMs > 0 ? 1000 / this.statsState.frameTimeMs : 0;
    this.statsState.visibleChunkCount = visibleChunks;
    this.statsState.drawCallsLastFrame = drawCalls;
    if (this.statsState.timeToFirstFrameMs == null && this.statsState.firstFrameStartedAt != null) {
      this.statsState.timeToFirstFrameMs = now - this.statsState.firstFrameStartedAt;
      if (this.opts.logTimings) this.logLoadSummary();
    }
    if (this.onFrameCallbacks.length > 0) {
      const snapshot = this.getStats();
      for (const cb of this.onFrameCallbacks) cb(snapshot);
    }
  }

  // -------------------------------------------------------------------------
  // Pipeline construction
  // -------------------------------------------------------------------------

  private buildPipeline(): void {
    if (!this.device) return;

    this.cameraLayout = this.device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.materialLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d', multisampled: false },
        },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const module = this.device.createShaderModule({ code: VIEWER_SHADER_WGSL });
    const descriptor: GPURenderPipelineDescriptor = {
      layout: this.device.createPipelineLayout({
        bindGroupLayouts: [this.cameraLayout, this.materialLayout],
      }),
      vertex: {
        module,
        entryPoint: 'vs',
        // Three vertex buffers — positions, UVs, and per-instance world
        // matrices. UVs come in their own buffer (real or the shared zero-UV)
        // so both pipelines share the layout. The instance buffer (stepMode
        // 'instance') carries a column-major mat4 as four vec4 columns; it is
        // a single identity for non-instanced chunks (drawn instanceCount=1).
        buffers: [
          {
            arrayStride: 12,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: 8,
            attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x2' }],
          },
          {
            arrayStride: 64,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 2, offset: 0, format: 'float32x4' },
              { shaderLocation: 3, offset: 16, format: 'float32x4' },
              { shaderLocation: 4, offset: 32, format: 'float32x4' },
              { shaderLocation: 5, offset: 48, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: this.format }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: {
        format: 'depth24plus',
        depthCompare: 'less',
        depthWriteEnabled: true,
      },
    };
    this.pipelines = {
      singleSided: this.device.createRenderPipeline(descriptor),
      doubleSided: this.device.createRenderPipeline({
        ...descriptor,
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
    };

    this.cameraBuffer = this.device.createBuffer({
      size: 80, // mat4 (64) + vec3 (12) + pad (4) → aligned
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.cameraBindGroup = this.device.createBindGroup({
      layout: this.cameraLayout,
      entries: [{ binding: 0, resource: { buffer: this.cameraBuffer } }],
    });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function isWebGpuAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator && !!navigator.gpu;
}

type StatsState = {
  adapterName: string | null;
  deviceName: string | null;
  manifestLoadMs: number | null;
  chunksLoadMs: number | null;
  gpuUploadMs: number | null;
  textureLoadMs: number | null;
  timeToFirstFrameMs: number | null;
  manifestFetchMs: number | null;
  manifestParseMs: number | null;
  manifestValidateMs: number | null;
  manifestBytes: number | null;
  objectCount: number | null;
  objectsBytes: number | null;
  renderCriticalBytes: number | null;
  objectsParseMs: number | null;
  firstFrameStartedAt: number | null;
  lastFrameTs: number;
  frameTimeMs: number;
  fps: number;
  gpuFrameTimeMs: number | null;
  chunkCount: number;
  visibleChunkCount: number;
  drawCallsLastFrame: number;
  vertexCount: number;
  triangleCount: number;
  textureCount: number;
  pinCommentCount: number;
  pinIssueCount: number;
  textureFailures: TextureLoadFailure[];
};

function createStatsState(): StatsState {
  return {
    adapterName: null,
    deviceName: null,
    manifestLoadMs: null,
    chunksLoadMs: null,
    gpuUploadMs: null,
    textureLoadMs: null,
    timeToFirstFrameMs: null,
    manifestFetchMs: null,
    manifestParseMs: null,
    manifestValidateMs: null,
    manifestBytes: null,
    objectCount: null,
    objectsBytes: null,
    renderCriticalBytes: null,
    objectsParseMs: null,
    firstFrameStartedAt: null,
    lastFrameTs: 0,
    frameTimeMs: 0,
    fps: 0,
    gpuFrameTimeMs: null,
    chunkCount: 0,
    visibleChunkCount: 0,
    drawCallsLastFrame: 0,
    vertexCount: 0,
    triangleCount: 0,
    textureCount: 0,
    pinCommentCount: 0,
    pinIssueCount: 0,
    textureFailures: [],
  };
}

function unionObjectBounds(objects: Array<{ bounds: Bounds }>): Bounds | null {
  if (objects.length === 0) return null;
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const o of objects) {
    if (o.bounds.min.x < minX) minX = o.bounds.min.x;
    if (o.bounds.min.y < minY) minY = o.bounds.min.y;
    if (o.bounds.min.z < minZ) minZ = o.bounds.min.z;
    if (o.bounds.max.x > maxX) maxX = o.bounds.max.x;
    if (o.bounds.max.y > maxY) maxY = o.bounds.max.y;
    if (o.bounds.max.z > maxZ) maxZ = o.bounds.max.z;
  }
  const sx = maxX - minX,
    sy = maxY - minY,
    sz = maxZ - minZ;
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    size: { x: sx, y: sy, z: sz },
    diagonal: Math.hypot(sx, sy, sz),
  };
}

function perf(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

// ---------------------------------------------------------------------------
// Input wiring (orbit / dolly)
// ---------------------------------------------------------------------------

type InputListeners = { detach: () => void };

function attachInput(canvas: HTMLCanvasElement, viewer: WebGpuViewer): InputListeners {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  const onPointerDown = (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    viewer.noteInteraction();
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    const dx = (e.clientX - lastX) * 0.01;
    const dy = (e.clientY - lastY) * 0.01;
    lastX = e.clientX;
    lastY = e.clientY;
    viewer.orbit(dx, dy);
    viewer.noteInteraction();
  };
  const onPointerUp = (e: PointerEvent) => {
    dragging = false;
    (e.target as Element).releasePointerCapture?.(e.pointerId);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const f = e.deltaY > 0 ? 1.1 : 0.9;
    viewer.dolly(f);
    viewer.noteInteraction();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  return {
    detach: () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
}
