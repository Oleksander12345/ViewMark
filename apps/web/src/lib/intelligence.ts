import type { ModelVersionDto, SceneAnalysisResponseDto, SceneIssueDto } from '@viewmark/contracts';
import type {
  ModelVersionStatus,
  SceneIssueSeverity,
  SceneIssueSource,
  SceneIssueStatus,
} from '@viewmark/shared';

/**
 * Pure (testable) helpers that power the dashboard's "Intelligence Overview"
 * card, the AI Summary card, and the Issues filter. Components consume these
 * — no fetching, no React.
 *
 * Why a single module: the same data is interpreted in four different
 * places (overview chips, AI card CTA, issues counts, viewer HUD). Putting
 * the rules here keeps them in lock-step so the dashboard and the viewer
 * never disagree about "is AI generated" or "is share link ready".
 */

export type ConversionStatus =
  | { kind: 'idle' }
  | { kind: 'processing'; label: string }
  | { kind: 'ready'; provider: string | null }
  | { kind: 'failed'; message: string };

const PROCESSING_LABELS: Partial<Record<ModelVersionStatus, string>> = {
  UPLOADING: 'Uploading',
  QUEUED: 'Queued',
  CONVERTING: 'Converting .max',
  OPTIMIZING: 'Optimizing',
};

export function deriveConversionStatus(mv: ModelVersionDto | null): ConversionStatus {
  if (!mv) return { kind: 'idle' };
  if (mv.status === 'READY') return { kind: 'ready', provider: mv.conversionProvider ?? null };
  if (mv.status === 'FAILED') {
    return { kind: 'failed', message: mv.errorMessage ?? 'Conversion failed' };
  }
  return { kind: 'processing', label: PROCESSING_LABELS[mv.status] ?? mv.status };
}

export type SceneHealth = 'good' | 'medium' | 'heavy' | 'unknown';

export function deriveSceneHealth(sceneAnalysis: SceneAnalysisResponseDto | null): SceneHealth {
  return sceneAnalysis?.sceneAnalysis?.summary.performance ?? 'unknown';
}

export type IssueCounts = {
  total: number;
  open: number;
  ignored: number;
  resolved: number;
  bySeverity: Record<SceneIssueSeverity, number>;
  bySource: Record<SceneIssueSource, number>;
  /** Open count excluding the AI summary issue (which is rendered separately). */
  openExcludingAi: number;
};

export function summarizeIssues(issues: SceneIssueDto[]): IssueCounts {
  const counts: IssueCounts = {
    total: issues.length,
    open: 0,
    ignored: 0,
    resolved: 0,
    bySeverity: { INFO: 0, WARNING: 0, CRITICAL: 0 },
    bySource: { RULE: 0, AI: 0, MANUAL: 0 },
    openExcludingAi: 0,
  };
  for (const i of issues) {
    if (i.status === 'OPEN') counts.open += 1;
    if (i.status === 'IGNORED') counts.ignored += 1;
    if (i.status === 'RESOLVED') counts.resolved += 1;
    counts.bySeverity[i.severity] += 1;
    counts.bySource[i.source] += 1;
    if (i.status === 'OPEN' && !isAiSummary(i)) counts.openExcludingAi += 1;
  }
  return counts;
}

export type AiSummaryDetails = {
  issue: SceneIssueDto;
  priority: 'low' | 'medium' | 'high' | null;
  recommendations: string[];
  riskAreas: string[];
  clientFriendlySummary: string | null;
  /** Vendor model id ("claude-opus-4-7"). Operator-only — hide from primary copy. */
  model: string | null;
  /** Prompt version used to generate this summary. Operator-only. */
  promptVersion: number | null;
  /** Provider tag ("anthropic"). Operator-only. */
  provider: string | null;
  generatedAt: string | null;
};

export function extractAiSummary(issues: SceneIssueDto[]): AiSummaryDetails | null {
  const issue = issues.find(isAiSummary) ?? null;
  if (!issue) return null;
  const meta = (issue.metadata ?? {}) as Record<string, unknown>;
  return {
    issue,
    priority: parsePriority(meta.priority),
    recommendations: pickStringArray(meta.recommendations),
    riskAreas: pickStringArray(meta.riskAreas),
    clientFriendlySummary:
      typeof meta.clientFriendlySummary === 'string' ? meta.clientFriendlySummary : null,
    model: typeof meta.model === 'string' ? meta.model : null,
    promptVersion: typeof meta.promptVersion === 'number' ? meta.promptVersion : null,
    provider: typeof meta.provider === 'string' ? meta.provider : null,
    generatedAt: typeof meta.generatedAt === 'string' ? meta.generatedAt : null,
  };
}

export function isAiSummary(issue: SceneIssueDto): boolean {
  return issue.source === 'AI' && issue.type === 'ai.summary';
}

/**
 * Single state machine for the AI card / Overview chip. Captures the
 * dashboard's "can the designer regenerate right now?" decision.
 */
export type AiSummaryUiState =
  /** AI summary present and current. */
  | { kind: 'generated'; details: AiSummaryDetails }
  /** Last attempt threw; previous valid summary (if any) preserved on the version. */
  | {
      kind: 'failed';
      error: { message: string; generatedAt: string; model: string | null };
      previous: AiSummaryDetails | null;
    }
  /** Scene analysis not on the version yet — nothing to summarise. */
  | { kind: 'awaiting_analysis' }
  /** Scene analysis present but no AI summary written yet — designer should click "Generate". */
  | { kind: 'not_generated' };

export function deriveAiSummaryUiState(
  issues: SceneIssueDto[],
  sceneAnalysis: SceneAnalysisResponseDto | null,
): AiSummaryUiState {
  const details = extractAiSummary(issues);
  const aiError = sceneAnalysis?.aiSummaryError ?? null;

  // Failure marker takes precedence — designer needs to see the failure
  // banner whether or not an older summary is still there.
  if (aiError) return { kind: 'failed', error: aiError, previous: details };
  if (details) return { kind: 'generated', details };
  if (!sceneAnalysis?.available) return { kind: 'awaiting_analysis' };
  return { kind: 'not_generated' };
}

export type ShareReadiness =
  | { ready: true }
  | { ready: false; reason: 'no-active-version' | 'still-processing' | 'conversion-failed' };

export function deriveShareReadiness(
  project: { activeModelVersionId: string | null },
  activeVersion: ModelVersionDto | null,
): ShareReadiness {
  if (!project.activeModelVersionId || !activeVersion) {
    return { ready: false, reason: 'no-active-version' };
  }
  if (activeVersion.status === 'FAILED') return { ready: false, reason: 'conversion-failed' };
  if (activeVersion.status !== 'READY') return { ready: false, reason: 'still-processing' };
  return { ready: true };
}

// ---------------------------------------------------------------------------
// Issues filtering / grouping (Issues panel)
// ---------------------------------------------------------------------------

export type IssueStatusFilter = SceneIssueStatus | 'ALL';
export type IssueSeverityFilter = SceneIssueSeverity | 'ALL';
export type IssueSourceFilter = SceneIssueSource | 'ALL';

export type IssueFilters = {
  status: IssueStatusFilter;
  severity: IssueSeverityFilter;
  source: IssueSourceFilter;
};

export const DEFAULT_ISSUE_FILTERS: IssueFilters = {
  status: 'OPEN',
  severity: 'ALL',
  source: 'ALL',
};

export function filterIssues(issues: SceneIssueDto[], f: IssueFilters): SceneIssueDto[] {
  return issues.filter((i) => {
    if (f.status !== 'ALL' && i.status !== f.status) return false;
    if (f.severity !== 'ALL' && i.severity !== f.severity) return false;
    if (f.source !== 'ALL' && i.source !== f.source) return false;
    return true;
  });
}

export type IssueGroupKey = 'CRITICAL' | 'WARNING' | 'INFO';

export const ISSUE_GROUP_ORDER: IssueGroupKey[] = ['CRITICAL', 'WARNING', 'INFO'];

/**
 * Group issues by severity (Critical → Warning → Info). The AI summary
 * issue is **excluded** — the dashboard renders it as a dedicated card,
 * not as a row in the Issues panel.
 */
export function groupIssuesBySeverity(
  issues: SceneIssueDto[],
): Record<IssueGroupKey, SceneIssueDto[]> {
  const groups: Record<IssueGroupKey, SceneIssueDto[]> = {
    CRITICAL: [],
    WARNING: [],
    INFO: [],
  };
  for (const i of issues) {
    if (isAiSummary(i)) continue;
    groups[i.severity].push(i);
  }
  // Newest first within each severity group — keeps the most recent
  // analysis pass at the top so the designer notices fresh findings.
  for (const k of ISSUE_GROUP_ORDER) {
    groups[k].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function parsePriority(v: unknown): 'low' | 'medium' | 'high' | null {
  if (typeof v !== 'string') return null;
  const lower = v.toLowerCase();
  return lower === 'low' || lower === 'medium' || lower === 'high' ? lower : null;
}

function pickStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.length > 0);
}
