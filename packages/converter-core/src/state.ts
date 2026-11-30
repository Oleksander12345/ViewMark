import { recordProcessingEvent, type PrismaClient } from '@viewmark/db';
import type { ConversionProvider } from '@viewmark/shared';

/**
 * Conversion state machine shared by every converter worker. Modeled on the
 * MAX converter's battle-tested transitions so all formats behave identically
 * in the dashboard:
 *
 *   QUEUED ──markConverting──► CONVERTING (job RUNNING)
 *                                ├──markConverted──► QUEUED again (job COMPLETED,
 *                                │     version re-enters model-processing for
 *                                │     optimize → scene package → READY)
 *                                └──markFailed────► FAILED (job FAILED)
 *
 * All helpers merge a structured context record into ProcessingJob.metadata —
 * that's what an operator reads when triaging a failed conversion.
 */

export type ConversionAttemptContext = {
  /** Worker mode/toolchain tag, e.g. 'blender-headless', 'mock'. */
  mode: string;
  platform: string;
  /** ModelSourceFormat the worker received. Useful for triage. */
  sourceFormat?: string;
  inputFileSize?: number;
  outputFileSize?: number;
  tempDir?: string;
  /** CLI invocation, for debugging. Never include secrets. */
  command?: string;
  /** Free-form converter-specific diagnostics (counts/basenames only). */
  notes?: Record<string, unknown>;
  // Lifecycle timestamps (set by these helpers automatically)
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
};

function mergeMetadata(
  current: unknown,
  patch: Partial<ConversionAttemptContext> | undefined,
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
  context: ConversionAttemptContext,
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
    workerName: 'dcc-converter-worker',
    queueName: 'dcc-conversion',
    step: 'conversion',
    status: 'RUNNING',
  });
}

/**
 * Conversion succeeded, but the version is NOT ready yet: the converter hands
 * off to the model-processing queue (optimize → scene package → READY). Records
 * the processed GLB + provider, completes THIS (conversion) job, and flips the
 * version back to QUEUED for the optimize stage. Does NOT promote the active
 * version — the model-processing worker does that once the package is built.
 */
export async function markConverted(
  prisma: PrismaClient,
  args: {
    modelVersionId: string;
    processingJobId: string;
    processedKey: string;
    provider: ConversionProvider;
    runResult?: unknown;
    contextPatch?: Partial<ConversionAttemptContext>;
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
    workerName: 'dcc-converter-worker',
    queueName: 'dcc-conversion',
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
    contextPatch?: Partial<ConversionAttemptContext>;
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
    workerName: 'dcc-converter-worker',
    queueName: 'dcc-conversion',
    step: 'conversion',
    status: 'FAILED',
    durationMs,
    errorMessage: args.message,
  });
}
