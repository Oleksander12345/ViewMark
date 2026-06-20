import { createReadStream, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import { logJob } from '../log';
import { enqueueModelProcessing } from '../queue';
import { markConverted, markConverting, markFailed } from './state';
import type { ConversionResult, ConverterDeps } from './types';

const MODE = 'mock' as const;

/**
 * Mock converter: pretends to convert .max → .glb by copying a configured
 * sample GLB to the processed storage key. Used for development on MacOS
 * where 3ds Max can't run.
 *
 * Failure modes that map to FAILED + a useful errorMessage:
 *  - sample file env var points at a non-existent path
 *  - sample file is empty
 */
export async function convertMockJob({
  job,
  prisma,
  storage,
  env,
}: ConverterDeps): Promise<ConversionResult> {
  const { modelVersionId, processingJobId } = job.data;
  const mv = await prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
  if (!mv) throw new Error(`ModelVersion ${modelVersionId} not found`);

  // Idempotency: don't re-do work for a version that already converted.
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
      logJob({
        event: 'job.skipped',
        modelVersionId,
        processingJobId,
        sourceFormat: mv.sourceFormat,
        conversionProvider: 'MOCK',
        mode: MODE,
        originalKey: mv.originalKey,
        processedKey: mv.processedKey,
        reason: 'already-ready',
      });
      return { status: 'CONVERTED', processedKey: mv.processedKey, provider: 'MOCK' };
    }
  }

  const samplePathRaw = env.MAX_CONVERTER_MOCK_GLB_PATH ?? './fixtures/sample-converted.glb';
  const samplePath = isAbsolute(samplePathRaw) ? samplePathRaw : resolve(samplePathRaw);

  const startedAt = new Date();
  await markConverting(prisma, modelVersionId, processingJobId, {
    mode: MODE,
    platform: process.platform,
    inputFileSize: mv.originalSize,
    notes: { mockSamplePath: samplePath },
  });
  logJob({
    event: 'job.start',
    modelVersionId,
    processingJobId,
    sourceFormat: mv.sourceFormat,
    conversionProvider: 'MOCK',
    mode: MODE,
    originalKey: mv.originalKey,
    startedAt: startedAt.toISOString(),
  });

  try {
    let sampleSize: number;
    try {
      sampleSize = statSync(samplePath).size;
    } catch {
      throw new Error(
        `Mock sample GLB not found at "${samplePath}". ` +
          `Set MAX_CONVERTER_MOCK_GLB_PATH to a real .glb (see apps/max-converter-worker/fixtures/).`,
      );
    }
    if (sampleSize === 0) {
      throw new Error(`Mock sample GLB at "${samplePath}" is empty`);
    }

    const processedKey = `projects/${mv.projectId}/versions/${mv.id}/processed.glb`;
    await storage.put({
      key: processedKey,
      body: createReadStream(samplePath),
      contentType: 'model/gltf-binary',
      size: sampleSize,
    });
    const ok = await storage.exists(processedKey);
    if (!ok) {
      throw new Error(`Failed to store processed asset at "${processedKey}"`);
    }

    const runResult = {
      provider: 'MOCK',
      sourceFormat: mv.sourceFormat,
      originalSize: mv.originalSize,
      mockSampleSize: sampleSize,
      mockSamplePath: samplePath,
      note: 'Mock conversion: the processed asset is a sample GLB, not derived from the uploaded .max.',
    };

    await markConverted(prisma, {
      modelVersionId,
      processingJobId,
      processedKey,
      provider: 'MOCK',
      runResult,
      contextPatch: { outputFileSize: sampleSize },
    });
    await enqueueModelProcessing(
      prisma,
      {
        host: env.REDIS_HOST ?? 'localhost',
        port: Number(env.REDIS_PORT ?? 6379),
        password: env.REDIS_PASSWORD || undefined,
      },
      modelVersionId,
    );

    const finishedAt = new Date();
    logJob({
      event: 'job.success',
      modelVersionId,
      processingJobId,
      sourceFormat: mv.sourceFormat,
      conversionProvider: 'MOCK',
      mode: MODE,
      originalKey: mv.originalKey,
      processedKey,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
    });

    return { status: 'CONVERTED', processedKey, provider: 'MOCK', metadata: runResult };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markFailed(prisma, { modelVersionId, processingJobId, message });
    const finishedAt = new Date();
    logJob({
      event: 'job.failed',
      modelVersionId,
      processingJobId,
      sourceFormat: mv.sourceFormat,
      conversionProvider: 'MOCK',
      mode: MODE,
      originalKey: mv.originalKey,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      message,
    });
    throw err;
  }
}
