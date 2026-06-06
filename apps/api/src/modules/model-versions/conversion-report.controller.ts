import { Controller, Get, NotFoundException, Param, UseGuards } from '@nestjs/common';
import type {
  ArchiveDiagnosticsDto,
  ConversionAttemptMetadataDto,
  ConversionReportDto,
  EmbeddingAttemptDto,
  MaterialNormalizationDto,
  SplitExportDto,
  TextureDiagnosticsDto,
  TextureRelinkDto,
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
        // Fetch every attempt (newest first). The conversion diagnostics live on
        // the MAX_CONVERSION job; a converted MAX/MAX_ARCHIVE always has a later
        // MODEL_PROCESSING job that carries none, so we must NOT just take the
        // most recent row — selectConversionJob picks the right one.
        processingJobs: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!mv) throw new NotFoundException('Model version not found');

    const job = selectConversionJob(mv.processingJobs);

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

/**
 * Pick the ProcessingJob whose metadata holds the conversion diagnostics
 * (mode, command, textureDiagnostics, archive, splitExport, materialNormalization).
 *
 * For converted formats (MAX / MAX_ARCHIVE) those live on the **MAX_CONVERSION**
 * job; the converter then enqueues a separate MODEL_PROCESSING job (optimize →
 * scene package) that carries NONE of them. Since MODEL_PROCESSING is created
 * last, a naive "latest job" pick returns the empty one and the dashboard's
 * Conversion Report shows null archive/texture/split blocks. For native
 * GLB/GLTF there is no MAX_CONVERSION job, so we fall back to the latest.
 *
 * `jobs` MUST be ordered newest-first.
 */
export function selectConversionJob<T extends { type: string }>(
  jobs: readonly T[],
): T | null {
  return jobs.find((j) => j.type === 'MAX_CONVERSION') ?? jobs[0] ?? null;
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
    archive: pickArchive(m.archive),
    materialNormalization: pickMaterialNormalization(m.materialNormalization),
    splitExport: pickSplitExport(m.splitExport),
    notes: pickNotes(),
    startedAt: pickString('startedAt'),
    finishedAt: pickString('finishedAt'),
    durationMs: pickNumber('durationMs') ?? fallbackDurationMs,
  };
}

/**
 * Strict-ish reader for `metadata.archive` (only present on MAX_ARCHIVE
 * conversions). The worker has sanitized the basenames and never writes
 * absolute paths into the archive block — we re-validate anyway in case
 * a Prisma row gets hand-edited.
 */
export function pickArchive(raw: unknown): ArchiveDiagnosticsDto | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const intOr = (k: string, fb: number): number =>
    typeof r[k] === 'number' && Number.isFinite(r[k] as number) ? (r[k] as number) : fb;
  return {
    archiveFileCount: intOr('archiveFileCount', 0),
    archiveCompressedBytes: intOr('archiveCompressedBytes', 0),
    archiveUncompressedBytes: intOr('archiveUncompressedBytes', 0),
    maxFileBasename:
      typeof r.maxFileBasename === 'string' ? r.maxFileBasename.slice(0, 260) : '',
    textureCandidateCount: intOr('textureCandidateCount', 0),
    assetSearchRootCount: intOr('assetSearchRootCount', 0),
    rejectedEntries: intOr('rejectedEntries', 0),
  };
}

export function pickMaterialNormalization(
  raw: unknown,
): MaterialNormalizationDto | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    normalizedMaterialCount:
      typeof r.normalizedMaterialCount === 'number' && r.normalizedMaterialCount >= 0
        ? r.normalizedMaterialCount
        : 0,
    normalizedMaterialClasses: Array.isArray(r.normalizedMaterialClasses)
      ? r.normalizedMaterialClasses
          .filter((s): s is string => typeof s === 'string' && s.length > 0)
          .slice(0, 50)
      : [],
    fallbackMaterialRisk:
      typeof r.fallbackMaterialRisk === 'string' && r.fallbackMaterialRisk.length > 0
        ? r.fallbackMaterialRisk
        : 'unknown',
  };
}

export function pickSplitExport(raw: unknown): SplitExportDto | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const intArrayOr = (k: string): number[] => {
    const v = r[k];
    if (!Array.isArray(v)) return [];
    return v
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
      .slice(0, 5000);
  };
  const partBasenames = Array.isArray(r.partBasenames)
    ? r.partBasenames
        .filter((s): s is string => typeof s === 'string' && s.length > 0)
        .slice(0, 5000)
    : [];
  const mergeStatus = (() => {
    const v = r.mergeStatus;
    if (v === 'not-applicable' || v === 'pending' || v === 'merged' || v === 'failed') return v;
    return 'not-applicable' as const;
  })();
  return {
    splitStrategy: typeof r.splitStrategy === 'string' ? r.splitStrategy : 'off',
    splitBatchNodes:
      typeof r.splitBatchNodes === 'number' && r.splitBatchNodes > 0 ? r.splitBatchNodes : 2000,
    partsCount: partBasenames.length,
    partBasenames,
    partOutputSizes: intArrayOr('partOutputSizes'),
    partDurations: intArrayOr('partDurations'),
    totalOutputSize:
      typeof r.totalOutputSize === 'number' && r.totalOutputSize >= 0 ? r.totalOutputSize : 0,
    mergeStatus,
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
    relink: pickRelink(r.relink),
  };
}

/**
 * Read the asset-relink block. Two accepted shapes: a `relink` sub-object
 * (current) or sibling fields at the texture-diagnostics root (older).
 * Returns null only when there are zero relink signals at all — that's
 * what the dashboard renders as "relink stage did not run".
 */
export function pickRelink(raw: unknown): TextureRelinkDto | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const num = (k: string): number =>
    typeof r[k] === 'number' && Number.isFinite(r[k] as number) && (r[k] as number) >= 0
      ? (r[k] as number)
      : 0;
  const basenames = Array.isArray(r.relinkedTextureBasenames)
    ? r.relinkedTextureBasenames
        .filter((s): s is string => typeof s === 'string' && s.length > 0)
        .slice(0, 200)
    : [];
  return {
    missingTextureCountBeforeRelink: num('missingTextureCountBeforeRelink'),
    relinkedTextureCount: num('relinkedTextureCount'),
    missingTextureCountAfterRelink: num('missingTextureCountAfterRelink'),
    relinkedTextureBasenames: basenames,
    assetSearchRootCount: num('assetSearchRootCount'),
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
