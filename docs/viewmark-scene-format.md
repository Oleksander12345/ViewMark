# ViewMark Scene Package — v1

The on-disk format produced by `@viewmark/scene-optimizer` and consumed
by `@viewmark/webgpu-viewer`. Built as a successor to GLB for ViewMark's
specific workload (large static interior scenes, chunk-level streaming,
fast AABB queries). v1 is intentionally minimal — see
[`webgpu-renderer-roadmap.md`](webgpu-renderer-roadmap.md) for the v2+
path.

## Storage layout

```
<base>/
├── manifest.json
├── chunks/
│   ├── chunk_00000.bin
│   ├── chunk_00001.bin
│   └── …
└── textures/
    ├── tex_00000.png
    ├── tex_00001.jpg
    └── …
```

`<base>` is whatever storage prefix the worker picked. For the default
worker the path is:

```
projects/<projectId>/versions/<modelVersionId>/scene/
```

The public viewer fetches `manifest.json` first, then resolves every
`chunks/…` URI relative to it.

## Manifest shape

Validated with Zod (`SceneManifestSchema`). v1 highlights:

```ts
{
  version: 1,
  generator: '@viewmark/scene-optimizer@0.1.0',
  generatedAt: '2026-05-29T17:30:00.000Z',
  units: 'unknown',   // 'meters' | 'centimeters' | 'unknown'
  bounds: { min, max, center, size, diagonal },
  stats: {
    objectCount, meshCount, materialCount, textureCount,
    vertexCount, triangleCount
  },
  warnings: [{ code, message }],
  materials: [{
    id, name?, baseColorFactor?,
    baseColorTextureUri?,                       // basename only, e.g. "textures/tex_00000.png"
    baseColorTextureMimeType?,                  // 'image/png' | 'image/jpeg' | 'image/webp'
    baseColorTextureColorSpace?                 // 'srgb' (always for glTF base colour) | 'linear'
  }],
  chunks: [{ id, uri, bounds, vertexCount, triangleCount, materialId? }],
  objects: [{ id, name?, chunkId, meshName?, bounds, transform? }]
}
```

- **`bounds`** — scene-wide AABB. Used by the viewer to frame the camera.
- **`chunks[].bounds`** — per-chunk AABB. Used for chunk-level frustum
  culling without uploading the chunk to the GPU first.
- **`objects`** — designer-visible "things" (one per node-mesh pair).
  Each one points at a `chunkId`. Multiple objects can share a chunk in
  v2 (instancing); v1 always 1:1.
- **`materials`** — base-colour factor today, textures in v1.1.
- **`warnings`** — non-fatal optimizer findings (skipped animations,
  dropped textures, etc.). Surfaced on the dashboard.

## Binary chunk format v1

Each chunk lives in its own `.bin` file. Layout, little-endian, packed:

```
offset  size  field
------  ----  -----------------------------------------------------
0       8     magic    = "VMCHUNK1"
8       2     version  = 1 (uint16)
10      2     flags    (uint16, see below)
12      4     vertexCount (uint32)
16      4     indexCount  (uint32, 0 = non-indexed)
20      4     reserved (uint32, 0 for v1)
24      …     positions      = vertexCount × 12 bytes (3 × float32)
        …     normals (opt)  = vertexCount × 12 bytes (3 × float32)
        …     uvs (opt)      = vertexCount ×  8 bytes (2 × float32)
        …     indices (opt)  = indexCount  × 2 or 4 bytes
```

Flag bits:

- `0x01` — has normals
- `0x02` — has UVs
- `0x04` — indices are uint16 (otherwise uint32)

Encoder: `encodeChunk(input)` from `@viewmark/scene`.
Decoder: `decodeChunk(buffer)`. Decoder returns zero-copy typed-array
views over the original buffer when alignment allows; only misaligned
buffers (rare in fetch responses) trigger a copy.

## Supported features (v1)

- Static meshes via glTF primitives.
- `POSITION`, `NORMAL`, `TEXCOORD_0` vertex attributes.
- `Uint16` / `Uint32` indices.
- Node-graph world transforms — **baked** into chunk positions (the
  renderer can upload to a vertex buffer with an identity model matrix).
- `pbrMetallicRoughness.baseColorFactor`.
- **`pbrMetallicRoughness.baseColorTexture` (v1.1)** — image is
  extracted from the glTF buffer and written under
  `<base>/textures/<id>.<ext>`. The manifest carries a basename URI
  (relative to the manifest), the MIME type, and the colour-space hint
  (always `srgb` for base colour per the glTF spec). Supported MIME
  types: `image/png`, `image/jpeg`, `image/webp`.
- Multi-scene glTF files (every scene's root nodes are walked).

### Texture rendering contract

- The WebGPU viewer always binds a texture + sampler for every material;
  materials without a `baseColorTextureUri` get a 1×1 white dummy so the
  bind-group layout stays uniform across the scene.
- The shader multiplies the sampled texture by `baseColorFactor` so a
  manifest can carry a tint over a shared texture, and so a failed
  texture fetch falls back gracefully to factor-only rendering.
- Sampler defaults: `linear` mag/min, `linear` mipmap, `repeat` address
  modes (chosen to match the typical tiling material — wood, fabric,
  brick — produced by interior designers).
- sRGB decoding happens in the texture view (`rgba8unorm-srgb`) so the
  fragment shader sees linear values.

## Unsupported features (v1 — recorded as warnings)

| glTF feature | Status | Reason / future |
|---|---|---|
| Animations | dropped, warned | v1 viewer is static; v2 will add channels |
| Skinning | dropped, warned | v3 — needs skin matrices in the camera bind group |
| Morph targets | dropped, warned | v3 — same uniform-layout extension |
| Normal maps / metallic-roughness / emissive textures | ignored (no warning) | v1.2 — needs extra material uniform slots + bindings |
| KHR_materials_* extensions | ignored | v2 (clearcoat, transmission, sheen) |
| V-Ray / Corona / other DCC-specific extensions | ignored | will never round-trip; rely on the GLB exporter |
| Cameras inside glTF | ignored | viewer owns the camera |
| Lights | ignored | viewer has a hard-coded directional + ambient |

If a primitive has no `POSITION` accessor it's skipped with
`geometry.skipped` warning rather than crashing the whole optimization.

Texture-extraction failures emit a specific warning code without aborting
the build:

| Code | Cause |
|---|---|
| `texture.unsupported-mime` | Source `image/*` MIME isn't in the v1 set. v2 will add KTX2/Basis. |
| `texture.missing-image` | Texture object exists but the embedded image buffer is empty / missing. |
| `texture.extract-failed` | Anything else — typically a corrupt image buffer. |

Warnings carry the material name and the issue, never a filesystem path
or any field that the source GLB didn't already make designer-visible.

## Public URL resolution

The share-link service in `apps/api` reads `metadata.viewerAsset.manifestKey`,
asks the storage adapter for a public URL (signed for S3, raw for the
public dev MinIO bucket), and serves `{ type, version, manifestUrl }` in
the viewer payload.

The viewer fetches:

1. `manifestUrl` → manifest JSON
2. `new URL(chunk.uri, manifestUrl)` → chunk binary

Per-chunk signing is not needed for v1; the bucket policy already grants
read on the whole package prefix.

## Migration path from GLB

The processed `.glb` stays in storage as the fallback / debug artifact.
Replacing it would be premature: the optimizer is brand-new, the WebGPU
viewer is brand-new, and we want a working escape hatch behind
`?engine=babylon` for at least a few releases.

When confidence is high enough (M10+), the worker can stop uploading
the GLB and `apps/api/share-links.service` can drop the `modelUrl`
field from the viewer payload. Track that decision in
[`webgpu-renderer-roadmap.md`](webgpu-renderer-roadmap.md).

## Forward compatibility

`manifest.version` is the gate. v1 readers refuse to load a v2 manifest;
v2 readers will sniff `version` and dispatch. We will **not** in-place
bump v1 in production — every shape change is a major bump and the
worker stamps a fresh package alongside the old one until callers move.

## Tests

`packages/viewmark-scene/test/`:

- `chunk-codec.test.ts` — round trips for every attribute combination,
  magic + version header checks, alignment fallback.
- `manifest.test.ts` — Zod accept/reject, bounds math, union of disjoint
  boxes.

`packages/scene-optimizer/test/`:

- `optimize.test.ts` — in-memory glTF Document, optimizes through a real
  GLB buffer, manifest shape, warning surfacing.

`packages/webgpu-viewer/test/`:

- `math.test.ts` — projection, AABB ray cast, frustum cull, mat4 invert.
