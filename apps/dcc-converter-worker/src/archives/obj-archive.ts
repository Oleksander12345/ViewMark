import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { extractZipArchive, type ZipExtractLimits } from '@viewmark/converter-core';
import {
  MAX_ARCHIVE_MAX_FILES_DEFAULT,
  MAX_ARCHIVE_UNCOMPRESSED_BYTES_DEFAULT,
} from '@viewmark/shared';
import type { StorageAdapter } from '@viewmark/storage';

export type ObjArchiveResult = {
  inputPath: string;
  workingDir: string;
  sceneEntry: string;
  archiveFileCount: number;
  rejectedEntries: number;
};

function archiveLimitsFromEnv(env: NodeJS.ProcessEnv): ZipExtractLimits {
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

export async function prepareObjArchive(args: {
  storage: StorageAdapter;
  originalKey: string;
  tempDir: string;
  env: NodeJS.ProcessEnv;
}): Promise<ObjArchiveResult> {
  const archiveDir = join(args.tempDir, 'archive');
  await mkdir(archiveDir, { recursive: true });

  const zipPath = join(args.tempDir, 'in.zip');
  const obj = await args.storage.get(args.originalKey);
  await pipeline(obj.body, createWriteStream(zipPath));

  const extracted = await extractZipArchive(zipPath, archiveDir, archiveLimitsFromEnv(args.env));
  const objs = extracted.files.filter((f) => f.toLowerCase().endsWith('.obj'));

  if (objs.length === 0) {
    throw new Error('OBJ archive contains no .obj scene file.');
  }
  if (objs.length > 1) {
    const names = objs
      .map((f) => f.slice(extracted.extractDir.length + 1).replace(/\\/g, '/'))
      .join(', ');
    throw new Error(
      `OBJ archive contains multiple .obj files: ${names}. Bundle exactly one scene per archive.`,
    );
  }

  const inputPath = objs[0]!;
  return {
    inputPath,
    workingDir: extracted.extractDir,
    sceneEntry: inputPath.slice(extracted.extractDir.length + 1).replace(/\\/g, '/'),
    archiveFileCount: extracted.diagnostics.fileCount,
    rejectedEntries: extracted.diagnostics.rejectedEntries,
  };
}
