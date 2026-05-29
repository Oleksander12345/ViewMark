import {
  CHUNK_FLAGS,
  CHUNK_HEADER_BYTES,
  CHUNK_MAGIC,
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

  let flags = 0;
  if (hasNormals) flags |= CHUNK_FLAGS.HAS_NORMALS;
  if (hasUvs) flags |= CHUNK_FLAGS.HAS_UVS;
  if (use16) flags |= CHUNK_FLAGS.INDICES_16;

  let body = 0;
  body += input.positions.byteLength;
  if (hasNormals) body += input.normals!.byteLength;
  if (hasUvs) body += input.uvs!.byteLength;
  if (indexCount > 0) body += use16 ? indexCount * 2 : indexCount * 4;

  const out = new Uint8Array(CHUNK_HEADER_BYTES + body);
  const view = new DataView(out.buffer);

  // magic "VMCHUNK1"
  for (let i = 0; i < CHUNK_MAGIC.length; i++) {
    out[i] = CHUNK_MAGIC.charCodeAt(i);
  }
  view.setUint16(8, CHUNK_VERSION, true);
  view.setUint16(10, flags, true);
  view.setUint32(12, vertexCount, true);
  view.setUint32(16, indexCount, true);
  view.setUint32(20, 0, true); // reserved

  let cursor = CHUNK_HEADER_BYTES;
  out.set(new Uint8Array(input.positions.buffer, input.positions.byteOffset, input.positions.byteLength), cursor);
  cursor += input.positions.byteLength;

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

  const hasNormals = (flags & CHUNK_FLAGS.HAS_NORMALS) !== 0;
  const hasUvs = (flags & CHUNK_FLAGS.HAS_UVS) !== 0;
  const use16 = (flags & CHUNK_FLAGS.INDICES_16) !== 0;

  let cursor = CHUNK_HEADER_BYTES;
  const positions = readFloat32(u8, cursor, vertexCount * 3);
  cursor += vertexCount * 12;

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
    } else {
      indices = readUint32(u8, cursor, indexCount);
    }
  }

  return { positions, normals, uvs, indices, vertexCount, indexCount };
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
