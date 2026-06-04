import 'dotenv/config';

import { createAiSummaryProvider, runAiSummary } from '@viewmark/ai-summary';
import { prisma } from '@viewmark/db';
import { runSceneAnalysis } from '@viewmark/scene-analyzer';
import { runScenePackageBuild } from '@viewmark/scene-optimizer';
import { JOB_NAMES, QUEUE_NAMES, type ConversionMode } from '@viewmark/shared';
import { createStorageFromEnv } from '@viewmark/storage';
import { Worker, type Job } from 'bullmq';
import { resolve } from 'node:path';

import { convertMockJob } from './converters/mock';
import { convertWindowsLocalJob } from './converters/windows-local';
import type { ConversionResult, MaxConversionJobData } from './converters/types';

function resolveMode(): ConversionMode {
  const raw = (process.env.MAX_CONVERTER_MODE ?? 'mock').toLowerCase();
  if (raw === 'windows-local') return 'windows-local';
  if (raw === 'mock') return 'mock';
  throw new Error(
    `Unknown MAX_CONVERTER_MODE="${raw}". Use "mock" or "windows-local".`,
  );
}

async function main(): Promise<void> {
  const mode = resolveMode();
  // Provider built once at startup. Falls back to noop when no key /
  // AI_SUMMARY_DISABLED=true so we never crash a converter on an env mismatch.
  const aiSummary = createAiSummaryProvider(process.env);
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      tag: 'max-converter',
      event: 'ai-summary.provider',
      enabled: aiSummary.enabled,
      model: aiSummary.model,
      ...(aiSummary.disabledReason ? { disabledReason: aiSummary.disabledReason } : {}),
    }),
  );
  const conversionProviderTag = mode === 'mock' ? 'MAX_MOCK' : 'MAX_WINDOWS_LOCAL';
  const storage = createStorageFromEnv({
    STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    LOCAL_STORAGE_DIR: process.env.LOCAL_STORAGE_DIR
      ? resolve(process.env.LOCAL_STORAGE_DIR)
      : undefined,
    LOCAL_STORAGE_PUBLIC_URL: process.env.LOCAL_STORAGE_PUBLIC_URL,
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_REGION: process.env.S3_REGION,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
    S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL,
  });

  const worker = new Worker<MaxConversionJobData>(
    QUEUE_NAMES.MAX_CONVERSION,
    async (job: Job<MaxConversionJobData>) => {
      if (job.name !== JOB_NAMES.CONVERT_MAX) {
        // Unknown job in this queue — ignore rather than crash.
        return { skipped: true, reason: `unknown job name: ${job.name}` };
      }
      const result: ConversionResult =
        mode === 'mock'
          ? await convertMockJob({ job, prisma, storage, env: process.env })
          : await convertWindowsLocalJob({ job, prisma, storage, env: process.env });

      // Non-fatal scene analysis after a successful conversion. Both mock
      // and windows-local produce a .glb at processedKey, so the analyzer
      // doesn't need to care which path produced it.
      if (result.status === 'READY') {
        const sceneResult = await runSceneAnalysis({
          prisma,
          storage,
          modelVersionId: job.data.modelVersionId,
          processedKey: result.processedKey,
          format: 'GLB',
          onEvent: (event, payload) => {
            // eslint-disable-next-line no-console
            console.log(
              JSON.stringify({
                ts: new Date().toISOString(),
                tag: 'max-converter',
                event: `scene-analysis.${event}`,
                ...payload,
              }),
            );
          },
        });

        if (sceneResult.ok) {
          // Build the WebGPU-native scene package (manifest + chunks)
          // before AI. Best-effort: failures leave `viewerAssetError`
          // on the version and never block READY.
          await runScenePackageBuild({
            prisma,
            storage,
            modelVersionId: job.data.modelVersionId,
            processedKey: result.processedKey,
            onEvent: (event, payload) => {
              // eslint-disable-next-line no-console
              console.log(
                JSON.stringify({
                  ts: new Date().toISOString(),
                  tag: 'max-converter',
                  event: `scene-package.${event}`,
                  ...payload,
                }),
              );
            },
          });

          await runAiSummary({
            prisma,
            provider: aiSummary,
            modelVersionId: job.data.modelVersionId,
            sourceFormat: 'MAX',
            conversionProvider: conversionProviderTag,
            conversionErrorMessage: null,
            analysis: sceneResult.persistable,
            issues: sceneResult.issues,
            missingTextureSamples: sceneResult.missingTextures ?? [],
            missingTextureCount: sceneResult.missingTextures?.length ?? null,
            onEvent: (event) => {
              // eslint-disable-next-line no-console
              console.log(
                JSON.stringify({
                  ts: new Date().toISOString(),
                  tag: 'max-converter',
                  event: `ai-summary.${event.kind}`,
                  modelVersionId: job.data.modelVersionId,
                  ...event,
                }),
              );
            },
          });
        }
      }

      return result;
    },
    {
      connection: {
        host: process.env.REDIS_HOST ?? 'localhost',
        port: Number(process.env.REDIS_PORT ?? 6379),
        password: process.env.REDIS_PASSWORD || undefined,
      },
      concurrency: Number(process.env.MAX_CONVERTER_CONCURRENCY ?? 1),
      // A 3ds Max conversion of a large .max can take many minutes (the 1GB
      // stress file took ~11 min) and, under memory pressure, the BullMQ
      // lock-renewal timer can be starved. The default 30s lock then flags the
      // job "stalled" and re-runs it — an infinite re-conversion loop on big
      // files. Hold the lock past the conversion timeout + headroom.
      lockDuration: Number(process.env.MAX_CONVERTER_TIMEOUT_MS ?? 900000) + 5 * 60 * 1000,
    },
  );

  worker.on('completed', (job) => {
    // eslint-disable-next-line no-console
    console.log(`[max-converter] job ${job.id} completed`);
  });
  worker.on('failed', (job, err) => {
    // eslint-disable-next-line no-console
    console.error(`[max-converter] job ${job?.id} failed:`, err.message);
  });

  // eslint-disable-next-line no-console
  console.log(`[max-converter] started in mode="${mode}", waiting for jobs...`);

  const shutdown = async () => {
    // eslint-disable-next-line no-console
    console.log('[max-converter] shutting down...');
    await worker.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
