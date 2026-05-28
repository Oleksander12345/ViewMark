import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import type {
  ConversionAttemptMetadataDto,
  ConversionReportDto,
} from '@viewmark/contracts';
import type {
  ConversionProvider,
  ModelSourceFormat,
  ModelVersionStatus,
  ProcessingJobStatus,
  ProcessingJobType,
} from '@viewmark/shared';

import { PrismaService } from '../prisma/prisma.service';

/**
 * Dashboard-only endpoint that gathers everything a designer or operator
 * needs to triage a conversion, in one round-trip. Mounted separately from
 * the public model-versions controller because some fields here
 * (tempDir, command, scriptPath) must never leak into a viewer payload.
 */
@Controller('model-versions')
export class ConversionReportController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(':modelVersionId/conversion-report')
  async report(@Param('modelVersionId') modelVersionId: string): Promise<ConversionReportDto> {
    const mv = await this.prisma.modelVersion.findUnique({
      where: { id: modelVersionId },
      include: {
        // Pick the latest job — re-runs append rows, and the operator usually
        // wants to see "what happened on the most recent attempt".
        processingJobs: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (!mv) throw new NotFoundException('Model version not found');

    const job = mv.processingJobs[0];

    const startedMs = mv.conversionStartedAt?.getTime();
    const finishedMs = mv.conversionFinishedAt?.getTime();
    const durationFromVersion =
      startedMs && finishedMs && finishedMs >= startedMs ? finishedMs - startedMs : null;

    const attempt: ConversionAttemptMetadataDto | null = job
      ? toAttempt(job.metadata, durationFromVersion)
      : null;

    return {
      modelVersionId: mv.id,
      sourceFormat: mv.sourceFormat as ModelSourceFormat,
      status: mv.status as ModelVersionStatus,
      conversionProvider: (mv.conversionProvider ?? null) as ConversionProvider | null,
      conversionStartedAt: mv.conversionStartedAt?.toISOString() ?? null,
      conversionFinishedAt: mv.conversionFinishedAt?.toISOString() ?? null,
      durationMs: attempt?.durationMs ?? durationFromVersion,
      originalFileName: mv.originalFileName,
      originalSize: mv.originalSize,
      errorMessage: mv.errorMessage,
      hasLogs: Boolean(job?.logsKey),
      logsKey: job?.logsKey ?? null,
      job: job
        ? {
            id: job.id,
            type: job.type as ProcessingJobType,
            status: job.status as ProcessingJobStatus,
            attempts: job.attempts,
            createdAt: job.createdAt.toISOString(),
          }
        : null,
      attempt,
    };
  }
}

function toAttempt(
  raw: unknown,
  fallbackDurationMs: number | null,
): ConversionAttemptMetadataDto {
  const m =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const pickString = (k: string): string | null =>
    typeof m[k] === 'string' && (m[k] as string).length > 0 ? (m[k] as string) : null;
  const pickNumber = (k: string): number | null =>
    typeof m[k] === 'number' && Number.isFinite(m[k] as number) ? (m[k] as number) : null;
  const pickNotes = (): Record<string, unknown> | null =>
    m.notes && typeof m.notes === 'object' && !Array.isArray(m.notes)
      ? (m.notes as Record<string, unknown>)
      : null;

  return {
    mode: pickString('mode'),
    platform: pickString('platform'),
    inputFileSize: pickNumber('inputFileSize'),
    outputFileSize: pickNumber('outputFileSize'),
    scriptPath: pickString('scriptPath'),
    tempDir: pickString('tempDir'),
    command: pickString('command'),
    notes: pickNotes(),
    startedAt: pickString('startedAt'),
    finishedAt: pickString('finishedAt'),
    durationMs: pickNumber('durationMs') ?? fallbackDurationMs,
  };
}
