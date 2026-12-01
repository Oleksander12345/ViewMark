import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';

import { extractZipArchive, type ZipExtractLimits } from '@viewmark/converter-core';
import { createGlbReadIO } from '@viewmark/scene-optimizer';
import {
  MAX_ARCHIVE_MAX_FILES_DEFAULT,
  MAX_ARCHIVE_UNCOMPRESSED_BYTES_DEFAULT,
} from '@viewmark/shared';
import type { StorageAdapter } from '@viewmark/storage';

/**
 * GLTF_ARCHIVE pre-step: a .zip the API classified as a multi-file glTF
 * bundle (scene.gltf + .bin + textures, or a .glb + sidecars). Turn it into
 * ONE self-contained GLB at the canonical processed key so the rest of the
 * pipeline (optimize → scene package → analyze) never knows archives exist.
 *
 *   1. stream the zip to a temp dir + extract with all safety guards;
 *   2. pick the scene file — prefer .gltf (sidecar-resolving read embeds
 *      .bin + textures); fall back to a self-contained .glb;
 *   3. upload as `versions/<id>/processed.glb`.
 *
 * Returns the processed key + packing diagnostics. Throws with a
 * user-actionable message on a malformed bundle.
 */
export type GltfArchiveResult = {
  processedKey: string;
  processedSize: number;
  diagnostics: {
    sceneEntry: string;
    archiveFileCount: number;
    rejectedEntries: number;
  };
};

export function archiveLimitsFromEnv(env: NodeJS.ProcessEnv): ZipExtractLimits {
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

export async function prepareGltfArchive(args: {
  storage: StorageAdapter;
  originalKey: string;
  projectId: string;
  modelVersionId: string;
  env: NodeJS.ProcessEnv;
}): Promise<GltfArchiveResult> {
  const { storage, originalKey, projectId, modelVersionId, env } = args;
  const tempDir = join(tmpdir(), 'viewmark-gltf-zip', `${modelVersionId}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });
  try {
    // 1. Stream the archive to disk (never a multi-GB Buffer in RAM).
    const zipPath = join(tempDir, 'in.zip');
    const obj = await storage.get(originalKey);
    await pipeline(obj.body, createWriteStream(zipPath));

    const extracted = await extractZipArchive(zipPath, tempDir, archiveLimitsFromEnv(env));

    // 2. Pick the scene file. Prefer .gltf — NodeIO.read() resolves its
    //    relative .bin/texture URIs from disk and embeds them on writeBinary.
    const gltfs = extracted.files.filter((f) => f.toLowerCase().endsWith('.gltf'));
    const glbs = extracted.files.filter((f) => f.toLowerCase().endsWith('.glb'));
    if (gltfs.length + glbs.length === 0) {
      throw new Error('Archive contains no .gltf or .glb scene file.');
    }
    if (gltfs.length > 1) {
      throw new Error(
        `Archive contains ${gltfs.length} .gltf files — bundle exactly one scene per archive.`,
      );
    }

    let outPath: string;
    let sceneEntry: string;
    if (gltfs.length === 1) {
      sceneEntry = gltfs[0]!;
      // Sidecar-resolving read (decoders registered for compressed buffers),
      // then write a single self-contained GLB.
      const io = await createGlbReadIO();
      const doc = await io.read(sceneEntry);
      outPath = join(tempDir, 'out.glb');
      await writeFile(outPath, await io.writeBinary(doc));
    } else {
      if (glbs.length > 1) {
        throw new Error(
          `Archive contains ${glbs.length} .glb files — bundle exactly one scene per archive.`,
        );
      }
      // A .glb is already self-contained — pass it through as-is.
      sceneEntry = glbs[0]!;
      outPath = sceneEntry;
    }

    const { size } = await stat(outPath);
    if (size === 0) throw new Error('Packed GLB is empty.');

    // 3. Upload to the canonical processed key.
    const processedKey = `projects/${projectId}/versions/${modelVersionId}/processed.glb`;
    await storage.put({
      key: processedKey,
      body: createReadStream(outPath),
      contentType: 'model/gltf-binary',
      size,
    });

    return {
      processedKey,
      processedSize: size,
      diagnostics: {
        // Basename-ish relative path only (never absolute temp paths).
        sceneEntry: sceneEntry.slice(extracted.extractDir.length + 1).replace(/\\/g, '/'),
        archiveFileCount: extracted.diagnostics.fileCount,
        rejectedEntries: extracted.diagnostics.rejectedEntries,
      },
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
