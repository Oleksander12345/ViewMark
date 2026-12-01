/**
 * Minimal ZIP central-directory reader for upload classification.
 *
 * `.zip` is ambiguous at upload time: a MAX archive (scene.max + textures)
 * and a multi-file glTF (scene.gltf + .bin + textures) share the extension.
 * Instead of downloading a multi-GB archive to find out, the API reads just
 * the central directory via ranged reads (a few KB–MB from the object's
 * tail) and lists entry names.
 *
 * Pure: all I/O happens through the injected `readRange`, so the parser is
 * storage-agnostic and unit-testable against in-memory buffers. Supports
 * classic ZIP and ZIP64 (archives over 4 GB use 0xFFFFFFFF sentinels and a
 * ZIP64 EOCD record).
 */

export type ReadRange = (start: number, length: number) => Promise<Uint8Array>;

const EOCD_SIG = 0x06054b50;
const EOCD_MIN_BYTES = 22;
/** EOCD + max comment (0xFFFF) + ZIP64 locator (20). */
const TAIL_SCAN_BYTES = EOCD_MIN_BYTES + 0xffff + 20;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CEN_SIG = 0x02014b50;

/** Cap on how much central directory we read — 4 MB covers ~50k entries. */
const MAX_CDIR_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 50_000;

export class ZipInspectError extends Error {}

/**
 * List entry names from a ZIP's central directory. Throws ZipInspectError
 * when the bytes aren't a readable ZIP (no EOCD). Entries beyond
 * `maxEntries` (or past the 4 MB directory cap) are silently omitted —
 * classification only needs to spot the primary file.
 */
export async function listZipEntryNames(
  readRange: ReadRange,
  fileSize: number,
  opts: { maxEntries?: number } = {},
): Promise<string[]> {
  if (fileSize < EOCD_MIN_BYTES) {
    throw new ZipInspectError('File is too small to be a ZIP archive.');
  }
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;

  // ── End of central directory ───────────────────────────────────────────
  const tailLen = Math.min(fileSize, TAIL_SCAN_BYTES);
  const tailStart = fileSize - tailLen;
  const tail = toBuffer(await readRange(tailStart, tailLen));

  let eocdPos = -1;
  for (let i = tail.length - EOCD_MIN_BYTES; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new ZipInspectError('Not a ZIP archive (no end-of-central-directory record).');
  }

  let cdSize = tail.readUInt32LE(eocdPos + 12);
  let cdOffset = tail.readUInt32LE(eocdPos + 16);

  // ── ZIP64 (any sentinel value → the real numbers live in the ZIP64 EOCD) ─
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    const locPos = eocdPos - 20;
    if (locPos < 0 || tail.readUInt32LE(locPos) !== ZIP64_LOCATOR_SIG) {
      throw new ZipInspectError('ZIP64 archive without a ZIP64 locator.');
    }
    const zip64EocdOffset = Number(tail.readBigUInt64LE(locPos + 8));
    const rec = toBuffer(await readRange(zip64EocdOffset, 56));
    if (rec.readUInt32LE(0) !== ZIP64_EOCD_SIG) {
      throw new ZipInspectError('Corrupt ZIP64 end-of-central-directory record.');
    }
    cdSize = Number(rec.readBigUInt64LE(40));
    cdOffset = Number(rec.readBigUInt64LE(48));
  }

  // ── Central directory entries ──────────────────────────────────────────
  const readLen = Math.min(cdSize, MAX_CDIR_BYTES);
  const cdir = toBuffer(await readRange(cdOffset, readLen));

  const names: string[] = [];
  let p = 0;
  while (p + 46 <= cdir.length && names.length < maxEntries) {
    if (cdir.readUInt32LE(p) !== CEN_SIG) break; // truncated/corrupt → stop
    const nameLen = cdir.readUInt16LE(p + 28);
    const extraLen = cdir.readUInt16LE(p + 30);
    const commentLen = cdir.readUInt16LE(p + 32);
    if (p + 46 + nameLen > cdir.length) break;
    names.push(cdir.subarray(p + 46, p + 46 + nameLen).toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (names.length === 0) {
    throw new ZipInspectError('ZIP central directory contains no readable entries.');
  }
  return names;
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

export type ArchiveKind = 'max' | 'gltf' | 'obj' | 'unknown';

/** OS junk that must not influence classification. */
function isJunkEntry(name: string): boolean {
  return (
    name.endsWith('/') || name.startsWith('__MACOSX/') || name.split('/').pop()!.startsWith('.')
  );
}

/**
 * Decide what kind of archive this is from its entry names.
 *  - any `.max`          → 'max'  (a MAX archive may also carry anything else)
 *  - else `.gltf`/`.glb` → 'gltf' (multi-file glTF: scene + .bin + textures)
 *  - else                → 'unknown' (fail fast at the API with a clear message)
 */
export function classifyArchiveEntries(names: readonly string[]): ArchiveKind {
  let sawGltf = false;
  let sawObj = false;
  for (const raw of names) {
    if (isJunkEntry(raw)) continue;
    const lower = raw.toLowerCase();
    if (lower.endsWith('.max')) return 'max';
    if (lower.endsWith('.gltf') || lower.endsWith('.glb')) sawGltf = true;
    if (lower.endsWith('.obj')) sawObj = true;
  }
  if (sawGltf) return 'gltf';
  return sawObj ? 'obj' : 'unknown';
}

function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
