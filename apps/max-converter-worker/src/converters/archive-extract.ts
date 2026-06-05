import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join, normalize, sep, posix, extname, basename, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';

import {
  MAX_ARCHIVE_MAX_FILES_DEFAULT,
  MAX_ARCHIVE_UNCOMPRESSED_BYTES_DEFAULT,
  SUPPORTED_TEXTURE_EXTENSIONS,
} from '@viewmark/shared';
import yauzl, { type Entry, type ZipFile } from 'yauzl';

/**
 * Safe ZIP extractor for MAX archive uploads. All untrusted-input
 * defences live here so `windows-local.ts` stays focused on the
 * conversion flow:
 *
 *   1. Path traversal: reject `..`, `/`, and any normalized path that
 *      escapes the temp dir (`..\\..` and friends).
 *   2. Absolute paths: reject Windows drive letters and POSIX absolute
 *      paths inside entry names.
 *   3. Symlinks: ZIP can encode them via the Unix external attributes;
 *      we check the mode and skip the entry.
 *   4. File-count cap: `MAX_ARCHIVE_MAX_FILES` (default 10 000).
 *   5. Uncompressed cap: `MAX_ARCHIVE_UNCOMPRESSED_BYTES` (default 25 GB)
 *      enforced AS WE WRITE so a zip bomb can't run past the limit.
 *   6. Per-entry write happens with `createWriteStream` + `pipeline` so
 *      bytes never sit in RAM beyond the bound stream buffer.
 *
 * Rejected entries are counted, not silently dropped. The caller can
 * surface the count in the conversion report.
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

export type ExtractedArchive = {
  /** Directory all entries were extracted into. Caller cleans this up. */
  extractDir: string;
  /** Path to the single .max file found inside the archive. */
  maxFilePath: string;
  /** Basename only — safe to log/surface. */
  maxFileBasename: string;
  /** Absolute paths to texture files for the MAXScript relink scan. */
  textureFilePaths: string[];
  /** Deduped directories that contain at least one texture or the .max. */
  assetSearchRoots: string[];
  /** Sanitized counters for the conversion report. */
  archiveDiagnostics: {
    archiveFileCount: number;
    archiveCompressedBytes: number;
    archiveUncompressedBytes: number;
    maxFileBasename: string;
    textureCandidateCount: number;
    assetSearchRootCount: number;
    rejectedEntries: number;
  };
};

export class ArchiveError extends Error {
  /** Used by the worker to write a user-facing failure message. */
  readonly code: string;
  /** Limit value we hit, if any — handy for the operator. */
  readonly detail?: string;
  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.name = 'ArchiveError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

export type ArchiveLimits = {
  maxFiles: number;
  maxUncompressedBytes: number;
};

export function readArchiveLimits(env: NodeJS.ProcessEnv): ArchiveLimits {
  const parsePositive = (raw: string | undefined, fallback: number): number => {
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    maxFiles: parsePositive(env.MAX_ARCHIVE_MAX_FILES, MAX_ARCHIVE_MAX_FILES_DEFAULT),
    maxUncompressedBytes: parsePositive(
      env.MAX_ARCHIVE_UNCOMPRESSED_BYTES,
      MAX_ARCHIVE_UNCOMPRESSED_BYTES_DEFAULT,
    ),
  };
}

/**
 * Extract `zipPath` into `targetDir/extract/`. Caller owns `targetDir`.
 *
 *   - Throws {@link ArchiveError} on the first hard failure (no .max,
 *     >1 .max, limit exceeded, unsafe path that we treat as fatal).
 *   - Soft-skips entries that look suspicious (script extensions,
 *     symlinks) by counting them in `rejectedEntries` and continuing.
 */
export async function extractMaxArchive(
  zipPath: string,
  targetDir: string,
  limits: ArchiveLimits,
): Promise<ExtractedArchive> {
  const extractDir = join(targetDir, 'extract');
  await mkdir(extractDir, { recursive: true });

  const compressedBytesByEntry: number[] = [];
  let uncompressedBytes = 0;
  let fileCount = 0;
  let rejectedEntries = 0;
  const maxFileCandidates: string[] = [];
  const textureFilePaths: string[] = [];
  const directoriesWithAssets = new Set<string>();

  const allowedTextureExts: ReadonlySet<string> = new Set(SUPPORTED_TEXTURE_EXTENSIONS);

  const zip = await openZip(zipPath);
  try {
    await walkEntries(zip, async (entry) => {
      // yauzl exposes a normalized entry name with forward slashes regardless
      // of the host that authored the archive. We still re-normalize and
      // run guards because a malicious archive can encode anything.
      const rawName = entry.fileName;
      if (!isSafeEntryName(rawName)) {
        rejectedEntries += 1;
        return;
      }

      // Skip directories — they're created implicitly by the file write below.
      if (/\/$/.test(rawName)) return;

      // Symlinks on Unix are stored with type bits in the external attributes.
      // ZIP authored on Windows won't trip this, but on a cross-platform repack
      // it can — refuse the entry entirely.
      if (isSymlinkEntry(entry)) {
        rejectedEntries += 1;
        return;
      }

      const ext = extname(rawName).toLowerCase();

      // Drop executable/script files even if the entry name is "safe" — there
      // is no legitimate use for them in a 3ds Max archive.
      if (SCRIPT_EXTENSIONS.has(ext)) {
        rejectedEntries += 1;
        return;
      }

      fileCount += 1;
      if (fileCount > limits.maxFiles) {
        throw new ArchiveError(
          'archive.too-many-files',
          `Archive exceeds the file-count cap (${limits.maxFiles}).`,
          `${fileCount}+ entries`,
        );
      }

      const destPath = join(extractDir, rawName.replace(/\//g, sep));
      const safeRoot = withTrailingSep(extractDir);
      if (!withTrailingSep(destPath).startsWith(safeRoot)) {
        // Defence-in-depth — `isSafeEntryName` should have already caught this.
        rejectedEntries += 1;
        return;
      }

      await mkdir(dirname(destPath), { recursive: true });

      const willBe = uncompressedBytes + entry.uncompressedSize;
      if (willBe > limits.maxUncompressedBytes) {
        throw new ArchiveError(
          'archive.uncompressed-too-large',
          `Archive would expand past the uncompressed-bytes cap (${limits.maxUncompressedBytes} B).`,
          `≥ ${willBe} B`,
        );
      }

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
      compressedBytesByEntry.push(entry.compressedSize);

      if (ext === '.max') {
        maxFileCandidates.push(destPath);
        directoriesWithAssets.add(dirname(destPath));
      } else if (allowedTextureExts.has(ext)) {
        textureFilePaths.push(destPath);
        directoriesWithAssets.add(dirname(destPath));
      }
    });
  } finally {
    zip.close();
  }

  if (maxFileCandidates.length === 0) {
    await rm(extractDir, { recursive: true, force: true }).catch(() => {});
    throw new ArchiveError(
      'archive.no-max-file',
      'Archive did not contain a .max file.',
    );
  }
  if (maxFileCandidates.length > 1) {
    const basenames = maxFileCandidates.map((p) => basename(p)).slice(0, 10);
    await rm(extractDir, { recursive: true, force: true }).catch(() => {});
    throw new ArchiveError(
      'archive.multiple-max-files',
      `Archive contained multiple .max files: ${basenames.join(', ')}`,
      basenames.join(', '),
    );
  }

  const maxFilePath = maxFileCandidates[0]!;
  // Asset roots: every dir we observed an asset in, plus the .max dir as a
  // safety net (in case the texture-extension list misses something).
  directoriesWithAssets.add(dirname(maxFilePath));
  // Plus the extract root, so a flat ZIP without subfolders still gets scanned.
  directoriesWithAssets.add(extractDir);

  const assetSearchRoots = dedupRoots(Array.from(directoriesWithAssets));

  const compressedTotal = compressedBytesByEntry.reduce((a, b) => a + b, 0);

  return {
    extractDir,
    maxFilePath,
    maxFileBasename: basename(maxFilePath),
    textureFilePaths,
    assetSearchRoots,
    archiveDiagnostics: {
      archiveFileCount: fileCount,
      archiveCompressedBytes: compressedTotal,
      archiveUncompressedBytes: uncompressedBytes,
      maxFileBasename: basename(maxFilePath),
      textureCandidateCount: textureFilePaths.length,
      assetSearchRootCount: assetSearchRoots.length,
      rejectedEntries,
    },
  };
}

// ---------------------------------------------------------------------------
// Internals (exported for tests)
// ---------------------------------------------------------------------------

export function isSafeEntryName(name: string): boolean {
  if (!name) return false;
  // Anything with a NUL is hostile.
  if (/\x00/.test(name)) return false;
  // Windows drive letters: `C:\foo`, `C:/foo`.
  if (/^[A-Za-z]:[\\\/]/.test(name)) return false;
  // POSIX absolute paths.
  if (name.startsWith('/')) return false;
  // Reject backslashes outright — yauzl gives us `/`-separated names; a
  // backslash in there is suspicious (and could be an attempt to bypass our
  // `..` check on a Windows host).
  if (name.includes('\\')) return false;
  // Normalize against POSIX rules — `..` segments must not escape.
  const norm = posix.normalize(name);
  if (norm.startsWith('..') || norm.includes('/../') || norm === '..') return false;
  if (posix.isAbsolute(norm)) return false;
  return true;
}

function isSymlinkEntry(entry: Entry): boolean {
  // External attributes high 16 bits = Unix mode (when version-made-by
  // host system byte indicates Unix, which yauzl exposes via `externalFileAttributes`).
  // We don't strictly check version-made-by — a symlink-type bit in any
  // archive is enough reason to refuse.
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  return (mode & UNIX_TYPE_MASK) === UNIX_SYMLINK_TYPE;
}

function withTrailingSep(p: string): string {
  return p.endsWith(sep) ? p : p + sep;
}

/**
 * Drop directories that are ancestors of a sibling already in the set.
 * The MAXScript will recurse anyway; passing both `/tmp/scene` and
 * `/tmp/scene/textures` is wasted work.
 */
function dedupRoots(dirs: string[]): string[] {
  const normalized = Array.from(new Set(dirs.map((d) => normalize(d))));
  normalized.sort((a, b) => a.length - b.length);
  const kept: string[] = [];
  for (const candidate of normalized) {
    const isDescendant = kept.some((k) => {
      const rel = relative(k, candidate);
      return rel === '' || (!rel.startsWith('..') && !posix.isAbsolute(rel));
    });
    if (!isDescendant) kept.push(candidate);
  }
  return kept;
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
