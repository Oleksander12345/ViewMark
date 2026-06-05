import { Controller, Get, NotFoundException, Param, UseGuards } from '@nestjs/common';
import type {
  ConversionAttemptMetadataDto,
  ConversionReportDto,
  EmbeddingAttemptDto,
  TextureDiagnosticsDto,
} from '@viewmark/contracts';
import type {
  ConversionProvider,
  ModelSourceFormat,
  ModelVersionStatus,
  ProcessingJobStatus,
  ProcessingJobType,
} from '@viewmark/shared';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspaceAccessService } from '../auth/workspace-access.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Dashboard-only endpoint that gathers everything a designer or operator
 * needs to triage a conversion, in one round-trip. Mounted separately from
 * the public model-versions controller because some fields here
 * (tempDir, command, scriptPath) must never leak into a viewer payload.
 */
@Controller('model-versions')
@UseGuards(AuthGuard)
export class ConversionReportController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Get(':modelVersionId/conversion-report')
  async report(@Param('modelVersionId') modelVersionId: string): Promise<ConversionReportDto> {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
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
    textureDiagnostics: pickTextureDiagnostics(m.textureDiagnostics),
    notes: pickNotes(),
    startedAt: pickString('startedAt'),
    finishedAt: pickString('finishedAt'),
    durationMs: pickNumber('durationMs') ?? fallbackDurationMs,
  };
}

/**
 * Strict-ish reader for `metadata.textureDiagnostics`. The worker has
 * already sanitized this (basenames, capped arrays, no host paths) —
 * we still re-validate so a hand-edited Prisma row can't sneak in
 * garbage. Anything off-shape returns null and the dashboard renders
 * the "no diagnostics yet" empty state.
 */
export function pickTextureDiagnostics(raw: unknown): TextureDiagnosticsDto | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const integerOr = (k: string, fallback: number): number => {
    const v = r[k];
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  const stringArrayOr = (k: string): string[] => {
    const v = r[k];
    if (!Array.isArray(v)) return [];
    return v.filter((s): s is string => typeof s === 'string' && s.length > 0).slice(0, 100);
  };
  return {
    bitmapTextureCount: integerOr('bitmapTextureCount', 0),
    existingBitmapCount: integerOr('existingBitmapCount', 0),
    missingTextureCount: integerOr('missingTextureCount', 0),
    missingTextureBasenames: stringArrayOr('missingTextureBasenames'),
    unsupportedMaterialClasses: stringArrayOr('unsupportedMaterialClasses'),
    textureEmbeddingAttempted: typeof r.textureEmbeddingAttempted === 'boolean'
      ? r.textureEmbeddingAttempted
      : false,
    textureEmbeddingMode:
      typeof r.textureEmbeddingMode === 'string' && r.textureEmbeddingMode.length > 0
        ? r.textureEmbeddingMode
        : 'unknown',
    embeddingAttempts: pickEmbeddingAttempts(r.embeddingAttempts),
  };
}

function pickEmbeddingAttempts(raw: unknown): EmbeddingAttemptDto[] {
  if (!Array.isArray(raw)) return [];
  const out: EmbeddingAttemptDto[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const label = typeof e.label === 'string' ? e.label.slice(0, 200) : null;
    if (!label) continue;
    const ok = typeof e.ok === 'boolean' ? e.ok : false;
    const detailRaw = typeof e.detail === 'string' ? e.detail.slice(0, 300) : '';
    out.push(detailRaw.length > 0 ? { label, ok, detail: detailRaw } : { label, ok });
    if (out.length >= 50) break;
  }
  return out;
}
