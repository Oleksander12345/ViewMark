/**
 * Low-level **streaming** GLB reader: parse only the JSON chunk and read
 * individual accessor slices from the BIN chunk on demand via a file handle —
 * so the heavy geometry never has to live in RAM all at once. Used by the
 * streaming collector (`optimize-streaming.ts`). The buffered path keeps using
 * gltf-transform's full-Document `NodeIO`.
 *
 * Scope: only the geometry the optimizer actually consumes — float32 VEC3
 * POSITION, scalar indices (u8/u16/u32), float32 VEC2 TEXCOORD_0, from the
 * single GLB-embedded buffer, non-interleaved, non-sparse, uncompressed.
 * `isStreamablePrimitive` rejects anything else so the caller can fall back to
 * the buffered path (correctness over coverage).
 */
import type { FileHandle } from 'node:fs/promises';

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

const COMPONENT = { I8: 5120, U8: 5121, I16: 5122, U16: 5123, U32: 5125, F32: 5126 } as const;
const COMPONENT_BYTES: Record<number, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};

export type GltfJson = any;

export type GlbView = {
  json: GltfJson;
  /** Absolute byte offset of the BIN chunk's data within the file. */
  binOffset: number;
  binLength: number;
};

/** Parse the GLB header + JSON chunk only; record where the BIN chunk starts. */
export async function openGlb(fd: FileHandle): Promise<GlbView> {
  const header = Buffer.alloc(12);
  await fd.read(header, 0, 12, 0);
  if (header.readUInt32LE(0) !== GLB_MAGIC) throw new Error('Not a GLB (bad magic).');

  // Chunk 0 — JSON.
  const c0 = Buffer.alloc(8);
  await fd.read(c0, 0, 8, 12);
  const jsonLen = c0.readUInt32LE(0);
  if (c0.readUInt32LE(4) !== CHUNK_JSON) throw new Error('GLB chunk 0 is not JSON.');
  const jsonBuf = Buffer.alloc(jsonLen);
  await fd.read(jsonBuf, 0, jsonLen, 20);
  const json = JSON.parse(jsonBuf.toString('utf8')) as GltfJson;

  // Chunk 1 — BIN.
  const binHeaderPos = 20 + jsonLen;
  const c1 = Buffer.alloc(8);
  await fd.read(c1, 0, 8, binHeaderPos);
  const binLength = c1.readUInt32LE(0);
  if (c1.readUInt32LE(4) !== CHUNK_BIN) throw new Error('GLB chunk 1 is not BIN.');

  return { json, binOffset: binHeaderPos + 8, binLength };
}

function accessor(json: GltfJson, i: number): any {
  return json.accessors?.[i];
}
function bufferView(json: GltfJson, i: number): any {
  return json.bufferViews?.[i];
}

/**
 * Can the streaming reader handle this primitive's geometry directly from the
 * BIN, or must the caller fall back to the buffered (gltf-transform) path?
 * Conservative: any compression / sparse / interleave / external buffer / non-
 * float position → not streamable.
 */
export function isStreamablePrimitive(json: GltfJson, prim: any): boolean {
  if (prim?.extensions?.KHR_draco_mesh_compression) return false;
  const posIdx = prim?.attributes?.POSITION;
  if (posIdx == null) return true; // no POSITION → optimizer skips it anyway
  const pos = accessor(json, posIdx);
  if (!pos || pos.sparse) return false;
  if (pos.componentType !== COMPONENT.F32 || pos.type !== 'VEC3') return false;
  if (!isStreamableAccessor(json, posIdx)) return false;

  if (prim.indices != null) {
    const idx = accessor(json, prim.indices);
    if (!idx || idx.sparse || idx.type !== 'SCALAR') return false;
    const cb = COMPONENT_BYTES[idx.componentType];
    if (!cb) return false;
    if (!isStreamableAccessor(json, prim.indices)) return false;
  }
  return true;
}

/**
 * The accessor's bufferView must be uncompressed and GLB-embedded. Interleaved
 * buffers (a non-tight `byteStride`) are fine — the readers honour the stride.
 */
function isStreamableAccessor(json: GltfJson, accessorIdx: number): boolean {
  const acc = accessor(json, accessorIdx);
  if (acc?.bufferView == null) return false;
  const bv = bufferView(json, acc.bufferView);
  if (!bv) return false;
  if (bv.extensions?.EXT_meshopt_compression) return false;
  const buf = json.buffers?.[bv.buffer];
  if (!buf || buf.uri != null) return false; // external buffer → not GLB-embedded
  return true;
}

/** Absolute file byte range + element metadata for an accessor. */
function range(
  json: GltfJson,
  binOffset: number,
  accessorIdx: number,
): { start: number; count: number; componentType: number; type: string; byteStride: number } {
  const acc = accessor(json, accessorIdx);
  const bv = bufferView(json, acc.bufferView);
  const start = binOffset + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  return {
    start,
    count: acc.count,
    componentType: acc.componentType,
    type: acc.type,
    byteStride: bv.byteStride ?? 0,
  };
}

/**
 * Read a float32 VEC<n> accessor as a fresh Float32Array, honouring an
 * interleaved `byteStride` (e.g. POSITION packed with TEXCOORD_0 in one
 * bufferView — common in textured GLBs). We read the whole strided span once,
 * then pick each element out of it.
 */
async function readF32(
  fd: FileHandle,
  view: GlbView,
  accessorIdx: number,
  components: number,
): Promise<Float32Array> {
  const r = range(view.json, view.binOffset, accessorIdx);
  if (r.count === 0) return new Float32Array(0);
  const elemBytes = components * 4;
  const stride = r.byteStride > 0 ? r.byteStride : elemBytes;
  const spanLength = (r.count - 1) * stride + elemBytes;
  const buf = Buffer.allocUnsafe(spanLength);
  await fd.read(buf, 0, spanLength, r.start);
  const out = new Float32Array(r.count * components);
  for (let i = 0; i < r.count; i++) {
    const base = i * stride;
    for (let c = 0; c < components; c++) out[i * components + c] = buf.readFloatLE(base + c * 4);
  }
  return out;
}

export function positionCount(json: GltfJson, prim: any): number {
  const pos = accessor(json, prim.attributes.POSITION);
  return pos ? pos.count : 0;
}

/** Read a primitive's POSITION accessor (float32 VEC3) → flat xyz array. */
export async function readPositions(
  fd: FileHandle,
  view: GlbView,
  prim: any,
): Promise<Float32Array> {
  return readF32(fd, view, prim.attributes.POSITION, 3);
}

/** Read TEXCOORD_0 (float32 VEC2) if present & streamable, else null. */
export async function readUVs(
  fd: FileHandle,
  view: GlbView,
  prim: any,
): Promise<Float32Array | null> {
  const uvIdx = prim.attributes?.TEXCOORD_0;
  if (uvIdx == null) return null;
  const acc = accessor(view.json, uvIdx);
  if (!acc || acc.componentType !== COMPONENT.F32 || acc.type !== 'VEC2' || acc.sparse) return null;
  if (!isStreamableAccessor(view.json, uvIdx)) return null;
  return readF32(fd, view, uvIdx, 2);
}

/**
 * Read a primitive's indices as uint32 (normalising u8/u16/u32). Non-indexed
 * primitives get a trivial 0..n-1 list, matching the buffered merge path.
 */
export async function readIndices(
  fd: FileHandle,
  view: GlbView,
  prim: any,
  vertexCount: number,
): Promise<Uint32Array> {
  if (prim.indices == null) {
    const out = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) out[i] = i;
    return out;
  }
  const r = range(view.json, view.binOffset, prim.indices);
  if (r.count === 0) return new Uint32Array(0);
  const cb = COMPONENT_BYTES[r.componentType]!;
  const stride = r.byteStride > 0 ? r.byteStride : cb;
  const spanLength = (r.count - 1) * stride + cb;
  const buf = Buffer.allocUnsafe(spanLength);
  await fd.read(buf, 0, spanLength, r.start);
  const out = new Uint32Array(r.count);
  if (r.componentType === COMPONENT.U32)
    for (let i = 0; i < r.count; i++) out[i] = buf.readUInt32LE(i * stride);
  else if (r.componentType === COMPONENT.U16)
    for (let i = 0; i < r.count; i++) out[i] = buf.readUInt16LE(i * stride);
  else for (let i = 0; i < r.count; i++) out[i] = buf.readUInt8(i * stride); // U8
  return out;
}

/** POSITION accessor's local min/max (glTF requires them) or null. */
export function positionMinMax(json: GltfJson, prim: any): { min: number[]; max: number[] } | null {
  const pos = accessor(json, prim.attributes.POSITION);
  if (pos?.min && pos?.max && pos.min.length === 3 && pos.max.length === 3) {
    return { min: pos.min, max: pos.max };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Node world matrices (column-major, glTF convention)
// ---------------------------------------------------------------------------

type Mat4 = number[];

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function fromTRS(t?: number[], r?: number[], s?: number[]): Mat4 {
  const tt = t ?? [0, 0, 0];
  const rr = r ?? [0, 0, 0, 1];
  const ss = s ?? [1, 1, 1];
  const tx = tt[0]!,
    ty = tt[1]!,
    tz = tt[2]!;
  const x = rr[0]!,
    y = rr[1]!,
    z = rr[2]!,
    w = rr[3]!;
  const sx = ss[0]!,
    sy = ss[1]!,
    sz = ss[2]!;
  const x2 = x + x,
    y2 = y + y,
    z2 = z + z;
  const xx = x * x2,
    xy = x * y2,
    xz = x * z2;
  const yy = y * y2,
    yz = y * z2,
    zz = z * z2;
  const wx = w * x2,
    wy = w * y2,
    wz = w * z2;
  return [
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r]! * b[c * 4 + 0]! +
        a[1 * 4 + r]! * b[c * 4 + 1]! +
        a[2 * 4 + r]! * b[c * 4 + 2]! +
        a[3 * 4 + r]! * b[c * 4 + 3]!;
    }
  }
  return out;
}

function localMatrix(node: any): Mat4 {
  if (node.matrix && node.matrix.length === 16) return node.matrix as Mat4;
  return fromTRS(node.translation, node.rotation, node.scale);
}

export type MeshInstance = {
  meshIndex: number;
  worldMatrix: Mat4;
  nodeName?: string;
};

/**
 * Walk the default scene (or all scenes) and yield every mesh-bearing node with
 * its accumulated world matrix — mirrors gltf-transform's `node.getWorldMatrix`.
 */
export function listMeshInstances(json: GltfJson): MeshInstance[] {
  const out: MeshInstance[] = [];
  const sceneIdxs = json.scenes?.map((_: unknown, i: number) => i) ?? (json.nodes ? [0] : []);
  const visit = (nodeIdx: number, parent: Mat4): void => {
    const node = json.nodes?.[nodeIdx];
    if (!node) return;
    const world = multiply(parent, localMatrix(node));
    if (node.mesh != null) {
      out.push({ meshIndex: node.mesh, worldMatrix: world, nodeName: node.name });
    }
    for (const child of node.children ?? []) visit(child, world);
  };
  for (const si of sceneIdxs) {
    for (const root of json.scenes?.[si]?.nodes ?? []) visit(root, IDENTITY);
  }
  return out;
}
