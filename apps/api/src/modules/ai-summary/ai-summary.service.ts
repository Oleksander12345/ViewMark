import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
  ConflictException,
  BadGatewayException,
} from '@nestjs/common';
import { AI_SUMMARY_ISSUE_TYPE, runAiSummary, type AiSummaryProvider } from '@viewmark/ai-summary';
import type { AiSummaryRegenerateResponseDto } from '@viewmark/contracts';
import {
  buildPersistableAnalysis,
  readMissingTextures,
  type PersistedSceneAnalysis,
  type RuleIssueCandidate,
} from '@viewmark/scene-analyzer';

import { PrismaService } from '../prisma/prisma.service';

export const AI_SUMMARY_PROVIDER_TOKEN = 'AI_SUMMARY_PROVIDER';

/**
 * Dashboard-facing wrapper around `runAiSummary`.
 *
 * Responsibilities:
 *  - Validate that a scene analysis snapshot exists (no point summarising
 *    a model the analyzer never saw).
 *  - Surface "AI disabled" as a 503 so the dashboard can tell the
 *    designer it's an env problem rather than a real failure.
 *  - Translate the runner's discriminated result into the HTTP
 *    response shape consumed by the dashboard.
 *
 * The runner itself owns the failure-isolation contract (never throws,
 * writes `aiSummaryError`, preserves the previous valid summary on a
 * partial failure). This service just routes the result.
 */
@Injectable()
export class AiSummaryService {
  private readonly logger = new Logger(AiSummaryService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AI_SUMMARY_PROVIDER_TOKEN) private readonly provider: AiSummaryProvider,
  ) {}

  async regenerate(modelVersionId: string): Promise<AiSummaryRegenerateResponseDto> {
    const mv = await this.prisma.modelVersion.findUnique({
      where: { id: modelVersionId },
      select: {
        id: true,
        sourceFormat: true,
        conversionProvider: true,
        errorMessage: true,
        metadata: true,
      },
    });
    if (!mv) throw new NotFoundException('Model version not found');

    if (!this.provider.enabled) {
      // Surface the reason in the body so the dashboard can render a
      // helpful note ("AI is disabled because ANTHROPIC_API_KEY is unset")
      // rather than a generic "service unavailable".
      const reason = this.provider.disabledReason ?? 'disabled';
      throw new HttpException(
        { status: 'skipped', reason } satisfies AiSummaryRegenerateResponseDto,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const sceneAnalysis = parsePersistedSceneAnalysis(mv.metadata);
    if (!sceneAnalysis) {
      throw new ConflictException(
        'Scene analysis has not run for this model version yet — regenerate after it completes.',
      );
    }

    // Use only RULE-sourced OPEN issues — matches what the worker feeds the
    // AI on the first run. MANUAL designer notes are intentionally excluded
    // so the regenerate result is reproducible from durable data.
    const issues = await this.loadRuleIssues(modelVersionId);
    const missingTextures = await readMissingTextures(this.prisma, modelVersionId);

    const result = await runAiSummary({
      prisma: this.prisma,
      provider: this.provider,
      modelVersionId,
      sourceFormat: mv.sourceFormat,
      conversionProvider: mv.conversionProvider,
      conversionErrorMessage: mv.errorMessage,
      analysis: sceneAnalysis,
      issues,
      missingTextureSamples: missingTextures ?? [],
      missingTextureCount: missingTextures?.length ?? null,
      onEvent: (event) => {
        this.logger.log(
          JSON.stringify({
            tag: 'api',
            event: `ai-summary.${event.kind}`,
            modelVersionId,
            ...event,
          }),
        );
      },
    });

    if (result.ok === 'skipped') {
      // Provider was enabled when we checked above, so this is a race —
      // surface it the same way as the up-front noop check.
      throw new HttpException(
        { status: 'skipped', reason: result.reason } satisfies AiSummaryRegenerateResponseDto,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    if (result.ok === 'failed') {
      throw new BadGatewayException({
        status: 'failed',
        error: result.error,
      } satisfies AiSummaryRegenerateResponseDto);
    }

    const issue = await this.prisma.sceneIssue.findFirst({
      where: { modelVersionId, source: 'AI', type: AI_SUMMARY_ISSUE_TYPE },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!issue) {
      // Should not happen — persistAiSummary just wrote the row. If it
      // does, log and degrade rather than rejecting the dashboard call.
      this.logger.warn(`runAiSummary persisted but no ai.summary row found for ${modelVersionId}`);
    }

    return {
      status: 'persisted',
      issueId: issue?.id ?? '',
      model: this.provider.model,
      promptVersion: 1, // see AI_SUMMARY_PROMPT_VERSION — bumped via that constant
      issueCountUsed: issues.length,
      perMeshCountUsed: sceneAnalysis.perMesh.length,
    };
  }

  private async loadRuleIssues(modelVersionId: string): Promise<RuleIssueCandidate[]> {
    const rows = await this.prisma.sceneIssue.findMany({
      where: { modelVersionId, source: 'RULE', status: 'OPEN' },
    });
    return rows.map(
      (r): RuleIssueCandidate => ({
        type: r.type as RuleIssueCandidate['type'],
        severity: r.severity as RuleIssueCandidate['severity'],
        title: r.title,
        description: r.description,
        ...(r.meshName ? { meshName: r.meshName } : {}),
        ...(r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
          ? { metadata: r.metadata as Record<string, unknown> }
          : {}),
      }),
    );
  }
}

/**
 * Best-effort reader for `ModelVersion.metadata.sceneAnalysis`. Matches
 * the shape `buildPersistableAnalysis` writes — discriminators on the
 * top level are checked here, and we trust the worker for the rest.
 */
function parsePersistedSceneAnalysis(raw: unknown): PersistedSceneAnalysis | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const meta = raw as Record<string, unknown>;
  const sceneAnalysis = meta.sceneAnalysis;
  if (!sceneAnalysis || typeof sceneAnalysis !== 'object' || Array.isArray(sceneAnalysis)) {
    return null;
  }
  const obj = sceneAnalysis as Record<string, unknown>;
  if (typeof obj.version !== 'number' || obj.source !== 'scene-analyzer') return null;
  if (!obj.summary || typeof obj.summary !== 'object') return null;
  if (!Array.isArray(obj.perMesh)) return null;
  return obj as unknown as PersistedSceneAnalysis;
}

// Keep `buildPersistableAnalysis` re-exported for tests that need the full
// fixture shape; not used at runtime here.
void buildPersistableAnalysis;
