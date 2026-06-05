/**
 * Chunk loading priority — M12 streaming skeleton.
 *
 * Today the viewer fetches every chunk on `loadScenePackage`. For 2-5 GB
 * Scene Packages this dominates time-to-first-frame and browser memory.
 * M12 in the renderer roadmap is "streaming chunk fetcher with
 * frustum-priority queue" — this module is the pure, unit-testable core
 * of that priority queue, separated from the network/HTTP plumbing so
 * the buffered fetch loop can adopt it without a big-bang rewrite.
 *
 * **Honest status:** this module is shipped as a SKELETON. It is unit
 * tested (`test/chunk-priority.test.ts`) and exported, but the
 * `package-loader.loadScenePackage()` function still fetches every chunk
 * up-front. Wiring this into the loader is the next milestone — see
 * `docs/large-scene-validation.md` § "Streaming chunk loader" for the
 * plan. Until then the viewer's behaviour for 2-5 GB scenes is
 * "load everything then render", which won't actually finish on a
 * laptop browser.
 */

import type { Bounds } from '@viewmark/scene';

/** Tuple form is friendlier for tests and inline literals; we convert
 *  on the boundary to/from the manifest's `{x, y, z}` Vec3 form. */
export type Vec3Tuple = [number, number, number];

/** Camera/viewer state the priority function needs. Kept POJO so callers
 *  don't have to import the renderer's camera class. */
export type ViewerCameraState = {
  /** World-space camera position. */
  eyeWorld: Vec3Tuple;
  /** Forward direction (must be unit-length). */
  forwardWorld: Vec3Tuple;
  /** Half-FOV in radians — used as a soft frustum cone test. */
  halfFovRadians: number;
};

export type ChunkPriorityInput = {
  /** Chunk id — opaque, just echoed in the output. */
  id: string;
  /** World-axis-aligned bounds. */
  bounds: Bounds;
};

export type ChunkPriorityResult = {
  id: string;
  priority: number;
  inFrustum: boolean;
  distanceToCenter: number;
};

/**
 * Score a chunk: higher = load sooner.
 *
 *   - In-frustum chunks always outrank out-of-frustum chunks.
 *   - Within each tier, closer chunks outrank farther chunks.
 *   - Larger chunks (bigger bounds diagonal) get a small boost so the
 *     viewer paints something recognisable as fast as possible.
 *
 * The number is unitless; only the relative ordering matters.
 */
export function scoreChunk(
  chunk: ChunkPriorityInput,
  camera: ViewerCameraState,
): ChunkPriorityResult {
  const c = chunk.bounds.center;
  const toChunk: Vec3Tuple = [
    c.x - camera.eyeWorld[0],
    c.y - camera.eyeWorld[1],
    c.z - camera.eyeWorld[2],
  ];
  const distance = Math.hypot(toChunk[0], toChunk[1], toChunk[2]);
  // dot product with normalized forward
  const dot =
    distance === 0
      ? 1
      : (toChunk[0] * camera.forwardWorld[0] +
          toChunk[1] * camera.forwardWorld[1] +
          toChunk[2] * camera.forwardWorld[2]) /
        distance;
  // Soft frustum test: anything within cos(halfFov) of forward is "in".
  // Treat halfFov as a CONE (we don't have aspect ratio here) — good
  // enough for prioritisation; the full GPU frustum test still kicks in
  // when rendering.
  const cosHalfFov = Math.cos(camera.halfFovRadians);
  const inFrustum = dot >= cosHalfFov;
  const sizeBoost = chunk.bounds.diagonal;

  // Compose: in-frustum tier dominates via a huge constant; inside each
  // tier, prefer closer + larger.
  const tier = inFrustum ? 1e6 : 0;
  // Map distance to a 0..1 score so size-boost can nudge ties.
  const distanceScore = 1 / (1 + distance);
  const priority = tier + distanceScore * 1000 + sizeBoost * 0.001;

  return { id: chunk.id, priority, inFrustum, distanceToCenter: distance };
}

/**
 * Sort chunks by priority, highest first. Stable for equal priorities.
 * Returns a new array — callers can still hold the input list.
 */
export function prioritizeChunks(
  chunks: readonly ChunkPriorityInput[],
  camera: ViewerCameraState,
): ChunkPriorityResult[] {
  return chunks
    .map((c) => scoreChunk(c, camera))
    .sort((a, b) => b.priority - a.priority);
}

// ---------------------------------------------------------------------------
// Streaming progress tracker — for the dev overlay
// ---------------------------------------------------------------------------

/**
 * Tiny FSM for "which chunk is in which load state". Lives next to the
 * priority function because the dev overlay metrics the user asked for
 * (`loaded`, `pending`, `failed`, time-to-first-visible-chunk) are
 * derived from these transitions.
 */
export type ChunkLoadState = 'pending' | 'inflight' | 'loaded' | 'failed';

export class StreamingProgressTracker {
  private readonly state: Map<string, ChunkLoadState> = new Map();
  private readonly firstVisibleChunkAt: { id: string; tMs: number } | null = null;
  private timeFirstVisibleMs: number | null = null;
  private timeFirstFrameMs: number | null = null;

  constructor(chunkIds: readonly string[]) {
    for (const id of chunkIds) this.state.set(id, 'pending');
  }

  markInflight(id: string): void {
    if (this.state.has(id)) this.state.set(id, 'inflight');
  }

  markLoaded(id: string, isVisible: boolean, tMsSinceStart: number): void {
    if (!this.state.has(id)) return;
    this.state.set(id, 'loaded');
    if (isVisible && this.timeFirstVisibleMs == null) {
      this.timeFirstVisibleMs = tMsSinceStart;
    }
  }

  markFailed(id: string): void {
    if (this.state.has(id)) this.state.set(id, 'failed');
  }

  markFirstFrame(tMsSinceStart: number): void {
    if (this.timeFirstFrameMs == null) this.timeFirstFrameMs = tMsSinceStart;
  }

  snapshot(): {
    total: number;
    loaded: number;
    inflight: number;
    pending: number;
    failed: number;
    timeToFirstVisibleMs: number | null;
    timeToFirstFrameMs: number | null;
  } {
    let loaded = 0;
    let inflight = 0;
    let pending = 0;
    let failed = 0;
    for (const s of this.state.values()) {
      if (s === 'loaded') loaded++;
      else if (s === 'inflight') inflight++;
      else if (s === 'pending') pending++;
      else failed++;
    }
    return {
      total: this.state.size,
      loaded,
      inflight,
      pending,
      failed,
      timeToFirstVisibleMs: this.timeFirstVisibleMs,
      timeToFirstFrameMs: this.timeFirstFrameMs,
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

