# Large-scene validation

ViewMark's 2-5 GB pipeline has the architectural moves in place but is
NOT proven end-to-end yet. This doc is the ladder we'll climb to prove
it — what to run, what to record, and what counts as a pass at each step.

The ladder is operator-driven, not automated. Tests in CI run on tiny
fixtures because they have to be self-contained; everything below 1 GB
is fast enough to run live.

## Ladder rungs

| Rung | Source size | Goal | Pass threshold |
|---|---|---|---|
| 1 | 300 MB | Baseline conversion + viewer end-to-end | Conversion < 5 min, TTFF < 5 s, FPS ≥ 50, browser memory ≤ 1 GB |
| 2 | 500 MB | First "real designer scene" tier | Conversion < 10 min, TTFF < 10 s, FPS ≥ 40, browser memory ≤ 1.5 GB |
| 3 | 1 GB | Single-export upper bound | Conversion < 20 min, TTFF < 20 s, FPS ≥ 30, browser memory ≤ 2 GB |
| 4 | 2 GB (MAX_ARCHIVE) | First split-export scenario | `MAX_SPLIT_STRATEGY=selected`, parts ≤ 10, merge OK, TTFF probably won't meet target — capture actual |
| 5 | 5 GB (MAX_ARCHIVE) | Stretch goal — viewer streaming required | Almost certainly fails to render today; capture WHERE it fails |

Rungs 1–3 should pass on a stock Windows worker today. Rungs 4–5 require
the streaming chunk loader (M12) to be wired into `package-loader.ts`,
which currently has only the priority skeleton (see Streaming chunk
loader below).

## What to record per rung

Capture into a per-run dated report
(`docs/large-scene-validation-<date>.md`):

### Conversion stage

- Total duration (`job.success.durationMs`).
- Peak worker RAM (`task manager` or `pidstat` on Linux).
- 3ds Max peak RAM (separate, distinct from worker RAM).
- Archive: file count, compressed / uncompressed bytes, rejected
  entries — straight from the dashboard's **Archive** block.
- Relink: `relinkedTextureCount`, `missingTextureCountAfterRelink`.
- Split-export: `splitStrategy` (resolved, not requested),
  `partsCount`, per-part durations + sizes.
- `processed.glb` size (or sum of part sizes).

### Optimizer stage

- Optimizer duration (worker logs).
- Optimizer peak RAM.
- `Scene Package` chunk count, total size.
- `extractedTextures` and `skippedTextures`.

### Viewer stage

- Viewer time-to-first-frame (`?dev=1` overlay).
- FPS steady-state (after 30 s).
- Browser memory peak.
- Console errors.
- Chunks loaded vs total — relevant once streaming is wired.

## Streaming chunk loader (M12)

The package loader at `packages/webgpu-viewer/src/package-loader.ts`
fetches every chunk on `loadScenePackage`. For rungs 4 and 5 this is
the wall — 2-5 GB of `chunks/*.bin` will not stream over typical
bandwidth without UI feedback, and even if it does, the browser runs
out of memory before render.

What landed in this milestone: a pure, unit-tested priority module at
`packages/webgpu-viewer/src/chunk-priority.ts`. It exports:

- `scoreChunk(chunk, camera)` — frustum + distance score
- `prioritizeChunks(chunks, camera)` — sorted iterator
- `StreamingProgressTracker` — `markInflight` / `markLoaded` / snapshot
  for the dev overlay

What still has to land:

1. **Threading the queue through `package-loader.loadScenePackage`** —
   replace the existing `Promise.all(chunks.map(fetch))` with a
   bounded-concurrency queue driven by `prioritizeChunks`. Drop the
   `awaiting all` semantics; return as soon as the high-priority subset
   resolves, then continue in the background.
2. **First-frame trigger** — render once the visible chunks are loaded,
   regardless of pending. Today the viewer waits for all chunks.
3. **Dev overlay metrics** — read `StreamingProgressTracker.snapshot()`
   and surface `loaded / pending / failed`, `timeToFirstVisibleMs`.
4. **Eviction** — once total resident bytes exceed a budget (e.g. 1 GB
   on integrated GPU, 4 GB on dGPU), drop the lowest-priority loaded
   chunk before fetching the next. (Out of scope for the skeleton.)

## Texture compression status

KTX2 / Basis Universal is the long pole for 2-5 GB *textured* scenes.
Raw PNG/JPEG textures dominate VRAM and bandwidth. See
[`texture-compression-plan.md`](texture-compression-plan.md) for the
shape — implementation is not in this milestone.

## What WILL fail today

Be honest with operators on the ladder:

- **Rung 4 (2 GB)** — conversion succeeds with
  `MAX_SPLIT_STRATEGY=selected`, optimizer succeeds with
  `VIEWMARK_STREAMING=1`, but the viewer's `package-loader` will OOM
  the browser tab during the up-front fetch loop. Until M12 is wired
  the actual user-visible behaviour is "spinner forever".
- **Rung 5 (5 GB)** — likely fails at the optimizer too: it streams
  through the GLB once but the merged Scene Package still has to fit
  uploadable chunks into RAM during write. Capture *where* it fails.

## Worker RAM expectations

| Stage | Expected peak (per GB of source) |
|---|---|
| Download to disk | ~50 MB (stream buffer) |
| Archive extract | one entry's `uncompressedSize` resident |
| 3ds Max load (single export) | ≈ 3× source size — load + working set + exporter buffer |
| 3ds Max load (`MAX_SPLIT_STRATEGY=selected`) | ≈ 2× source size — load baseline + one batch's exporter buffer |
| 3ds Max load (`MAX_SPLIT_STRATEGY=merge`) | ≈ batch size only — no whole-scene resident |
| Optimizer (`VIEWMARK_STREAMING=1`) | ≈ one merge bucket (low MB) |
| Optimizer (buffered) | ≈ 1.5× GLB size |
| Scene Package upload | streamed |

Rule of thumb: a Windows worker with 32 GB of RAM should pass rungs 1-3
without tuning, and rung 4 with `selected` split + streaming optimizer
opt-in. Rung 5 needs M12 first.
