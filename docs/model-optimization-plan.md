# Model optimization plan

How we plan to take ViewMark from "renders a small GLB" to "renders a
multi-GB designer interior with confidence." This doc is the
**benchmark-driven** north star: every optimization here ships with a
measured before/after, not just a code change.

## Current GLB limitations

The Babylon GLB path that shipped MVP exhibits these costs:

| Cost | Source | Headroom |
|---|---|---|
| Initial parse blocks main thread | `SceneLoader` reads the whole GLB synchronously off the network response | M8 (worker parse) |
| Per-mesh JS overhead at >5k primitives | Babylon allocates a JS object per mesh + material + bind group | M3 (already done — WebGPU draws by chunk, not by JS mesh) |
| GPU memory grows linearly with mesh count | One vertex buffer per mesh in Babylon | M9 (instancing) |
| Textures are raw PNG/JPEG | GLB embeds them as-is; the browser decodes per-frame on a slow GPU | M11 (KTX2 / Basis Universal) |
| No LOD | GLB has no LOD concept; we always render full detail | M10 |
| No streaming | Babylon needs the whole GLB before rendering | M12 |

## ViewMark Scene Package pipeline

```
.max                       (designer source)
  │
  ▼
3ds Max batch export       (Windows worker, packages/max-scripts/export-to-glb.ms)
  │
  ▼
processed.glb              (durable artifact + Babylon fallback)
  │
  ▼
@viewmark/scene-optimizer  (worker-side; M2 — done)
  │
  ▼
ViewMark Scene Package     (manifest.json + chunks/*.bin, v1)
  │
  ▼
@viewmark/webgpu-viewer    (browser; M3 — done)
  │
  ▼
Designer / client sees the scene at 60 fps
```

The pipeline ships incrementally: every milestone in
[`webgpu-renderer-roadmap.md`](webgpu-renderer-roadmap.md) is a
verifiable step the worker / optimizer / viewer co-evolve through.

## Benchmark criteria

For each candidate optimization, capture before/after on the same machine
+ same scene:

| Metric | How we measure | Threshold |
|---|---|---|
| Manifest load time | `WebGpuViewerStats.manifestLoadMs` | < 200 ms on LAN |
| Chunks load time | `WebGpuViewerStats.chunksLoadMs` | < 4 s on LAN per 100 MB |
| GPU upload time | `WebGpuViewerStats.gpuUploadMs` | < 1 s per 100 MB chunked |
| Time-to-first-frame | `WebGpuViewerStats.timeToFirstFrameMs` | < 5 s for small scenes |
| Steady-state FPS | `WebGpuViewerStats.fps` | ≥ 50 (target 60) |
| Frame time stability | EWMA frame time over 10 s | < 25 ms p99 |
| Browser memory | Chrome devtools / `performance.memory` | < 1.5 GB main heap |
| Browser responsiveness | Manual: pinch / orbit during load | no >100 ms stalls |
| Behaviour on 2 GB scene | Open + orbit + drop a comment | doesn't OOM, frame > 15 fps |

All metrics are exposed via the `?dev=1` overlay in the viewer (see
`apps/web/src/app/viewer/[shareId]/webgpu-canvas.tsx → DevOverlay`).

## Target metrics for the next Windows test run

The next time we rent a Windows server (see
[`windows-max-test-ladder.md`](windows-max-test-ladder.md)) we should
capture the table below for each rung:

| Rung | Test file | Expected ranges |
|---|---|---|
| 1 (cube) | sanity | TTFF < 1 s · FPS 60 · `chunks: 1 / 1` |
| 2 (simple room, no textures) | small | TTFF < 1.5 s · FPS 60 · `chunks: 5–20` |
| 3 (standard materials) | small | TTFF < 2 s · FPS 60 · `chunks: 10–50` |
| 4 (bitmap textures) | medium | TTFF < 4 s · FPS ≥ 55 · expect `warnings` listing each base-colour texture (v1.1 lands them) |
| 5 (interior + furniture) | medium | TTFF < 6 s · FPS ≥ 50 · `chunks: 200–1k` |
| 6 (heavy) | large | TTFF < 15 s · FPS ≥ 40 · `chunks: 1k–5k` |
| 7 (V-Ray) | renderer | TTFF in line with rung 5 · materials downgraded · qualitative review |
| 8 (Corona) | renderer | same as V-Ray |

For rungs 5–8 also record:

- Browser memory before / during / after `loadScenePackage`.
- Whether the page stalls (>200 ms blocked main thread) during chunk
  upload.
- Whether camera orbit stays smooth during the first 30 s after load.

## What ships when

These are the optimization gates. Each is justified by a benchmark.

| Order | Optimization | Justification metric |
|---|---|---|
| 1 | **Texture support (M6 + M11)** — base-colour + KTX2 | rung-4 visual quality is currently `n/a` (no textures). KTX2 reduces texture VRAM by ~6× vs PNG. |
| 2 | **Exact triangle picking (M7)** | "click to comment" pin currently snaps to AABB centre; designers need pixel-accurate. |
| 3 | **Worker-thread parsing (M8)** | main-thread stall during chunk decode > 100 ms shows in rung 5+. |
| 4 | **Instancing (M9)** | interior scenes with N copies of one chair currently produce N chunks; cuts upload size by 5–20× on rung 6. |
| 5 | **LOD (M10)** | rung 6 FPS < 40 with full detail; LOD is the only sustainable path. |
| 6 | **Streaming queue (M12)** | once LOD + textures are in, full scene exceeds load-time budget; need frustum-prioritized streaming. |
| 7 | **Occlusion culling (M13)** | only after instancing; needed for rung 6+ FPS > 50 at large scales. |
| 8 | **meshopt (M14) + binary format v2 (M15)** | reduces network payload by ~3× on rung 5+; opens path to 2 GB scenes within typical broadband budget. |

## What 2 GB looks like

We will **not** claim 2 GB scene support until we benchmark it. A
back-of-envelope: 2 GB raw geometry ≈ 50M triangles. With meshopt's ~3×
compression + LOD's typical 5× reduction in resident set + texture KTX2
of typical 6× → resident GPU footprint of about
`2 GB / (3 × 5 × 6) ≈ 22 MB` for the visible LOD set. That's
comfortable. Getting there requires every box above (M6–M15).

Until then the viewer's README and dashboard copy must say
**"experimental WebGPU viewer; large-scene support not yet proven"** —
no overselling.
