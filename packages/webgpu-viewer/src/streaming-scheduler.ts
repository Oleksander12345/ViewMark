/**
 * Spatial streaming scheduler — M12.
 *
 * The pure decision core that turns the {@link chunk-priority} ordering into
 * concrete "fetch these / evict those" instructions, so the viewer can load a
 * 2-5 GB Scene Package progressively (camera-first) under a fixed VRAM budget
 * instead of fetching + uploading every chunk up front.
 *
 * It owns no I/O and no GPU resources — the caller drives it:
 *   1. each frame (or on camera move) call {@link plan} with the camera state;
 *   2. fetch the returned `fetch` ids, calling {@link markInflight} then
 *      {@link markLoaded} / {@link markFailed};
 *   3. drop the GPU buffers of the returned `evict` ids and call
 *      {@link markEvicted} (an evicted chunk returns to `pending` and can be
 *      re-fetched when it re-enters view).
 *
 * Pure + synchronous → fully unit-testable without a browser or network.
 */
import type { Bounds } from '@viewmark/scene';

import { prioritizeChunks, type ChunkLoadState, type ViewerCameraState } from './chunk-priority';

/** A chunk the scheduler manages: world bounds drive priority, bytes drive the budget. */
export type SchedulerChunk = {
  id: string;
  bounds: Bounds;
  /** Transport (or GPU) size in bytes — what counts against the VRAM budget. */
  bytes: number;
};

export type SchedulerConfig = {
  /** Max chunks fetching at once (network concurrency). */
  maxInflight: number;
  /**
   * VRAM budget in bytes. When the loaded set exceeds it, the lowest-priority
   * loaded chunks (farthest / out-of-frustum first) are evicted until under
   * budget. 0 or undefined disables eviction (load-and-keep).
   */
  maxLoadedBytes?: number;
};

export type SchedulePlan = {
  /** Chunk ids to start fetching now, highest priority first. */
  fetch: string[];
  /** Loaded chunk ids to drop now (over the VRAM budget). */
  evict: string[];
};

export type SchedulerSnapshot = {
  total: number;
  pending: number;
  inflight: number;
  loaded: number;
  failed: number;
  loadedBytes: number;
};

export class StreamingScheduler {
  private readonly chunks: Map<string, SchedulerChunk>;
  private readonly state = new Map<string, ChunkLoadState>();
  private readonly maxInflight: number;
  private readonly maxLoadedBytes: number;
  private loadedBytes = 0;
  private inflight = 0;

  constructor(chunks: readonly SchedulerChunk[], config: SchedulerConfig) {
    this.chunks = new Map(chunks.map((c) => [c.id, c]));
    for (const c of chunks) this.state.set(c.id, 'pending');
    this.maxInflight = Math.max(1, Math.floor(config.maxInflight) || 1);
    this.maxLoadedBytes = Math.max(0, config.maxLoadedBytes ?? 0);
  }

  markInflight(id: string): void {
    if (this.state.get(id) === 'pending') {
      this.state.set(id, 'inflight');
      this.inflight += 1;
    }
  }

  markLoaded(id: string): void {
    if (this.state.get(id) === 'inflight') {
      this.state.set(id, 'loaded');
      this.inflight -= 1;
      this.loadedBytes += this.chunks.get(id)?.bytes ?? 0;
    }
  }

  markFailed(id: string): void {
    if (this.state.get(id) === 'inflight') {
      this.state.set(id, 'failed');
      this.inflight -= 1;
    }
  }

  /** Drop a loaded chunk back to `pending` so it can be re-fetched later. */
  markEvicted(id: string): void {
    if (this.state.get(id) === 'loaded') {
      this.state.set(id, 'pending');
      this.loadedBytes -= this.chunks.get(id)?.bytes ?? 0;
    }
  }

  stateOf(id: string): ChunkLoadState | undefined {
    return this.state.get(id);
  }

  /**
   * Decide what to fetch and what to evict for the current camera.
   *
   * - `fetch`: the highest-priority `pending` chunks, up to the free inflight
   *   slots. In-frustum chunks always come before out-of-frustum ones (the
   *   priority function guarantees that), closer before farther.
   * - `evict`: only when over the VRAM budget — the lowest-priority `loaded`
   *   chunks (farthest / out-of-frustum first), enough to get back under budget.
   *   A chunk is never both fetched and evicted (disjoint state sets).
   */
  plan(camera: ViewerCameraState): SchedulePlan {
    const prioritized = prioritizeChunks(
      [...this.chunks.values()].map((c) => ({ id: c.id, bounds: c.bounds })),
      camera,
    );

    const fetch: string[] = [];
    let slots = this.maxInflight - this.inflight;
    for (const p of prioritized) {
      if (slots <= 0) break;
      if (this.state.get(p.id) === 'pending') {
        fetch.push(p.id);
        slots -= 1;
      }
    }

    const evict: string[] = [];
    if (this.maxLoadedBytes > 0 && this.loadedBytes > this.maxLoadedBytes) {
      // Walk priority ascending (lowest first) — out-of-frustum/far chunks evict
      // before anything the user is likely looking at.
      let projected = this.loadedBytes;
      for (let i = prioritized.length - 1; i >= 0 && projected > this.maxLoadedBytes; i--) {
        const id = prioritized[i]!.id;
        if (this.state.get(id) === 'loaded') {
          evict.push(id);
          projected -= this.chunks.get(id)?.bytes ?? 0;
        }
      }
    }

    return { fetch, evict };
  }

  snapshot(): SchedulerSnapshot {
    let pending = 0;
    let inflight = 0;
    let loaded = 0;
    let failed = 0;
    for (const s of this.state.values()) {
      if (s === 'pending') pending += 1;
      else if (s === 'inflight') inflight += 1;
      else if (s === 'loaded') loaded += 1;
      else failed += 1;
    }
    return {
      total: this.state.size,
      pending,
      inflight,
      loaded,
      failed,
      loadedBytes: this.loadedBytes,
    };
  }
}

/** Bounds helper for tests / callers that only have a center + diagonal. */
export function boundsAround(center: [number, number, number], diagonal: number): Bounds {
  const h = diagonal / 2 / Math.sqrt(3);
  return {
    min: { x: center[0] - h, y: center[1] - h, z: center[2] - h },
    max: { x: center[0] + h, y: center[1] + h, z: center[2] + h },
    center: { x: center[0], y: center[1], z: center[2] },
    size: { x: 2 * h, y: 2 * h, z: 2 * h },
    diagonal,
  };
}
