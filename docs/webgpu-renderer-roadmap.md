# WebGPU renderer roadmap

A decision log for the move from Babylon.js to a ViewMark-native WebGPU
renderer, plus the milestone ladder we'll execute against.

## Why Babylon is no longer the long-term foundation

Babylon.js shipped ViewMark's product-validation MVP. It proved the
`.max → .glb → comments + issues + AI summary + viewer pins` loop. We're
grateful for that. But to ship the v1 product we promised (browser-native
review of multi-hundred-MB interior scenes), Babylon stops paying:

- **Per-mesh JS overhead.** Babylon allocates one `AbstractMesh` per
  primitive plus material/scene-graph objects. Interior scenes routinely
  produce 5–20k primitives; the JS bookkeeping dominates frame time
  long before the GPU does.
- **One-shot loaders.** `SceneLoader` reads a whole GLB into memory in
  one pass. There is no chunk-level streaming, LOD, or background-thread
  parse. A 1.5 GB GLB never finishes loading on Chrome on a laptop;
  Babylon doesn't have the affordances to fix that.
- **Renderer feature surface ≫ what we need.** Particles, physics,
  procedural textures, animation graphs, GPU compute pipelines, XR,
  shadows, GI… we don't ship any of it. Carrying the framework just to
  get a GLB renderer means we pay for everything we don't use, every
  frame, every byte over the wire.
- **We can't shape the file format.** Babylon reads GLB. If we want
  chunk-level streaming + occlusion / frustum culling at object
  granularity, we need a file format we control. Babylon doesn't help
  us get one.

So we keep Babylon as a *temporary* dev-only fallback behind
`?engine=babylon` and build the production viewer ourselves.

## Why WebGPU-native rendering is required for ViewMark differentiation

The product story is "open a 1+ GB interior scene in the browser, leave
client comments, see AI scene review." That's a GPU-bound workload with
a streaming-bound asset story. WebGPU is the only browser GPU API that
lets us:

- Drive **explicit pipeline + bind-group + buffer layouts** with no
  driver-side JS reinterpretation between frames.
- Use **modern shading** with predictable cost (WGSL), with first-class
  compute (for future culling, parsing, LOD selection).
- Map **typed arrays directly to GPU memory** — no implicit copies per
  draw call, no hidden JS allocator.
- Render at **device pixel ratio without paying for full WebGL fallbacks**
  (we'll show a WebGPU-required screen for unsupported browsers).

WebGL 2 would still work today, but it would be the wrong architectural
investment: every WebGL 2 trick has a WebGPU successor that's cheaper,
and Chrome/Edge desktop coverage is already at ~90%+ for our target
audience (professional designers on modern hardware).

## Why WebGPU alone is not enough for 2 GB scenes

WebGPU is necessary, not sufficient. A 2 GB interior scene won't open in
any browser today even with a perfect renderer because:

1. **Whole-scene parse blocks the main thread.** Even a 200 MB GLB
   stalls the renderer for several seconds. Multi-GB needs streaming
   parse off the main thread.
2. **GPU memory is bounded.** A laptop dGPU is ~4–8 GB VRAM; integrated
   GPUs much less. We need LODs and instancing so the *resident* footprint
   stays under that.
3. **Visibility hides most of the cost.** A typical interior camera sees
   ~5–15% of the scene; frustum + occlusion culling at chunk granularity
   collapses the working set by an order of magnitude — but only if the
   asset can be culled chunk-by-chunk.
4. **Texture memory dwarfs geometry.** Uncompressed bitmaps are the long
   pole; we need KTX2/Basis Universal transcoding to ship them
   browser-friendly.

So the **renderer is one of four investments** that have to land together.
The roadmap below sequences them.

## Current limitations (today)

- Vertex format is `position + uv` only. Per-triangle normals derived in
  the fragment shader from screen-space derivatives.
- Per-chunk draw call (no instancing).
- **Textures: `baseColorTexture` only** (v1.1). No normal / metalness /
  emissive maps yet. Raw PNG/JPEG/WebP — no KTX2/Basis (M11), no mipmap
  generation, no resizing.
- Picking is AABB-against-object — not exact triangle picking.
- Frustum culling is implemented but `enableFrustumCulling` is on by
  default; conservative correctness is verified by unit tests but a
  pathological scene with one giant root chunk would still draw it all.
- v1 stores nothing about LOD — chunks are 1:1 with glTF primitives.
- No texture streaming, no chunk streaming. The viewer fetches every
  chunk on `loadScenePackage`.
- Click-to-comment places the pin at world origin in v1 (the picking ray
  identifies the right object but doesn't yet return the hit point). v2
  will return `worldPosition`.

## MVP milestones

| # | Milestone | Status |
|---|---|---|
| M0 | Babylon viewer validates the product loop | ✅ done |
| M1 | `packages/viewmark-scene` — manifest + binary chunk codec | ✅ done |
| M2 | `packages/scene-optimizer` — GLB → ViewMark Scene Package | ✅ done |
| M3 | `packages/webgpu-viewer` — orbit camera, lit pipeline, projection, AABB pick, frustum cull | ✅ done |
| M4 | Worker integration — produce `viewerAsset` on every READY model version | ✅ done |
| M5 | Public viewer route is WebGPU-primary; Babylon behind `?engine=babylon` | ✅ done |
| M6 | Texture support — base-colour texture in v1.1 package + WGSL | ✅ done |
| M7 | Exact triangle picking (per-triangle world-space hit) | ⬜ next |
| M8 | Worker-thread chunk parsing (offload from main thread) | ⬜ |
| M9 | Instancing of repeated chunks (chair/table multiples) | ⬜ |
| M10 | LOD: optimizer emits multiple decimation tiers per chunk | ⬜ |
| M11 | KTX2/Basis Universal textures with browser transcoder | ⬜ |
| M12 | Streaming chunk fetcher with frustum-priority queue | ⬜ |
| M13 | Occlusion culling (HZB or two-pass) | ⬜ |
| M14 | meshopt compression of vertex + index buffers | ⬜ |
| M15 | Custom binary format v2 (combined chunks, layout-aware) | ⬜ |

## Future appendix

- **meshopt** — `meshoptimizer`'s WASM build is the natural way to add
  delta-quantized positions and Huffman-coded indices. Drop-in to the
  optimizer; reader integrates with chunk-codec.ts.
- **KTX2 / texture compression** — `basis_transcoder.js` via WASM
  decodes to BC7 (desktop) / ASTC (mobile) at load time. Required before
  M11 ships.
- **LOD strategy** — start with two tiers per chunk (full + 25%). Pick
  tier per frame by chunk screen-space size. Geometry-only first; texture
  LOD comes with KTX2.
- **Streaming** — manifest already carries per-chunk bounds; v2 will add
  a priority queue ordered by `(in-frustum, screen-space radius)`.
- **Instancing** — optimizer needs to detect shared mesh data and emit
  one chunk + N transform matrices instead of N chunks.
- **Occlusion / frustum culling** — frustum is here. Occlusion lands
  after we have instancing (Z-prepass on the GPU then HZB selection).
- **Worker-based parsing** — `decodeChunk` is already pure; wrapping it
  in a worker pool is mechanical.
- **Custom binary format v2** — when the cost of multiple `fetch()` calls
  per chunk dominates (typical at >1k chunks), merge into a single
  packed `.vmscene` file with internal offsets, keeping `manifest.json`
  as the directory.

Doc owners: each milestone gets a short follow-up doc when it lands.
This file is the index.
