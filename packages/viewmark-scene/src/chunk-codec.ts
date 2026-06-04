import {
  CHUNK_FLAGS,
  CHUNK_HEADER_BYTES,
  CHUNK_MAGIC,
  CHUNK_QUANT_EXT_BYTES,
  CHUNK_VERSION,
  type DecodedChunk,
  type EncodeChunkInput,
} from './types';

/**
 * Encode a single geometry chunk into the v1 binary layout.
 *
 * Layout is documented in `types.ts`. We deliberately do not interleave
 * vertex attributes — separate arrays match WebGPU's vertex buffer model
 * one-to-one and make worker-thread parsing trivial.
 */
export function encodeChunk(input: EncodeChunkInput): Uint8Array {
  const vertexCount = input.positions.length / 3;
  if (!Number.isInteger(vertexCount)) {
    throw new Error(`positions length ${input.positions.length} is not a multiple of 3`);
  }

  const hasNormals = !!input.normals && input.normals.length > 0;
  if (hasNormals && input.normals!.length !== vertexCount * 3) {
    throw new Error(
      `normals length ${input.normals!.length} does not match positions length ${input.positions.length}`,
    );
  }

  const hasUvs = !!input.uvs && input.uvs.length > 0;
  if (hasUvs && input.uvs!.length !== vertexCount * 2) {
    throw new Error(
      `uvs length ${input.uvs!.length} does not match vertexCount * 2 (${vertexCount * 2})`,
    );
  }

  const indices = input.indices ?? null;
  const indexCount = indices?.length ?? 0;
  const use16 = indices instanceof Uint16Array;

  // ── Instancing ───────────────────────────────────────────────────────────
  const instances = input.instances && input.instances.length > 0 ? input.instances : null;
  if (instances && instances.length % 16 !== 0) {
    throw new Error(
      `instances length ${instances.length} is not a multiple of 16 (column-major 4×4 per instance)`,
    );
  }
  const instanceCount = instances ? instances.length / 16 : 0;

  // ── LOD index buffers ──────────────────────────────────────────────────
  const lodIndices = input.lodIndices && input.lodIndices.length > 0 ? input.lodIndices : null;
  if (lodIndices) {
    if (!indices) throw new Error('lodIndices require base indices (LOD0)');
    for (const lvl of lodIndices) {
      if (lvl instanceof Uint16Array !== use16) {
        throw new Error('every LOD index buffer must match the base index element width');
      }
    }
  }

  // ── Position quantisation ────────────────────────────────────────────────
  const quantize = input.quantize === true;
  let quantOrigin: Float32Array | null = null;
  let quantScale: Float32Array | null = null;
  let quantPositions: Int16Array | null = null;
  if (quantize) {
    [quantOrigin, quantScale, quantPositions] = quantizePositions(input.positions, vertexCount);
  }

  let flags = 0;
  if (hasNormals)       flags |= CHUNK_FLAGS.HAS_NORMALS;
  if (hasUvs)           flags |= CHUNK_FLAGS.HAS_UVS;
  if (use16)            flags |= CHUNK_FLAGS.INDICES_16;
  if (quantize)         flags |= CHUNK_FLAGS.POSITIONS_QUANTIZED;
  if (instances)        flags |= CHUNK_FLAGS.INSTANCED;
  if (lodIndices)       flags |= CHUNK_FLAGS.HAS_LODS;

  const headerBytes = quantize
    ? CHUNK_HEADER_BYTES + CHUNK_QUANT_EXT_BYTES
    : CHUNK_HEADER_BYTES;

  const posBytes = quantize ? vertexCount * 6 : input.positions.byteLength;
  let body = posBytes;
  if (hasNormals) body += input.normals!.byteLength;
  if (hasUvs)     body += input.uvs!.byteLength;
  if (indexCount > 0) body += use16 ? indexCount * 2 : indexCount * 4;
  // Instance block: 4-byte count + instanceCount × 16 float32 matrices.
  if (instances) body += 4 + instanceCount * 16 * 4;
  // LOD block: 4-byte level count + per level (4-byte count + index bytes).
  if (lodIndices) {
    body += 4;
    for (const lvl of lodIndices) body += 4 + lvl.byteLength;
  }

  const out  = new Uint8Array(headerBytes + body);
  const view = new DataView(out.buffer);

  // magic "VMCHUNK1"
  for (let i = 0; i < CHUNK_MAGIC.length; i++) {
    out[i] = CHUNK_MAGIC.charCodeAt(i);
  }
  view.setUint16(8,  CHUNK_VERSION, true);
  view.setUint16(10, flags,         true);
  view.setUint32(12, vertexCount,   true);
  view.setUint32(16, indexCount,    true);
  view.setUint32(20, 0,             true); // reserved

  // Quantisation extension (bytes 24–47)
  if (quantize) {
    for (let a = 0; a < 3; a++) {
      view.setFloat32(24 + a * 4, quantOrigin![a]!, true);
      view.setFloat32(36 + a * 4, quantScale![a]!,  true);
    }
  }

  let cursor = headerBytes;
  if (quantize) {
    out.set(new Uint8Array(quantPositions!.buffer, quantPositions!.byteOffset, quantPositions!.byteLength), cursor);
    cursor += quantPositions!.byteLength;
  } else {
    out.set(new Uint8Array(input.positions.buffer, input.positions.byteOffset, input.positions.byteLength), cursor);
    cursor += input.positions.byteLength;
  }

  if (hasNormals) {
    out.set(
      new Uint8Array(input.normals!.buffer, input.normals!.byteOffset, input.normals!.byteLength),
      cursor,
    );
    cursor += input.normals!.byteLength;
  }
  if (hasUvs) {
    out.set(new Uint8Array(input.uvs!.buffer, input.uvs!.byteOffset, input.uvs!.byteLength), cursor);
    cursor += input.uvs!.byteLength;
  }
  if (indexCount > 0) {
    const idx = indices!;
    out.set(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength), cursor);
    cursor += idx.byteLength;
  }

  // Instance block trails the body: count (u32) + count × 16 float32 matrices.
  if (instances) {
    view.setUint32(cursor, instanceCount, true);
    cursor += 4;
    out.set(new Uint8Array(instances.buffer, instances.byteOffset, instances.byteLength), cursor);
    cursor += instances.byteLength;
  }

  // LOD block trails the instance block: level count, then per level a u32
  // index count followed by the index bytes (packed tight; the decoder's
  // typed-array readers copy on misalignment).
  if (lodIndices) {
    view.setUint32(cursor, lodIndices.length, true);
    cursor += 4;
    for (const lvl of lodIndices) {
      view.setUint32(cursor, lvl.length, true);
      cursor += 4;
      out.set(new Uint8Array(lvl.buffer, lvl.byteOffset, lvl.byteLength), cursor);
      cursor += lvl.byteLength;
    }
  }

  return out;
}

/**
 * Decode a v1 chunk. Returned typed arrays are zero-copy views over the
 * input buffer when alignment allows; we copy only when the source is
 * misaligned for the target element size (rare, but legal in HTTP
 * responses).
 */
export function decodeChunk(buffer: ArrayBuffer | Uint8Array): DecodedChunk {
  const u8 =
    buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer);

  if (u8.byteLength < CHUNK_HEADER_BYTES) {
    throw new Error(`Chunk too small (${u8.byteLength} bytes) — missing header`);
  }

  const magic = String.fromCharCode(...u8.subarray(0, 8));
  if (magic !== CHUNK_MAGIC) {
    throw new Error(`Bad magic "${magic}", expected "${CHUNK_MAGIC}"`);
  }

  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const version = view.getUint16(8, true);
  if (version !== CHUNK_VERSION) {
    throw new Error(`Unsupported chunk version ${version}`);
  }
  const flags = view.getUint16(10, true);
  const vertexCount = view.getUint32(12, true);
  const indexCount = view.getUint32(16, true);

  const hasNormals  = (flags & CHUNK_FLAGS.HAS_NORMALS)         !== 0;
  const hasUvs      = (flags & CHUNK_FLAGS.HAS_UVS)             !== 0;
  const use16       = (flags & CHUNK_FLAGS.INDICES_16)           !== 0;
  const isQuantized = (flags & CHUNK_FLAGS.POSITIONS_QUANTIZED)  !== 0;
  const isInstanced = (flags & CHUNK_FLAGS.INSTANCED)           !== 0;
  const hasLods     = (flags & CHUNK_FLAGS.HAS_LODS)            !== 0;

  // Read quantisation extension if present.
  let quantOrigin: Float32Array | null = null;
  let quantScale:  Float32Array | null = null;
  const headerBytes = isQuantized ? CHUNK_HEADER_BYTES + CHUNK_QUANT_EXT_BYTES : CHUNK_HEADER_BYTES;
  if (isQuantized) {
    quantOrigin = new Float32Array([
      view.getFloat32(24, true),
      view.getFloat32(28, true),
      view.getFloat32(32, true),
    ]);
    quantScale = new Float32Array([
      view.getFloat32(36, true),
      view.getFloat32(40, true),
      view.getFloat32(44, true),
    ]);
  }

  let cursor = headerBytes;

  // Positions — dequantise on CPU so all callers receive Float32.
  let positions: Float32Array;
  if (isQuantized) {
    const raw = readInt16(u8, cursor, vertexCount * 3);
    cursor += vertexCount * 6;
    positions = dequantizePositions(raw, quantOrigin!, quantScale!, vertexCount);
  } else {
    positions = readFloat32(u8, cursor, vertexCount * 3);
    cursor += vertexCount * 12;
  }

  let normals: Float32Array | null = null;
  if (hasNormals) {
    normals = readFloat32(u8, cursor, vertexCount * 3);
    cursor += vertexCount * 12;
  }

  let uvs: Float32Array | null = null;
  if (hasUvs) {
    uvs = readFloat32(u8, cursor, vertexCount * 2);
    cursor += vertexCount * 8;
  }

  let indices: Uint16Array | Uint32Array | null = null;
  if (indexCount > 0) {
    if (use16) {
      indices = readUint16(u8, cursor, indexCount);
      cursor += indexCount * 2;
    } else {
      indices = readUint32(u8, cursor, indexCount);
      cursor += indexCount * 4;
    }
  }

  let instances: Float32Array | null = null;
  let instanceCount = 0;
  if (isInstanced) {
    instanceCount = view.getUint32(cursor, true);
    cursor += 4;
    instances = readFloat32(u8, cursor, instanceCount * 16);
    cursor += instanceCount * 16 * 4;
  }

  const lodIndices: Array<Uint16Array | Uint32Array> = [];
  if (hasLods) {
    const levels = view.getUint32(cursor, true);
    cursor += 4;
    for (let l = 0; l < levels; l++) {
      const count = view.getUint32(cursor, true);
      cursor += 4;
      if (use16) {
        lodIndices.push(readUint16(u8, cursor, count));
        cursor += count * 2;
      } else {
        lodIndices.push(readUint32(u8, cursor, count));
        cursor += count * 4;
      }
    }
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    vertexCount,
    indexCount,
    instances,
    instanceCount,
    lodIndices,
  };
}

// ---------------------------------------------------------------------------
// Quantisation helpers
// ---------------------------------------------------------------------------

/**
 * Map Float32 positions → Int16 using per-axis symmetric snorm mapping:
 *   q = clamp(round((x - centre) / halfRange * 32767), -32767, 32767)
 *   x = q / 32767 * halfRange + centre
 *
 * Returns [quantOrigin, quantScale, int16Data].
 * `quantOrigin[a]` = per-axis centre; `quantScale[a]` = halfRange / 32767.
 */
function quantizePositions(
  positions: Float32Array,
  vertexCount: number,
): [Float32Array, Float32Array, Int16Array] {
  const origin = new Float32Array(3);
  const scale  = new Float32Array(3);

  // Per-axis min/max.
  const mn = new Float32Array([Infinity, Infinity, Infinity]);
  const mx = new Float32Array([-Infinity, -Infinity, -Infinity]);
  for (let i = 0; i < vertexCount; i++) {
    for (let a = 0; a < 3; a++) {
      const v = positions[i * 3 + a]!;
      if (v < mn[a]!) mn[a] = v;
      if (v > mx[a]!) mx[a] = v;
    }
  }

  for (let a = 0; a < 3; a++) {
    const center    = (mn[a]! + mx[a]!) * 0.5;
    const halfRange = (mx[a]! - mn[a]!) * 0.5;
    origin[a] = center;
    // Avoid div-by-zero for degenerate (flat) axis.
    scale[a]  = halfRange > 0 ? halfRange / 32767 : 1;
  }

  const out = new Int16Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    for (let a = 0; a < 3; a++) {
      // scale[a] = halfRange / 32767, so 1/scale[a] = 32767/halfRange.
      const inv = scale[a]! > 0 ? 1 / scale[a]! : 0;
      const q = Math.round((positions[i * 3 + a]! - origin[a]!) * inv);
      out[i * 3 + a] = Math.max(-32767, Math.min(32767, q));
    }
  }
  return [origin, scale, out];
}

/** Reconstruct Float32 positions from Int16 + per-axis origin/scale. */
function dequantizePositions(
  raw: Int16Array,
  origin: Float32Array,
  scale: Float32Array,
  vertexCount: number,
): Float32Array {
  const out = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    for (let a = 0; a < 3; a++) {
      out[i * 3 + a] = raw[i * 3 + a]! * scale[a]! + origin[a]!;
    }
  }
  return out;
}

function readFloat32(u8: Uint8Array, byteOffset: number, count: number): Float32Array {
  const absOffset = u8.byteOffset + byteOffset;
  if (absOffset % 4 === 0) {
    return new Float32Array(u8.buffer, absOffset, count);
  }
  // Misaligned — copy.
  const copy = new Uint8Array(count * 4);
  copy.set(u8.subarray(byteOffset, byteOffset + count * 4));
  return new Float32Array(copy.buffer);
}

function readUint16(u8: Uint8Array, byteOffset: number, count: number): Uint16Array {
  const absOffset = u8.byteOffset + byteOffset;
  if (absOffset % 2 === 0) {
    return new Uint16Array(u8.buffer, absOffset, count);
  }
  const copy = new Uint8Array(count * 2);
  copy.set(u8.subarray(byteOffset, byteOffset + count * 2));
  return new Uint16Array(copy.buffer);
}

function readUint32(u8: Uint8Array, byteOffset: number, count: number): Uint32Array {
  const absOffset = u8.byteOffset + byteOffset;
  if (absOffset % 4 === 0) {
    return new Uint32Array(u8.buffer, absOffset, count);
  }
  const copy = new Uint8Array(count * 4);
  copy.set(u8.subarray(byteOffset, byteOffset + count * 4));
  return new Uint32Array(copy.buffer);
}

function readInt16(u8: Uint8Array, byteOffset: number, count: number): Int16Array {
  const absOffset = u8.byteOffset + byteOffset;
  if (absOffset % 2 === 0) {
    return new Int16Array(u8.buffer, absOffset, count);
  }
  const copy = new Uint8Array(count * 2);
  copy.set(u8.subarray(byteOffset, byteOffset + count * 2));
  return new Int16Array(copy.buffer);
}
