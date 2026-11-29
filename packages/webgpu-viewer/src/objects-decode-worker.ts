/**
 * Web Worker — decodes the objects sidecar (objects.bin or legacy objects.json)
 * off the main thread so the 37 ms binary decode doesn't block UI interactions
 * (particularly: picking becomes jank-free even on first activation).
 *
 * Message protocol (main → worker):
 *   { id: number; buffer: ArrayBuffer; isBinary: boolean }
 *   The `buffer` is transferred (zero-copy).
 *
 * Message protocol (worker → main):
 *   { id: number; objects: SceneObject[]; error?: string }
 *   On success `error` is absent; on failure `objects` is empty.
 */

// Import types only — the actual decode function is inlined below because
// bundlers may not resolve workspace imports inside worker files uniformly.
// The inline copy is kept deliberately small (<80 lines) and identical to
// the canonical implementation in packages/viewmark-scene/src/objects-codec.ts.

import type { SceneObject } from '@viewmark/scene';

const MAGIC = 'VMOB';
const VERSION = 1;
const HDR = 16;
const REC = 76;

function decodeBin(buf: ArrayBuffer): SceneObject[] {
  const u8 = new Uint8Array(buf);
  const view = new DataView(buf);

  const magic = String.fromCharCode(u8[0]!, u8[1]!, u8[2]!, u8[3]!);
  if (magic !== MAGIC) throw new Error(`Bad magic "${magic}"`);
  if (view.getUint16(4, true) !== VERSION) throw new Error('Unsupported version');

  const count = view.getUint32(8, true);
  const strSize = view.getUint32(12, true);
  const strStart = HDR + count * REC;
  const strBuf = u8.subarray(strStart, strStart + strSize);

  const td = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
  const decodeStr = (off: number, len: number): string => {
    if (len === 0) return '';
    const sl = strBuf.subarray(off, off + len);
    return td ? td.decode(sl) : String.fromCharCode(...sl);
  };

  const objects: SceneObject[] = [];
  let base = HDR;
  for (let i = 0; i < count; i++) {
    let p = base;
    const readRef = () => {
      const o = view.getUint32(p, true),
        l = view.getUint16(p + 4, true);
      p += 6;
      return { o, l };
    };
    const id = readRef(),
      nm = readRef(),
      cid = readRef(),
      mn = readRef();
    const minX = view.getFloat32(p, true),
      minY = view.getFloat32(p + 4, true),
      minZ = view.getFloat32(p + 8, true);
    const maxX = view.getFloat32(p + 12, true),
      maxY = view.getFloat32(p + 16, true),
      maxZ = view.getFloat32(p + 20, true);
    const cX = view.getFloat32(p + 24, true),
      cY = view.getFloat32(p + 28, true),
      cZ = view.getFloat32(p + 32, true);
    const sX = view.getFloat32(p + 36, true),
      sY = view.getFloat32(p + 40, true),
      sZ = view.getFloat32(p + 44, true);
    const diag = view.getFloat32(p + 48, true);

    const obj: SceneObject = {
      id: decodeStr(id.o, id.l),
      chunkId: decodeStr(cid.o, cid.l),
      bounds: {
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
        center: { x: cX, y: cY, z: cZ },
        size: { x: sX, y: sY, z: sZ },
        diagonal: diag,
      },
    };
    if (nm.l > 0) obj.name = decodeStr(nm.o, nm.l);
    if (mn.l > 0) obj.meshName = decodeStr(mn.o, mn.l);

    objects.push(obj);
    base += REC;
  }
  return objects;
}

self.onmessage = (e: MessageEvent<{ id: number; buffer: ArrayBuffer; isBinary: boolean }>) => {
  const { id, buffer, isBinary } = e.data;
  try {
    let objects: SceneObject[];
    if (isBinary) {
      objects = decodeBin(buffer);
    } else {
      // Legacy JSON path.
      const text = new TextDecoder().decode(buffer);
      objects = JSON.parse(text) as SceneObject[];
    }
    (self as unknown as Worker).postMessage({ id, objects });
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      objects: [],
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
