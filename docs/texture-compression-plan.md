# Texture compression plan (KTX2 / Basis Universal)

KTX2/Basis is the single biggest lever left for 2-5 GB textured scenes:
roughly 6× smaller textures on disk and in VRAM, with a single decode
pass on the GPU. This document is the plan; code lands in a follow-up.

## Why it matters now

Today the Scene Package ships textures as raw `image/jpeg|png|webp`
bytes pulled out of the GLB. For a designer scene with 200× 4K
bitmaps:

- 200 × 16 MB (4096²) = **3.2 GB** of uncompressed pixel data once on
  the GPU.
- VRAM on a laptop integrated GPU is 1-2 GB.
- Result: the viewer either falls back to system memory (slow) or
  refuses to load the texture set.

KTX2 with Basis Universal supercompression encodes each texture once
into a single transcodable format. The browser decodes to BC7 (desktop
dGPU) or ASTC (mobile / Apple Silicon) at load time:

- Same 200 × 4K set at BC7 ≈ 1 MB each = **200 MB**, plus a smaller
  on-disk artefact. Comfortably fits VRAM.

## Stage 1 — Resize-only first step (smallest useful win)

Even before KTX2 ships, capping textures at 4096² removes 90% of the
worst cases. Designer scenes often carry 8K-or-larger textures the
viewer can't usefully display.

- Read max-edge from `MAX_TEXTURE_SIZE` env (default 4096).
- During scene-optimizer texture extraction, if `width > MAX_TEXTURE_SIZE`
  or `height > MAX_TEXTURE_SIZE`, resize using `sharp` (already in the
  worker dependency tree via scene-analyzer's `image-size` path).
- Write a warning on the Scene Package: `texture.resized` with
  `{original: [w, h], resized: [w, h]}`.
- Failure → keep the original, warn `texture.resize-failed`.

Estimated effort: ~1 day. Drops the worst-case 8K textures by 4× in
bytes (16× in pixels).

## Stage 2 — Generate mipmaps

Required for the viewer to sample at multiple distances without
shimmering. `sharp` can emit a mipmap chain or we can pre-compute pyramid
levels into separate Scene Package entries.

Adds maybe 30% to the per-texture byte cost but removes one of the
biggest sources of visible artefacts at distance.

## Stage 3 — KTX2 / Basis Universal

The actual win.

**Encoder choice:** Khronos's `basisu` (`@cgcheck/basis-universal-js`
wraps it). It's WASM, no native build. Encoding is slow (~seconds per
4K texture) but happens once per upload.

**Worker side (scene-optimizer):**

1. New stage between texture extraction and Scene Package emit.
2. For each `image/jpeg|png|webp` texture:
   - Skip already-KTX2 textures (forward-compat).
   - Optional: resize to `MAX_TEXTURE_SIZE` (stage 1).
   - Generate mipmap chain.
   - Encode to KTX2 + Basis UASTC for higher quality OR Basis ETC1S
     for smaller files. Decision: **ETC1S by default; UASTC when the
     scene optimizer detects normal/metallic/roughness maps**, which
     need higher precision. (For v1.1 we're baseColor only, so ETC1S.)
   - Emit `image/ktx2` MIME alongside a fallback `image/jpeg` at half
     resolution, so a browser without WebGPU `texture-compression-bc`
     can still render with degraded quality.
3. Update the Scene Package manifest schema:
   - `textures[*].mimeType = 'image/ktx2' | 'image/jpeg' | ...`
   - `textures[*].compressed = true | false`
   - Optional `textures[*].fallbackUri` for the JPEG fallback.

**Viewer side (webgpu-viewer):**

1. New texture loader path for `image/ktx2`:
   - Use `@khronosgroup/ktx-parse` to read the container.
   - Transcode to BC7 (desktop) / ASTC (mobile / Apple) using
     `basis_transcoder.js` (also WASM).
   - Upload via `GPUDevice.createTexture` with the matching
     `GPUTextureFormat` (`bc7-rgba-unorm`, `astc-4x4-unorm`).
2. Feature-detect transcoder support — if `device.features` doesn't
   advertise the target compressed format, fall back to the JPEG.
3. Update `texture-loader.ts` mime dispatch.

**Estimated effort:**
- Optimizer side: 3-5 days (encoder integration + warning surface).
- Viewer side: 2-3 days (transcoder integration + fallback).

## Stage 4 — Lazy texture loading

Once stage 3 is in, the next layer of streaming: don't load a texture
until at least one visible mesh references it. Hooks into M12 — when
a chunk becomes visible, its material's textures become high-priority.

## Fallback policy

KTX2 encode failure must not block conversion:

- Per-texture try/catch; on failure, emit the original texture and a
  Scene Package warning `texture.compress-failed` with the basename.
- Worker logs the underlying error (operator-readable).

Per-texture failures count: if more than `MAX_KTX2_FAILURES` (default
3) fail, abort the KTX2 step entirely and emit the originals. That way
a broken encoder install (e.g. WASM didn't load) doesn't produce a
half-compressed Scene Package.

## Open questions for stage 3

- **Sharp vs. basis_transcoder for resize:** sharp is fast but adds a
  worker dep; basis_transcoder is in scope already once we ship. Pick
  one, document.
- **Mipmap count:** `floor(log2(maxDim))` is correct; verify on real
  scenes that the smallest level isn't smaller than 4×4 (some GPUs
  dislike sub-4 sized levels).
- **Per-texture sRGB tag:** baseColor is sRGB, normal/metallic are
  linear. Stage 3 v1 is baseColor only so this is moot, but record
  the colour space on every texture so future material maps don't
  have to renegotiate.

## Sequencing

Ship in order: resize-only → KTX2 encode → KTX2 viewer load → lazy
loading. Each step is independently shippable and verifiable on the
large-scene ladder.
