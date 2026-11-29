import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, extname, join, posix, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

import yauzl, { type Entry, type ZipFile } from 'yauzl';

/**
 * Safe, format-agnostic ZIP extractor for archive uploads (multi-file glTF
 * bundles today; any future archive format). Same untrusted-input defences
 * as the MAX worker's extractor:
 *
 *   1. Path traversal: reject `..`, absolute paths, drive letters,
 *      backslashes, and anything that normalizes outside the target dir.
 *   2. Symlinks (Unix mode bits in external attributes) are skipped.
 *   3. Script/executable extensions are skipped — no legitimate use inside
 *      a scene archive.
 *   4. File-count + uncompressed-bytes caps enforced AS WE WRITE, so a zip
 *      bomb can't run past the limit.
 *   5. Per-entry write streams to disk — bytes never accumulate in RAM.
 *
 * Rejected entries are counted, not silently dropped.
 */

const UNIX_SYMLINK_TYPE = 0o120000;
const UNIX_TYPE_MASK = 0o170000;

const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.ps1',
  '.sh',
  '.dll',
  '.scr',
]);

export class ZipExtractError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ZipExtractError';
    this.code = code;
  }
}

export type ZipExtractLimits = {
  maxFiles: number;
  maxUncompressedBytes: number;
};

export type ExtractedZip = {
  /** Directory all entries landed in (`<targetDir>/extract`). Caller cleans up. */
  extractDir: string;
  /** Absolute paths of every extracted file. */
  files: string[];
  diagnostics: {
    fileCount: number;
    uncompressedBytes: number;
    rejectedEntries: number;
  };
};

/** Extract `zipPath` into `targetDir/extract/` with all safety guards. */
export async function extractZipArchive(
  zipPath: string,
  targetDir: string,
  limits: ZipExtractLimits,
): Promise<ExtractedZip> {
  const extractDir = join(targetDir, 'extract');
  await mkdir(extractDir, { recursive: true });

  const files: string[] = [];
  let uncompressedBytes = 0;
  let fileCount = 0;
  let rejectedEntries = 0;

  const zip = await openZip(zipPath);
  try {
    await walkEntries(zip, async (entry) => {
      const rawName = entry.fileName;
      if (!isSafeEntryName(rawName)) {
        rejectedEntries += 1;
        return;
      }
      if (/\/$/.test(rawName)) return; // directories are implicit

      if (isSymlinkEntry(entry)) {
        rejectedEntries += 1;
        return;
      }
      if (SCRIPT_EXTENSIONS.has(extname(rawName).toLowerCase())) {
        rejectedEntries += 1;
        return;
      }

      fileCount += 1;
      if (fileCount > limits.maxFiles) {
        throw new ZipExtractError(
          'archive.too-many-files',
          `Archive exceeds the file-count cap (${limits.maxFiles}).`,
        );
      }

      const destPath = join(extractDir, rawName.replace(/\//g, sep));
      const safeRoot = extractDir.endsWith(sep) ? extractDir : extractDir + sep;
      if (!(destPath + sep).startsWith(safeRoot)) {
        // Defence-in-depth — isSafeEntryName should have caught this.
        rejectedEntries += 1;
        return;
      }

      const willBe = uncompressedBytes + entry.uncompressedSize;
      if (willBe > limits.maxUncompressedBytes) {
        throw new ZipExtractError(
          'archive.uncompressed-too-large',
          `Archive would expand past the uncompressed-bytes cap (${limits.maxUncompressedBytes} B).`,
        );
      }

      await mkdir(dirname(destPath), { recursive: true });
      await new Promise<void>((resolveProm, rejectProm) => {
        zip.openReadStream(entry, (err, readStream) => {
          if (err || !readStream) {
            rejectProm(err ?? new Error('openReadStream returned undefined'));
            return;
          }
          pipeline(readStream, createWriteStream(destPath)).then(() => resolveProm(), rejectProm);
        });
      });

      uncompressedBytes += entry.uncompressedSize;
      files.push(destPath);
    });
  } finally {
    zip.close();
  }

  return {
    extractDir,
    files,
    diagnostics: { fileCount, uncompressedBytes, rejectedEntries },
  };
}

// ---------------------------------------------------------------------------
// Internals (exported for tests)
// ---------------------------------------------------------------------------

export function isSafeEntryName(name: string): boolean {
  if (!name) return false;
  if (name.includes('\0')) return false;
  if (/^[A-Za-z]:[\\/]/.test(name)) return false;
  if (name.startsWith('/')) return false;
  if (name.includes('\\')) return false;
  const norm = posix.normalize(name);
  if (norm.startsWith('..') || norm.includes('/../') || norm === '..') return false;
  if (posix.isAbsolute(norm)) return false;
  return true;
}

function isSymlinkEntry(entry: Entry): boolean {
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  return (mode & UNIX_TYPE_MASK) === UNIX_SYMLINK_TYPE;
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolveProm, rejectProm) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err || !zip) {
        rejectProm(err ?? new Error('yauzl.open returned undefined'));
        return;
      }
      resolveProm(zip);
    });
  });
}

function walkEntries(zip: ZipFile, onEntry: (e: Entry) => Promise<void>): Promise<void> {
  return new Promise((resolveProm, rejectProm) => {
    zip.on('error', rejectProm);
    zip.on('end', () => resolveProm());
    zip.on('entry', (entry: Entry) => {
      onEntry(entry)
        .then(() => zip.readEntry())
        .catch(rejectProm);
    });
    zip.readEntry();
  });
}
