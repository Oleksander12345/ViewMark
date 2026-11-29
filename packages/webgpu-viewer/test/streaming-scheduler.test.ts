import { describe, expect, it } from 'vitest';

import { type ViewerCameraState } from '../src/chunk-priority';
import { StreamingScheduler, boundsAround, type SchedulerChunk } from '../src/streaming-scheduler';

// Camera at the origin looking down +Z, ~57° half-FOV cone.
const camera: ViewerCameraState = {
  eyeWorld: [0, 0, 0],
  forwardWorld: [0, 0, 1],
  halfFovRadians: 1.0,
};

// A: in front, close · C: in front, far · B: behind (out of frustum).
function scene(bytes = 100): SchedulerChunk[] {
  return [
    { id: 'A', bounds: boundsAround([0, 0, 10], 2), bytes },
    { id: 'C', bounds: boundsAround([0, 0, 30], 2), bytes },
    { id: 'B', bounds: boundsAround([0, 0, -10], 2), bytes },
  ];
}

describe('StreamingScheduler — fetch ordering', () => {
  it('fetches the highest-priority pending chunks up to maxInflight', () => {
    const s = new StreamingScheduler(scene(), { maxInflight: 2 });
    const plan = s.plan(camera);
    // In-frustum closest first; behind chunk last and excluded by the slot cap.
    expect(plan.fetch).toEqual(['A', 'C']);
    expect(plan.evict).toEqual([]);
  });

  it('does not re-fetch inflight/loaded chunks; fills freed slots next plan', () => {
    const s = new StreamingScheduler(scene(), { maxInflight: 2 });
    for (const id of s.plan(camera).fetch) s.markInflight(id);
    // No free slots → nothing new.
    expect(s.plan(camera).fetch).toEqual([]);
    // Finish A + C; now B (the last pending) is fetched.
    s.markLoaded('A');
    s.markLoaded('C');
    expect(s.plan(camera).fetch).toEqual(['B']);
    expect(s.snapshot()).toMatchObject({ loaded: 2, pending: 1, inflight: 0 });
  });

  it('skips failed chunks', () => {
    const s = new StreamingScheduler(scene(), { maxInflight: 1 });
    s.markInflight('A');
    s.markFailed('A');
    // A is failed → next fetch is the next-priority pending (C).
    expect(s.plan(camera).fetch).toEqual(['C']);
    expect(s.snapshot().failed).toBe(1);
  });
});

describe('StreamingScheduler — eviction', () => {
  function loadAll(): StreamingScheduler {
    const s = new StreamingScheduler(scene(100), { maxInflight: 3, maxLoadedBytes: 150 });
    for (const id of ['A', 'C', 'B']) {
      s.markInflight(id);
      s.markLoaded(id);
    }
    return s;
  }

  it('evicts lowest-priority loaded chunks until under the VRAM budget', () => {
    const s = loadAll();
    expect(s.snapshot().loadedBytes).toBe(300);
    const plan = s.plan(camera);
    // 300 → keep closest (A); evict B (behind) then C (far) → 100 ≤ 150.
    expect(plan.evict).toEqual(['B', 'C']);
    expect(plan.fetch.includes('A')).toBe(false); // never evict + fetch the same set
  });

  it('markEvicted frees bytes and returns the chunk to pending (re-fetchable)', () => {
    const s = loadAll();
    for (const id of s.plan(camera).evict) s.markEvicted(id);
    const snap = s.snapshot();
    expect(snap.loadedBytes).toBe(100); // only A remains
    expect(snap.loaded).toBe(1);
    expect(snap.pending).toBe(2);
    // Evicted chunks can be fetched again when they matter.
    expect(s.plan(camera).fetch).toContain('C');
  });

  it('no eviction when under budget or budget disabled', () => {
    const under = new StreamingScheduler(scene(10), { maxInflight: 3, maxLoadedBytes: 1000 });
    for (const id of ['A', 'C', 'B']) {
      under.markInflight(id);
      under.markLoaded(id);
    }
    expect(under.plan(camera).evict).toEqual([]);

    const noBudget = new StreamingScheduler(scene(100), { maxInflight: 3 });
    for (const id of ['A', 'C', 'B']) {
      noBudget.markInflight(id);
      noBudget.markLoaded(id);
    }
    expect(noBudget.plan(camera).evict).toEqual([]);
  });
});
