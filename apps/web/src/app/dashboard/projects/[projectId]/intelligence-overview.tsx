'use client';

import type {
  ModelVersionDto,
  ProjectDto,
  SceneAnalysisResponseDto,
  SceneIssueDto,
} from '@viewmark/contracts';

import {
  deriveAiSummaryUiState,
  deriveConversionStatus,
  deriveSceneHealth,
  deriveShareReadiness,
  summarizeIssues,
} from '@/lib/intelligence';

type Props = {
  project: ProjectDto;
  activeVersion: ModelVersionDto | null;
  sceneAnalysis: SceneAnalysisResponseDto | null;
  issues: SceneIssueDto[];
};

/**
 * The single-glance "where am I?" card a designer sees after upload.
 *
 * Five chips, in the order they matter for a review:
 *   Conversion  →  Scene Health  →  Issues  →  AI  →  Client Review Link
 *
 * Nothing here is hidden behind a disclosure — failures get a red chip
 * with the reason so a broken conversion can't slip past.
 */
export function IntelligenceOverview({ project, activeVersion, sceneAnalysis, issues }: Props) {
  const conversion = deriveConversionStatus(activeVersion);
  const sceneHealth = deriveSceneHealth(sceneAnalysis);
  const counts = summarizeIssues(issues);
  const ai = deriveAiSummaryUiState(issues, sceneAnalysis);
  const share = deriveShareReadiness(project, activeVersion);

  return (
    <section
      aria-label="Intelligence overview"
      className="rounded-md border border-ink-700 bg-ink-900/50 p-5"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-medium">Intelligence overview</h2>
        <span className="text-[11px] uppercase tracking-wide text-ink-200/45">
          live status
        </span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Chip label="Conversion" tone={conversionTone(conversion.kind)}>
          {chipText(conversion)}
        </Chip>

        <Chip label="Scene Health" tone={healthTone(sceneHealth)}>
          {healthLabel(sceneHealth)}
        </Chip>

        <Chip label="Design QA" tone={countsTone(counts)}>
          <span className="text-red-200">{counts.bySeverity.CRITICAL}</span>
          <span className="px-1 text-ink-200/30">/</span>
          <span className="text-amber-200">{counts.bySeverity.WARNING}</span>
          <span className="px-1 text-ink-200/30">/</span>
          <span className="text-blue-200">{counts.bySeverity.INFO}</span>
          <div className="mt-1 text-[10px] uppercase tracking-wide text-ink-200/45">
            critical / warning / info
          </div>
        </Chip>

        <Chip label="AI Review Summary" tone={aiTone(ai.kind)}>
          {aiLabel(ai.kind)}
        </Chip>

        <Chip label="Client Review Link" tone={share.ready ? 'ok' : 'muted'}>
          {share.ready ? 'Ready to share' : shareReasonLabel(share.reason)}
        </Chip>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Chip primitive — small, self-contained, no external deps.
// ---------------------------------------------------------------------------

type Tone = 'ok' | 'warn' | 'error' | 'muted' | 'info';

const TONE: Record<Tone, { ring: string; bg: string; text: string }> = {
  ok: { ring: 'ring-emerald-400/30', bg: 'bg-emerald-500/[0.06]', text: 'text-emerald-100' },
  warn: { ring: 'ring-amber-400/30', bg: 'bg-amber-500/[0.06]', text: 'text-amber-100' },
  error: { ring: 'ring-red-400/30', bg: 'bg-red-500/[0.06]', text: 'text-red-100' },
  muted: { ring: 'ring-ink-700', bg: 'bg-ink-800/40', text: 'text-ink-200/70' },
  info: { ring: 'ring-violet-400/30', bg: 'bg-violet-500/[0.06]', text: 'text-violet-100' },
};

function Chip({
  label,
  tone,
  children,
}: {
  label: string;
  tone: Tone;
  children: React.ReactNode;
}) {
  const t = TONE[tone];
  return (
    <div className={`rounded-md ring-1 ${t.ring} ${t.bg} px-3 py-2.5`}>
      <div className="text-[10px] uppercase tracking-wide text-ink-200/55">{label}</div>
      <div className={`mt-1 text-sm font-medium leading-snug ${t.text}`}>{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Labels and tone mapping
// ---------------------------------------------------------------------------

function conversionTone(kind: ReturnType<typeof deriveConversionStatus>['kind']): Tone {
  switch (kind) {
    case 'ready':
      return 'ok';
    case 'failed':
      return 'error';
    case 'processing':
      return 'warn';
    default:
      return 'muted';
  }
}

function chipText(c: ReturnType<typeof deriveConversionStatus>): React.ReactNode {
  if (c.kind === 'ready') {
    return (
      <>
        Ready
        {c.provider ? (
          <div className="mt-0.5 text-[10px] uppercase tracking-wide text-ink-200/45">
            via {c.provider.toLowerCase().replace(/_/g, ' ')}
          </div>
        ) : null}
      </>
    );
  }
  if (c.kind === 'failed') {
    return (
      <>
        Failed
        <div className="mt-0.5 line-clamp-2 text-[11px] font-normal text-red-100/80">
          {c.message}
        </div>
      </>
    );
  }
  if (c.kind === 'processing') return c.label;
  return 'No model uploaded';
}

function healthTone(h: ReturnType<typeof deriveSceneHealth>): Tone {
  if (h === 'good') return 'ok';
  if (h === 'medium') return 'warn';
  if (h === 'heavy') return 'error';
  return 'muted';
}

function healthLabel(h: ReturnType<typeof deriveSceneHealth>): string {
  if (h === 'good') return 'Good';
  if (h === 'medium') return 'Medium';
  if (h === 'heavy') return 'Heavy';
  return 'Not analyzed yet';
}

function countsTone(c: ReturnType<typeof summarizeIssues>): Tone {
  if (c.total === 0) return 'muted';
  if (c.bySeverity.CRITICAL > 0) return 'error';
  if (c.bySeverity.WARNING > 0) return 'warn';
  return 'info';
}

function aiTone(k: ReturnType<typeof deriveAiSummaryUiState>['kind']): Tone {
  if (k === 'generated') return 'info';
  if (k === 'failed') return 'error';
  return 'muted';
}

function aiLabel(k: ReturnType<typeof deriveAiSummaryUiState>['kind']): string {
  switch (k) {
    case 'generated':
      return 'Generated';
    case 'failed':
      return 'Last attempt failed';
    case 'awaiting_analysis':
      return 'Waiting on scene analysis';
    case 'not_generated':
      return 'Not generated yet';
  }
}

function shareReasonLabel(
  r: Exclude<ReturnType<typeof deriveShareReadiness>, { ready: true }>['reason'],
): string {
  if (r === 'no-active-version') return 'No active model';
  if (r === 'conversion-failed') return 'Blocked by failed conversion';
  return 'Available when ready';
}
