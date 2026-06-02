/**
 * Encode / decode the `objects.bin` sidecar.
 *
 * ## Why binary?
 * `objects.json` for a 300 MB scene weighs 5.17 MB and costs ~80 ms of
 * JSON.parse + Zod validation — all off the first-frame path, but still
 * noticeable for picking responsiveness. The binary table is ~1.3 MB
 * (−75%) and decodes in ≈2 ms with no schema validation needed.
 *
 * ## Layout
 *
 * ### Header (16 bytes)
 * | offset | size | field            |
 * |--------|------|-----------------|
 * | 0      | 4    | magic "VMOB"    |
 * | 4      | 2    | version = 1     |
 * | 6      | 2    | reserved (0)    |
 * | 8      | 4    | objectCount     |
 * | 12     | 4    | stringTableSize |
 *
 * ### Fixed records (objectCount × 76 bytes)
 * Each record is 76 bytes:
 *   - 4 string refs × 6 bytes each = 24 bytes
 *     ref = { offset: u32, len: u16 } into the string table
 *     order: id, name, chunkId, meshName
 *   - bounds = 13 × float32 = 52 bytes
 *     order: min.x min.y min.z max.x max.y max.z
 *            center.x center.y center.z size.x size.y size.z diagonal
 *
 * ### String table (stringTableSize bytes)
 * Concatenated UTF-8 strings. No separators; addressed entirely by the
 * per-record offset+len pairs. Empty string → len = 0 (offset irrelevant).
 */

import {
  OBJECTS_BIN_HEADER_BYTES,
  OBJECTS_BIN_MAGIC,
  OBJECTS_BIN_RECORD_BYTES,
  OBJECTS_BIN_VERSION,
  type SceneObject,
  type SceneObjectsTable,
} from './types';

const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

function encode(s: string): Uint8Array {
  if (encoder) return encoder.encode(s);
  // Node.js fallback.
  return Buffer.from(s, 'utf8') as unknown as Uint8Array;
}
function decode(buf: Uint8Array, offset: number, len: number): string {
  if (len === 0) return '';
  const slice = buf.subarray(offset, offset + len);
  if (decoder) return decoder.decode(slice);
  return Buffer.from(slice).toString('utf8');
}

// ---------------------------------------------------------------------------
// Encode
// ---------------------------------------------------------------------------

export function encodeObjectsTable(objects: SceneObjectsTable): Uint8Array {
  const te = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const encodeStr = (s: string) => (te ? te.encode(s) : (Buffer.from(s, 'utf8') as unknown as Uint8Array));

  // 1. Build string table and per-object refs in one pass.
  type Ref = { offset: number; len: number };
  const strTable: number[] = []; // accumulated bytes
  const refs: { id: Ref; name: Ref; chunkId: Ref; meshName: Ref }[] = [];

  for (const obj of objects) {
    const addStr = (s: string | undefined | null): Ref => {
      if (!s) return { offset: 0, len: 0 };
      const bytes = encodeStr(s);
      const offset = strTable.length;
      for (let i = 0; i < bytes.length; i++) strTable.push(bytes[i]!);
      return { offset, len: bytes.length };
    };
    refs.push({
      id:       addStr(obj.id),
      name:     addStr(obj.name),
      chunkId:  addStr(obj.chunkId),
      meshName: addStr(obj.meshName),
    });
  }

  const strBuf = new Uint8Array(strTable);
  const objectCount = objects.length;

  // 2. Allocate output buffer.
  const totalBytes =
    OBJECTS_BIN_HEADER_BYTES +
    objectCount * OBJECTS_BIN_RECORD_BYTES +
    strBuf.byteLength;
  const out  = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  // 3. Header.
  for (let i = 0; i < OBJECTS_BIN_MAGIC.length; i++) out[i] = OBJECTS_BIN_MAGIC.charCodeAt(i);
  view.setUint16(4,  OBJECTS_BIN_VERSION, true);
  view.setUint16(6,  0,                   true); // reserved
  view.setUint32(8,  objectCount,          true);
  view.setUint32(12, strBuf.byteLength,    true);

  // 4. Records.
  let recBase = OBJECTS_BIN_HEADER_BYTES;
  for (let i = 0; i < objectCount; i++) {
    const r   = refs[i]!;
    const obj = objects[i]!;
    let p = recBase;

    // String refs (id, name, chunkId, meshName).
    for (const ref of [r.id, r.name, r.chunkId, r.meshName] as Ref[]) {
      view.setUint32(p,     ref.offset, true);
      view.setUint16(p + 4, ref.len,    true);
      p += 6;
    }

    // Bounds (13 × float32).
    const b = obj.bounds;
    const floats = [
      b.min.x, b.min.y, b.min.z,
      b.max.x, b.max.y, b.max.z,
      b.center.x, b.center.y, b.center.z,
      b.size.x,   b.size.y,   b.size.z,
      b.diagonal,
    ];
    for (const f of floats) { view.setFloat32(p, f, true); p += 4; }

    recBase += OBJECTS_BIN_RECORD_BYTES;
  }

  // 5. String table.
  out.set(strBuf, OBJECTS_BIN_HEADER_BYTES + objectCount * OBJECTS_BIN_RECORD_BYTES);

  return out;
}

// ---------------------------------------------------------------------------
// Decode
// ---------------------------------------------------------------------------

export function decodeObjectsTable(buf: ArrayBuffer | Uint8Array): SceneObjectsTable {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < OBJECTS_BIN_HEADER_BYTES) {
    throw new Error(`objects.bin too small (${u8.byteLength} bytes) — header missing`);
  }

  const magic = String.fromCharCode(u8[0]!, u8[1]!, u8[2]!, u8[3]!);
  if (magic !== OBJECTS_BIN_MAGIC) {
    throw new Error(`objects.bin bad magic "${magic}", expected "${OBJECTS_BIN_MAGIC}"`);
  }

  const view       = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const version    = view.getUint16(4, true);
  if (version !== OBJECTS_BIN_VERSION) {
    throw new Error(`objects.bin unsupported version ${version}`);
  }
  const objectCount     = view.getUint32(8,  true);
  const stringTableSize = view.getUint32(12, true);

  const strTableStart = OBJECTS_BIN_HEADER_BYTES + objectCount * OBJECTS_BIN_RECORD_BYTES;
  const strTable      = u8.subarray(strTableStart, strTableStart + stringTableSize);

  const objects: SceneObject[] = [];
  let recBase = OBJECTS_BIN_HEADER_BYTES;

  for (let i = 0; i < objectCount; i++) {
    let p = recBase;

    // Read 4 string refs.
    const readRef = (): { offset: number; len: number } => {
      const offset = view.getUint32(p, true);
      const len    = view.getUint16(p + 4, true);
      p += 6;
      return { offset, len };
    };
    const idRef       = readRef();
    const nameRef     = readRef();
    const chunkIdRef  = readRef();
    const meshNameRef = readRef();

    // Bounds (13 × float32).
    const minX      = view.getFloat32(p,      true);
    const minY      = view.getFloat32(p +  4, true);
    const minZ      = view.getFloat32(p +  8, true);
    const maxX      = view.getFloat32(p + 12, true);
    const maxY      = view.getFloat32(p + 16, true);
    const maxZ      = view.getFloat32(p + 20, true);
    const cX        = view.getFloat32(p + 24, true);
    const cY        = view.getFloat32(p + 28, true);
    const cZ        = view.getFloat32(p + 32, true);
    const sX        = view.getFloat32(p + 36, true);
    const sY        = view.getFloat32(p + 40, true);
    const sZ        = view.getFloat32(p + 44, true);
    const diagonal  = view.getFloat32(p + 48, true);

    const id       = decode(strTable, idRef.offset,       idRef.len);
    const name     = nameRef.len     > 0 ? decode(strTable, nameRef.offset,     nameRef.len)     : undefined;
    const chunkId  = decode(strTable, chunkIdRef.offset,  chunkIdRef.len);
    const meshName = meshNameRef.len > 0 ? decode(strTable, meshNameRef.offset, meshNameRef.len) : undefined;

    objects.push({
      id,
      ...(name     ? { name }     : {}),
      chunkId,
      ...(meshName ? { meshName } : {}),
      bounds: {
        min:    { x: minX, y: minY, z: minZ },
        max:    { x: maxX, y: maxY, z: maxZ },
        center: { x: cX,   y: cY,   z: cZ   },
        size:   { x: sX,   y: sY,   z: sZ   },
        diagonal,
      },
    });

    recBase += OBJECTS_BIN_RECORD_BYTES;
  }

  return objects;
}
