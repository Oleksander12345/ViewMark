# C3 soak plan & calibration (Phase 7)

Goal: validate the heavy lane end-to-end and turn the currently-uncalibrated
memory heuristics into measured values. Run on the two target single-server
profiles (128GB and 240GB RAM) with PostgreSQL, Redis, MinIO, API, the normal
worker, and the heavy worker (`dev:heavy`/`start:heavy`) all co-located, with
`VIEWMARK_EXTERNAL_MERGE_ENABLED=true` and `VIEWMARK_HEAVY_LANE_ENABLED=true`.

## Scene ladder

Run each class several times; mix in a stream of small/normal uploads to verify
the normal lane is not starved.

| Class | Expectation |
|---|---|
| 0.5GB | FAST_IN_MEMORY, normal queue, READY |
| 1GB   | FAST_IN_MEMORY (if it fits budget), READY |
| 2GB   | FAST_IN_MEMORY when RAM is ample; NOT forced to External Merge |
| 3.5GB | FAST or External Merge depending on estimated peak vs budget |
| 5GB   | External Merge via heavy lane when over budget; READY (not REQUIRES_ATTENTION) |
| >5GB  | REQUIRES_ATTENTION (manual_async); never processed |

## Measure (per run)

- **peak RSS** of the heavy worker — `/proc/<pid>/status:VmHWM`, `process.memoryUsage().rss` samples, or cgroup `memory.peak`. Expect ~O(one part), flat with scene size for External Merge.
- **processing duration** (queued→READY) and per-stage (`ProcessingJobEvent` durations).
- **free memory** / commit low-water (`free -m` sampling, cgroup `memory.current`).
- **REQUIRES_ATTENTION rate** and reasons (`processingStrategy.requiresAttentionReason`).
- **watchdog / cgroup events** — `memory-watchdog.breach` logs; `dmesg | grep -i oom`; systemd `MemoryMax` kills.
- **normal queue impact** — p50/p95 of small jobs while a heavy job runs (must not stall).
- **viewer package verification** — `verifyViewerPackage` passes; the shared link loads in the WebGPU viewer.

## Calibrate

Use the measurements to set, then re-run to confirm:

- `estimatePeakMemoryBytes` multipliers (`GEOMETRY_WORKING_MULTIPLIER` 3, `FILE_SIZE_PEAK_FALLBACK_MULTIPLIER` 6, `LOW_CONFIDENCE_PEAK_INFLATION` 1.5 in `scene-processing.ts`) → align the estimate to the measured FAST-path peak RSS with a safety margin so the FAST↔External boundary lands where the box actually OOMs.
- `VIEWMARK_WORKER_MEMORY_BUDGET_MB` → safe fast-path budget (e.g. 128GB box: ~60–80GB; 240GB: ~150–170GB) — start conservative, raise only with soak evidence.
- `VIEWMARK_SYSTEM_MEMORY_FLOOR_MB` → measured steady-state of OS+PG+Redis+MinIO+API+normal worker, with headroom.
- `VIEWMARK_FAST_PATH_SAFETY_RATIO` → lower (e.g. 0.7) if peaks overshoot estimates, raise (toward 0.9) only once estimates track reality.
- `MemoryMax`/`mem_limit` for the heavy worker (see `docs/heavy-worker-memory-limits.md`) → just above observed heavy peak RSS, below the system floor boundary.

## Pass criteria

5GB reaches READY via External Merge with peak RSS bounded (not scaling with
scene size); >5GB is REQUIRES_ATTENTION; no kernel OOM-killer events; PG/Redis/
MinIO never the victim; normal jobs keep flowing; any hard kill is converted to
REQUIRES_ATTENTION by the reconciler.
