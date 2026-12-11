import type { Prisma, PrismaClient } from '@prisma/client';
import { processingDatabaseScope } from './processing-context';

export type ProcessingLifecycleEventInput = {
  processingJobId?: string | null;
  modelVersionId: string;
  projectId?: string | null;
  eventType: string;
  workerName?: string | null;
  queueName?: string | null;
  bullmqJobId?: string | null;
  step?: string | null;
  attempt?: number | null;
  status?: string | null;
  durationMs?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  metadata?: Prisma.InputJsonValue | null;
};

export async function recordProcessingEvent(
  prisma: PrismaClient,
  input: ProcessingLifecycleEventInput,
): Promise<void> {
  if (!('processingJobEvent' in prisma)) return;
  const scope = processingDatabaseScope.getStore();
  const started = performance.now();
  let failed = true;
  const existingMetadata = input.metadata ?? undefined;
  const metadata =
    scope &&
    (existingMetadata === undefined ||
      (typeof existingMetadata === 'object' &&
        !Array.isArray(existingMetadata) &&
        !('toJSON' in existingMetadata)))
      ? { ...existingMetadata, ...scope.context }
      : existingMetadata;
  try {
    await prisma.processingJobEvent.create({
      data: {
        processingJobId: input.processingJobId ?? null,
        modelVersionId: input.modelVersionId,
        projectId: input.projectId ?? null,
        eventType: input.eventType,
        workerName: input.workerName ?? null,
        queueName: input.queueName ?? null,
        bullmqJobId: input.bullmqJobId ?? null,
        step: input.step ?? null,
        attempt: input.attempt ?? null,
        status: input.status ?? null,
        durationMs: input.durationMs ?? null,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage?.slice(0, 1000) ?? null,
        metadata,
      },
    });
    failed = false;
  } catch {
    // Lifecycle events are an audit supplement. Never break processing state
    // transitions if the event write itself fails.
  } finally {
    scope?.observe(
      'db.processing_event.create',
      {
        ...scope.context,
        lifecycle_event: input.eventType,
        outcome: failed ? 'failed' : 'success',
        duration_ms: performance.now() - started,
      },
      failed,
    );
  }
}
