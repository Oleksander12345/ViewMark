import { z } from 'zod';

/**
 * ViewMark Scene Package — first version.
 *
 * Design intent: a small, browser-friendly successor to GLB that lets us
 * stream a scene chunk-by-chunk, do early frustum culling against chunk
 * bounds, and skip the per-Babylon-mesh JS overhead that currently
 * limits the viewer at ~5–10k meshes.
 *
 * v1 is intentionally minimal:
 *   - One JSON manifest at the root.
 *   - One binary file per chunk under `chunks/<chunkId>.bin`.
 *   - Optional baseColor textures (PNG/JPEG passthrough) under `textures/`.
 *
 * v2 will add: meshopt-compressed geometry, KTX2 textures, LODs,
 * spatial hash for streaming. The manifest is versioned (`version: 1`)
 * so future readers can refuse incompatible packages cleanly.
 */

export const SCENE_PACKAGE_VERSION = 1 as const;

/**
 * Filename of the objects sidecar (binary format), written next to
 * `manifest.json` and referenced by `SceneManifest.objectsUri`.
 * Phase 4 switched from `objects.json` (5.17 MB text) to `objects.bin`
 * (binary typed arrays, ~1.3 MB) — 75% smaller, no JSON.parse/Zod cost.
 *
 * Legacy packages with `objectsUri: 'objects.json'` are still supported:
 * the loader detects the extension and falls back to the JSON path.
 */
export const OBJECTS_SIDECAR_FILENAME = 'objects.bin' as const;

// ---------------------------------------------------------------------------
// Binary objects-table constants (objects.bin)
// ---------------------------------------------------------------------------

/**
 * Binary layout for `objects.bin` — see `objects-codec.ts` for full docs.
 *
 * Header (OBJECTS_BIN_HEADER_BYTES = 16 bytes):
 *   [0-3]   magic = "VMOB"
 *   [4-5]   version = 1 (uint16)
 *   [6-7]   reserved (uint16, 0)
 *   [8-11]  objectCount (uint32)
 *   [12-15] stringTableSize (uint32)
 *
 * Fixed records (OBJECTS_BIN_RECORD_BYTES = 76 bytes each):
 *   [+0..+23]  four string refs: {offset u32, len u16} × 4 (id, name, chunkId, meshName)
 *   [+24..+75] bounds: 13 × float32 (min·xyz max·xyz center·xyz size·xyz diagonal)
 *
 * String table: raw UTF-8 bytes, addressed by the offsets above.
 */
export const OBJECTS_BIN_MAGIC = 'VMOB' as const;
export const OBJECTS_BIN_VERSION = 1 as const;
export const OBJECTS_BIN_HEADER_BYTES = 16 as const;
export const OBJECTS_BIN_RECORD_BYTES = 76 as const; // 24 string-refs + 52 bounds

/** AABB stored on the manifest. Match the scene-analyzer bounds shape so
 * callers can compute either from the same primitives. */
export const Vec3Schema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
});
export type Vec3 = z.infer<typeof Vec3Schema>;

export const BoundsSchema = z.object({
  min: Vec3Schema,
  max: Vec3Schema,
  center: Vec3Schema,
  size: Vec3Schema,
  diagonal: z.number(),
});
export type Bounds = z.infer<typeof BoundsSchema>;

export const SceneStatsSchema = z.object({
  objectCount: z.number().int().nonnegative(),
  meshCount: z.number().int().nonnegative(),
  materialCount: z.number().int().nonnegative(),
  textureCount: z.number().int().nonnegative(),
  vertexCount: z.number().int().nonnegative(),
  triangleCount: z.number().int().nonnegative(),
});
export type SceneStats = z.infer<typeof SceneStatsSchema>;

/**
 * One material in the manifest. v1 supports:
 *   - a base colour factor (RGBA in 0–1) — always present as a fallback.
 *   - optionally a base-colour texture pointed at by `baseColorTextureUri`
 *     (relative to the manifest, e.g. `textures/abc.png`).
 *   - the texture's MIME type and intended colour space so the renderer
 *     can pick a sampler format and an sRGB texture view.
 *
 * PBR specifics (metal, roughness, normals) are deliberately deferred.
 *
 * Render contract: when both factor + texture are present, the shader
 * multiplies the sampled texture colour by `baseColorFactor`. This lets
 * the manifest carry a tint over a shared texture, and gives the viewer
 * a safe fallback if the texture URL fails to load — drop to factor only.
 */
export const MaterialSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  /** Absent or false preserves the default glTF back-face culling. */
  doubleSided: z.boolean().optional(),
  baseColorFactor: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  baseColorTextureUri: z.string().optional(),
  baseColorTextureMimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']).optional(),
  baseColorTextureColorSpace: z.enum(['srgb', 'linear']).optional(),
});
export type Material = z.infer<typeof MaterialSchema>;

/**
 * One geometry chunk. Today: one chunk = one mesh primitive with baked
 * world transform. Future versions may merge small primitives into one
 * chunk or split heavy ones; the renderer should treat chunks as
 * opaque payloads referenced by id.
 */
export const ChunkRefSchema = z.object({
  id: z.string().min(1),
  uri: z.string().min(1),
  bounds: BoundsSchema,
  vertexCount: z.number().int().nonnegative(),
  triangleCount: z.number().int().nonnegative(),
  materialId: z.string().optional(),
  /**
   * Present on instanced chunks: how many copies the chunk's single stored
   * geometry expands to (drawIndexed(indexCount, instanceCount)). `vertexCount`
   * / `triangleCount` describe the ONE stored copy; multiply by this for the
   * rendered totals. Absent/0 means an ordinary (non-instanced) chunk.
   */
  instanceCount: z.number().int().nonnegative().optional(),
});
export type ChunkRef = z.infer<typeof ChunkRefSchema>;

/**
 * One "object" in the scene as seen by a designer: an instance of a chunk
 * with an optional human name. v1 chunks already carry baked world
 * transforms, so `transform` is a 4x4 identity for almost all objects;
 * we keep the field so future instancing can reuse a chunk across
 * objects with different transforms.
 */
export const SceneObjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  chunkId: z.string().min(1),
  meshName: z.string().optional(),
  bounds: BoundsSchema,
  /**
   * Row-major 4x4. Omitted means identity. v1 conversion bakes node
   * transforms into the chunk's positions, so this is identity unless
   * a converter explicitly chose to instance.
   */
  transform: z.array(z.number()).length(16).optional(),
});
export type SceneObject = z.infer<typeof SceneObjectSchema>;

/**
 * The `objects` array, split out of the manifest into its own sidecar
 * (`objects.json`, pointed at by `SceneManifest.objectsUri`).
 *
 * Rationale (measured on the 300 MB stress scene): the `objects` array is
 * ~99.9% of the manifest payload (5.4 MB of 5.4 MB), and validating it costs
 * ~73 ms of Zod time that blocks chunk loading. Splitting it out lets the
 * viewer fetch + validate the render-critical manifest (a few KB) instantly,
 * start chunk loading, and pull `objects` in lazily (needed only for picking
 * and comment/issue anchoring, not the first frame).
 */
export const SceneObjectsTableSchema = z.array(SceneObjectSchema);
export type SceneObjectsTable = z.infer<typeof SceneObjectsTableSchema>;

export const SceneManifestSchema = z.object({
  version: z.literal(SCENE_PACKAGE_VERSION),
  generator: z.string().default('viewmark-scene-optimizer'),
  generatedAt: z.string(),
  units: z.enum(['meters', 'centimeters', 'unknown']),
  bounds: BoundsSchema,
  stats: SceneStatsSchema,
  /** Non-fatal warnings emitted by the optimizer (unsupported feature,
   * skipped primitive, missing texture). The dashboard surfaces these. */
  warnings: z.array(z.object({ code: z.string(), message: z.string() })).default([]),
  materials: z.array(MaterialSchema),
  chunks: z.array(ChunkRefSchema),
  /**
   * Relative URI of the objects sidecar (`objects.json`). When present, the
   * viewer loads the object table from there and `objects` below is empty.
   * Absent on legacy v1 packages, which still carry `objects` inline.
   */
  objectsUri: z.string().optional(),
  /**
   * Inline object table. Optional + defaults to `[]`: new packages move it to
   * the `objectsUri` sidecar (so this is empty and costs no validation time),
   * while legacy packages keep it inline. Readers must treat an empty array
   * plus a set `objectsUri` as "fetch the sidecar".
   */
  objects: z.array(SceneObjectSchema).optional().default([]),
});
export type SceneManifest = z.infer<typeof SceneManifestSchema>;

// ---------------------------------------------------------------------------
// Binary chunk header (v1)
// ---------------------------------------------------------------------------
//
// Layout (little-endian, packed):
//
//   Base header (24 bytes — always present):
//   offset  size  field
//   ------  ----  -----------------------------------------------------
//   0       8     magic    = "VMCHUNK1"
//   8       2     version  = 1 (uint16)
//   10      2     flags    (uint16, see CHUNK_FLAGS)
//   12      4     vertexCount (uint32)
//   16      4     indexCount  (uint32) — 0 means non-indexed
//   20      4     reserved (uint32, 0 for v1)
//
//   Quantisation extension (24 bytes — present when POSITIONS_QUANTIZED flag set):
//   24      12    quantOrigin: vec3<f32>  (per-axis chunk centre in world units)
//   36      12    quantScale:  vec3<f32>  (per-axis scale: halfRange / 32767)
//
//   Body (starts at 24 or 48 depending on flags):
//           ?     positions:
//                   unquantized → vertexCount * 12 bytes (3 × float32)
//                   quantized   → vertexCount *  6 bytes (3 × int16), precision ~0.003% of chunk size
//           ?     normals (opt)  = vertexCount * 12 bytes (3 × float32)
//           ?     uvs (opt)      = vertexCount *  8 bytes (2 × float32)
//           ?     indices (opt)  = indexCount  * 2 or 4 bytes
//
//   Instance block (opt — present when INSTANCED flag set; trails the body):
//           4     instanceCount (uint32)
//           ?     instanceCount × 16 × float32 — column-major 4×4 world
//                 matrices, one per instance (matches glTF getWorldMatrix).
//                 An instanced chunk stores its geometry ONCE in LOCAL space;
//                 the viewer expands it with drawIndexed(n, instanceCount).
//
//   LOD block (opt — present when HAS_LODS flag set; trails the instance block):
//           4     extraLevelCount (uint32) — number of coarser levels after LOD0
//           per level:
//             4   indexCount (uint32)
//             ?   index data — indexCount × (2 or 4) bytes, SAME width as the
//                 base (LOD0) indices. Each level indexes the same positions;
//                 the base indices are LOD0, these are progressively coarser.
//
// Flags:
//   bit 0 — has normals
//   bit 1 — has UVs
//   bit 2 — indices are uint16 (otherwise uint32)
//   bit 3 — positions are quantised int16 (dequant with quantOrigin/quantScale header)
//   bit 4 — chunk is instanced; positions are LOCAL, instance block trails the body
//   bit 5 — chunk carries extra LOD index buffers (LOD block trails the instance block)

export const CHUNK_MAGIC = 'VMCHUNK1' as const;
export const CHUNK_VERSION = 1 as const;
export const CHUNK_HEADER_BYTES = 24 as const;
/** Extra bytes appended to the base header when POSITIONS_QUANTIZED is set. */
export const CHUNK_QUANT_EXT_BYTES = 24 as const;

export const CHUNK_FLAGS = {
  HAS_NORMALS: 1 << 0,
  HAS_UVS: 1 << 1,
  INDICES_16: 1 << 2,
  /** Positions stored as 3 × int16 per vertex; dequant = q * scale + origin. */
  POSITIONS_QUANTIZED: 1 << 3,
  /**
   * Chunk is instanced: positions/indices describe ONE copy of the geometry
   * in LOCAL space, and an instance block (count + count×16 f32 matrices)
   * trails the body. Drawn as drawIndexed(indexCount, instanceCount).
   */
  INSTANCED: 1 << 4,
  /**
   * Chunk carries extra, coarser LOD index buffers after the base (LOD0)
   * indices. Each level indexes the same positions; the viewer picks one by
   * screen-space size. Block trails the instance block.
   */
  HAS_LODS: 1 << 5,
} as const;

/**
 * Decoded view of a binary chunk. Fields are zero-copy `Float32Array` /
 * `Uint16Array` / `Uint32Array` views over the original ArrayBuffer when
 * possible, so the GPU upload path doesn't double the memory budget.
 */
export type DecodedChunk = {
  positions: Float32Array;
  normals: Float32Array | null;
  uvs: Float32Array | null;
  indices: Uint16Array | Uint32Array | null;
  vertexCount: number;
  indexCount: number;
  /**
   * Instance world matrices (column-major 4×4, length instanceCount × 16) when
   * the chunk is instanced; `null` for ordinary chunks. When present, the
   * chunk's positions are LOCAL and must be expanded per instance.
   */
  instances: Float32Array | null;
  instanceCount: number;
  /**
   * Extra coarser LOD index buffers (LOD1, LOD2, …) over the same positions;
   * empty when the chunk carries no LODs. `indices` above is LOD0 (finest).
   */
  lodIndices: Array<Uint16Array | Uint32Array>;
};

export type EncodeChunkInput = {
  positions: Float32Array;
  normals?: Float32Array | null;
  uvs?: Float32Array | null;
  indices?: Uint16Array | Uint32Array | null;
  /**
   * Quantise positions to int16 before writing. When true, the codec computes
   * per-axis centre + scale from the input positions and writes the 24-byte
   * quantisation extension to the header. Reduces position data by 50%
   * (6 bytes/vertex instead of 12) with precision ~0.003% of chunk size.
   *
   * The decoder always returns Float32; callers don't need to know the
   * on-disk representation.
   */
  quantize?: boolean;
  /**
   * Per-instance world matrices (column-major 4×4, length = instanceCount × 16).
   * When set + non-empty, the chunk is written with the INSTANCED flag and the
   * instance block trails the body; `positions` are expected to be the LOCAL
   * geometry of a single instance. Omit/empty for ordinary chunks.
   */
  instances?: Float32Array | null;
  /**
   * Extra coarser LOD index buffers (LOD1, LOD2, …), each indexing the same
   * positions as the base `indices` (LOD0) and the SAME element width. When
   * present + non-empty the chunk is written with the HAS_LODS flag.
   */
  lodIndices?: Array<Uint16Array | Uint32Array> | null;
};
