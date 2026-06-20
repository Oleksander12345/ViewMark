import { recordProcessingEvent, type PrismaClient } from '@viewmark/db';
import type { ConversionProvider } from '@viewmark/shared';

import type { TextureDiagnostics } from './report-parser';

/**
 * Helpers shared by mock and windows-local converters so the state-machine
 * transitions stay identical.
 *
 * State machine for a single attempt:
 *
 *   QUEUED ──markConverting──► CONVERTING (RUNNING)
 *                                ├──markReady──► READY (COMPLETED)
 *                                └──markFailed─► FAILED (FAILED)
 *
 * All three helpers also populate ProcessingJob.metadata with a structured
 * debug record (mode, platform, sizes, paths, command). This is what an
 * operator reads when triaging a failed Windows conversion.
 */

export type AttemptContext = {
  mode: string;
  platform: string;
  /** ModelSourceFormat the worker received (MAX vs MAX_ARCHIVE). Useful for triage. */
  sourceFormat?: string;
  inputFileSize?: number;
  outputFileSize?: number;
  // Windows-local only
  tempDir?: string;
  scriptPath?: string;
  command?: string; // never include secrets
  /**
   * Sanitized texture diagnostics from the MAXScript export. Carries
   * basenames + counts only — never absolute Windows paths.
   * `apps/api`'s conversion-report controller pulls this out as a typed
   * `textureDiagnostics` field on the attempt DTO.
   */
  textureDiagnostics?: TextureDiagnostics;
  /** MAX_ARCHIVE extraction-stage diagnostics. Basenames + counts only. */
  archive?: unknown;
  /** Material proxy normalization results from the MAXScript. */
  materialNormalization?: unknown;
  /** Split-export per-part summary (basenames, sizes, durations, merge status). */
  splitExport?: unknown;
  // Mock-only / free-form
  notes?: Record<string, unknown>;
  // Lifecycle timestamps (set by these helpers automatically)
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
};

function mergeMetadata(
  current: unknown,
  patch: Partial<AttemptContext> | undefined,
): unknown {
  if (!patch) return current ?? undefined;
  const base = (current && typeof current === 'object' ? (current as object) : {}) as Record<
    string,
    unknown
  >;
  return { ...base, ...patch };
}

export async function markConverting(
  prisma: PrismaClient,
  modelVersionId: string,
  processingJobId: string,
  context: AttemptContext,
): Promise<void> {
  const now = new Date();
  const existing = await prisma.processingJob.findUnique({
    where: { id: processingJobId },
    select: { metadata: true },
  });
  const metadata = mergeMetadata(existing?.metadata, {
    ...context,
    startedAt: now.toISOString(),
  });

  await prisma.$transaction([
    prisma.processingJob.update({
      where: { id: processingJobId },
      data: {
        status: 'RUNNING',
        startedAt: now,
        attempts: { increment: 1 },
        errorMessage: null,
        metadata: metadata as never,
      },
    }),
    prisma.modelVersion.update({
      where: { id: modelVersionId },
      data: {
        status: 'CONVERTING',
        conversionStartedAt: now,
        errorMessage: null,
      },
    }),
  ]);
  await recordProcessingEvent(prisma, {
    processingJobId,
    modelVersionId,
    eventType: 'conversion_started',
    workerName: 'max-converter-worker',
    queueName: 'max-conversion',
    step: 'conversion',
    status: 'RUNNING',
  });
}

export async function markReady(
  prisma: PrismaClient,
  args: {
    modelVersionId: string;
    processingJobId: string;
    processedKey: string;
    provider: ConversionProvider;
    projectId: string;
    runResult?: unknown;
    contextPatch?: Partial<AttemptContext>;
    logsKey?: string | null;
  },
): Promise<void> {
  const now = new Date();
  const existing = await prisma.processingJob.findUnique({
    where: { id: args.processingJobId },
    select: { metadata: true, startedAt: true },
  });
  const durationMs =
    existing?.startedAt ? now.getTime() - existing.startedAt.getTime() : undefined;
  const metadata = mergeMetadata(existing?.metadata, {
    ...args.contextPatch,
    finishedAt: now.toISOString(),
    durationMs,
  });

  await prisma.$transaction([
    prisma.modelVersion.update({
      where: { id: args.modelVersionId },
      data: {
        status: 'READY',
        processedKey: args.processedKey,
        conversionProvider: args.provider,
        conversionFinishedAt: now,
        errorMessage: null,
        metadata: (args.runResult ?? undefined) as never,
      },
    }),
    prisma.processingJob.update({
      where: { id: args.processingJobId },
      data: {
        status: 'COMPLETED',
        finishedAt: now,
        result: (args.runResult ?? undefined) as never,
        metadata: metadata as never,
        logsKey: args.logsKey ?? null,
        errorMessage: null,
      },
    }),
    prisma.project.update({
      where: { id: args.projectId },
      data: { activeModelVersionId: args.modelVersionId },
    }),
  ]);
  await recordProcessingEvent(prisma, {
    processingJobId: args.processingJobId,
    modelVersionId: args.modelVersionId,
    eventType: 'conversion_completed',
    workerName: 'max-converter-worker',
    queueName: 'max-conversion',
    step: 'conversion',
    status: 'COMPLETED',
    durationMs,
  });
}

/**
 * Conversion succeeded, but the version is NOT ready yet: the converter hands
 * off to the model-processing queue (optimize → scene package → READY). Records
 * the processed GLB + provider, completes THIS (conversion) job, and re-queues
 * the version for the optimize stage. Does NOT promote the active version — the
 * model-processing worker does that once the scene package is built.
 */
export async function markConverted(
  prisma: PrismaClient,
  args: {
    modelVersionId: string;
    processingJobId: string;
    processedKey: string;
    provider: ConversionProvider;
    runResult?: unknown;
    contextPatch?: Partial<AttemptContext>;
    logsKey?: string | null;
  },
): Promise<void> {
  const now = new Date();
  const existing = await prisma.processingJob.findUnique({
    where: { id: args.processingJobId },
    select: { metadata: true, startedAt: true },
  });
  const durationMs = existing?.startedAt ? now.getTime() - existing.startedAt.getTime() : undefined;
  const metadata = mergeMetadata(existing?.metadata, {
    ...args.contextPatch,
    finishedAt: now.toISOString(),
    durationMs,
  });

  await prisma.$transaction([
    prisma.modelVersion.update({
      where: { id: args.modelVersionId },
      data: {
        // Re-queued for the optimize stage (worker flips to OPTIMIZING → READY).
        status: 'QUEUED',
        processedKey: args.processedKey,
        conversionProvider: args.provider,
        conversionFinishedAt: now,
        errorMessage: null,
        metadata: (args.runResult ?? undefined) as never,
      },
    }),
    prisma.processingJob.update({
      where: { id: args.processingJobId },
      data: {
        status: 'COMPLETED',
        finishedAt: now,
        result: (args.runResult ?? undefined) as never,
        metadata: metadata as never,
        logsKey: args.logsKey ?? null,
        errorMessage: null,
      },
    }),
  ]);
  await recordProcessingEvent(prisma, {
    processingJobId: args.processingJobId,
    modelVersionId: args.modelVersionId,
    eventType: 'conversion_completed',
    workerName: 'max-converter-worker',
    queueName: 'max-conversion',
    step: 'conversion',
    status: 'COMPLETED',
    durationMs,
  });
}

export async function markFailed(
  prisma: PrismaClient,
  args: {
    modelVersionId: string;
    processingJobId: string;
    message: string;
    contextPatch?: Partial<AttemptContext>;
    logsKey?: string | null;
  },
): Promise<void> {
  const now = new Date();
  const existing = await prisma.processingJob.findUnique({
    where: { id: args.processingJobId },
    select: { metadata: true, startedAt: true },
  });
  const durationMs =
    existing?.startedAt ? now.getTime() - existing.startedAt.getTime() : undefined;
  const metadata = mergeMetadata(existing?.metadata, {
    ...args.contextPatch,
    finishedAt: now.toISOString(),
    durationMs,
  });

  await prisma.$transaction([
    prisma.modelVersion.update({
      where: { id: args.modelVersionId },
      data: {
        status: 'FAILED',
        errorMessage: args.message,
        conversionFinishedAt: now,
      },
    }),
    prisma.processingJob.update({
      where: { id: args.processingJobId },
      data: {
        status: 'FAILED',
        finishedAt: now,
        errorMessage: args.message,
        metadata: metadata as never,
        logsKey: args.logsKey ?? null,
      },
    }),
  ]);
  await recordProcessingEvent(prisma, {
    processingJobId: args.processingJobId,
    modelVersionId: args.modelVersionId,
    eventType: 'conversion_failed',
    workerName: 'max-converter-worker',
    queueName: 'max-conversion',
    step: 'conversion',
    status: 'FAILED',
    durationMs,
    errorMessage: args.message,
  });
}
