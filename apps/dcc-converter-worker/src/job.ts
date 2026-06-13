import { createReadStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  downloadOriginalToFile,
  enqueueModelProcessing,
  logJob,
  markConverted,
  markConverting,
  markFailed,
  queueConnectionFromEnv,
  type ConversionOutcome,
  type ConverterJobDeps,
} from '@viewmark/converter-core';

import { prepareObjArchive } from './archives/obj-archive';
import { blenderObjConverter } from './converters/blender';
import { mockConverter } from './converters/mock';
import { resolveConverter, type DccConverter } from './converters/registry';

const TAG = 'dcc-converter';

/**
 * Real toolchains register here as they land (next phase):
 *   FBX: blenderConverter / fbx2gltfConverter, OBJ: blenderConverter, …
 * Keyed by source format so different formats can use different CLIs.
 */
const CONVERTERS: Partial<Record<string, DccConverter>> = {
  OBJ: blenderObjConverter,
  OBJ_ARCHIVE: blenderObjConverter,
};

export type DccJobDeps = ConverterJobDeps & {
  /** Injectable model-processing handoff (tests swap in a fake). */
  enqueue?: typeof enqueueModelProcessing;
};

/**
 * One DCC conversion: download the source, run the format's CLI converter,
 * upload the GLB, and hand the version off to model-processing (optimize →
 * scene package → analyze → READY). All state transitions go through
 * @viewmark/converter-core so every converter worker behaves identically.
 */
export async function runDccConversionJob({
  job,
  prisma,
  storage,
  env,
  enqueue = enqueueModelProcessing,
}: DccJobDeps): Promise<ConversionOutcome> {
  const { modelVersionId, processingJobId } = job.data;
  const mv = await prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
  if (!mv) throw new Error(`ModelVersion ${modelVersionId} not found`);

  // Idempotency: a version that already finished the FULL pipeline is a no-op.
  if (mv.status === 'READY' && mv.processedKey) {
    const stillThere = await storage.exists(mv.processedKey);
    if (stillThere) {
      await prisma.processingJob.update({
        where: { id: processingJobId },
        data: {
          status: 'COMPLETED',
          finishedAt: new Date(),
          result: { skipped: true, reason: 'already-ready' },
        },
      });
      logJob(TAG, 'job.skipped', { modelVersionId, reason: 'already-ready' });
      return { status: 'CONVERTED', processedKey: mv.processedKey, provider: 'MOCK' };
    }
  }

  const converter = resolveConverter(
    mv.sourceFormat,
    env,
    CONVERTERS as never,
    mockConverter,
  );
  if (!converter) {
    const message =
      `No DCC converter is configured for ${mv.sourceFormat} on this worker ` +
      `(DCC_CONVERTER_MODE=${env.DCC_CONVERTER_MODE ?? 'mock'}).`;
    await markFailed(prisma, { modelVersionId, processingJobId, message });
    logJob(TAG, 'job.failed', { modelVersionId, sourceFormat: mv.sourceFormat, message });
    return { status: 'FAILED', error: message };
  }

  const tempBase = env.DCC_CONVERTER_TEMP_DIR ?? join(tmpdir(), 'viewmark-dcc');
  const tempDir = join(tempBase, `${mv.id}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });
  let inputPath = join(tempDir, `in${extname(mv.originalKey) || '.bin'}`);
  let workingDir = tempDir;
  let archiveNotes: Record<string, unknown> | undefined;
  const outputPath = join(tempDir, 'out.glb');

  await markConverting(prisma, modelVersionId, processingJobId, {
    mode: converter.id,
    platform: process.platform,
    sourceFormat: mv.sourceFormat,
    inputFileSize: mv.originalSize,
    tempDir,
  });
  logJob(TAG, 'job.start', {
    modelVersionId,
    sourceFormat: mv.sourceFormat,
    converter: converter.id,
    provider: converter.provider,
  });

  try {
    let inputBytes = mv.originalSize;
    if (mv.sourceFormat === 'OBJ_ARCHIVE') {
      const prepared = await prepareObjArchive({
        storage,
        originalKey: mv.originalKey,
        tempDir,
        env,
      });
      inputPath = prepared.inputPath;
      workingDir = prepared.workingDir;
      archiveNotes = {
        sceneEntry: prepared.sceneEntry,
        archiveFileCount: prepared.archiveFileCount,
        rejectedEntries: prepared.rejectedEntries,
      };
    } else {
      inputBytes = await downloadOriginalToFile(storage, mv.originalKey, inputPath);
    }

    const report = await converter.convert({
      inputPath,
      outputPath,
      workingDir,
      sourceFormat: mv.sourceFormat,
      env,
    });

    const outStat = await stat(outputPath).catch(() => null);
    if (!outStat || outStat.size === 0) {
      throw new Error(
        `${converter.id} finished but produced no GLB. ` +
          `Check the toolchain installation and the source file's integrity.`,
      );
    }

    const processedKey = `projects/${mv.projectId}/versions/${mv.id}/processed.glb`;
    await storage.put({
      key: processedKey,
      body: createReadStream(outputPath),
      contentType: 'model/gltf-binary',
      size: outStat.size,
    });
    if (!(await storage.exists(processedKey))) {
      throw new Error(`Failed to store processed asset at "${processedKey}"`);
    }

    const runResult = {
      provider: converter.provider,
      sourceFormat: mv.sourceFormat,
      originalSize: inputBytes,
      processedSize: outStat.size,
      ...(archiveNotes ? { objArchive: archiveNotes } : {}),
      ...(report.notes ? { notes: report.notes } : {}),
    };

    // Hand off to the shared optimize → scene package → READY pipeline.
    await markConverted(prisma, {
      modelVersionId,
      processingJobId,
      processedKey,
      provider: converter.provider,
      runResult,
      contextPatch: {
        outputFileSize: outStat.size,
        ...(report.command ? { command: report.command } : {}),
        ...(report.notes ? { notes: report.notes } : {}),
      },
    });
    await enqueue(prisma, queueConnectionFromEnv(env), modelVersionId);

    logJob(TAG, 'job.converted', {
      modelVersionId,
      sourceFormat: mv.sourceFormat,
      converter: converter.id,
      processedKey,
      processedSize: outStat.size,
    });
    return { status: 'CONVERTED', processedKey, provider: converter.provider };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markFailed(prisma, { modelVersionId, processingJobId, message });
    logJob(TAG, 'job.failed', {
      modelVersionId,
      sourceFormat: mv.sourceFormat,
      converter: converter.id,
      message,
    });
    throw err;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
