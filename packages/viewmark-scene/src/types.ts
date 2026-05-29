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
  baseColorFactor: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .optional(),
  baseColorTextureUri: z.string().optional(),
  baseColorTextureMimeType: z
    .enum(['image/png', 'image/jpeg', 'image/webp'])
    .optional(),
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
  objects: z.array(SceneObjectSchema),
});
export type SceneManifest = z.infer<typeof SceneManifestSchema>;

// ---------------------------------------------------------------------------
// Binary chunk header (v1)
// ---------------------------------------------------------------------------
//
// Layout (little-endian, packed):
//
//   offset  size  field
//   ------  ----  -----------------------------------------------------
//   0       8     magic    = "VMCHUNK1"
//   8       2     version  = 1 (uint16)
//   10      2     flags    (uint16, see CHUNK_FLAGS)
//   12      4     vertexCount (uint32)
//   16      4     indexCount  (uint32) — 0 means non-indexed
//   20      4     reserved (uint32, 0 for v1)
//   24      ?     positions      = vertexCount * 12 bytes (3 × float32)
//           ?     normals (opt)  = vertexCount * 12 bytes (3 × float32)
//           ?     uvs (opt)      = vertexCount *  8 bytes (2 × float32)
//           ?     indices (opt)  = indexCount  * 2 or 4 bytes
//
// Flags:
//   bit 0 — has normals
//   bit 1 — has UVs
//   bit 2 — indices are uint16 (otherwise uint32)

export const CHUNK_MAGIC = 'VMCHUNK1' as const;
export const CHUNK_VERSION = 1 as const;
export const CHUNK_HEADER_BYTES = 24 as const;

export const CHUNK_FLAGS = {
  HAS_NORMALS: 1 << 0,
  HAS_UVS: 1 << 1,
  INDICES_16: 1 << 2,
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
};

export type EncodeChunkInput = {
  positions: Float32Array;
  normals?: Float32Array | null;
  uvs?: Float32Array | null;
  indices?: Uint16Array | Uint32Array | null;
};
