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
 * Intelligence Overview — the dashboard's control center. One glance,
 * five questions answered:
 *
 *   Conversion → Scene Health → Design QA → AI → Client Review Link
 *
 * Each chip uses the visual tokens established in tailwind.config.ts —
 * `status.*` for conversion/share, `severity.*` for QA counts,
 * `accent.*` for the AI surface. Active tones are saturated; idle tones
 * are muted. No chip is hidden behind a disclosure — a failed conversion
 * is supposed to be loud.
 */
export function IntelligenceOverview({ project, activeVersion, sceneAnalysis, issues }: Props) {
  const conversion = deriveConversionStatus(activeVersion);
  const sceneHealth = deriveSceneHealth(sceneAnalysis);
  const counts = summarizeIssues(issues);
  const ai = deriveAiSummaryUiState(issues, sceneAnalysis);
  const share = deriveShareReadiness(project, activeVersion);

  return (
    <section aria-label="Intelligence overview" className="vm-card vm-card-body">
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <h2 className="vm-section-title">Intelligence overview</h2>
          <p className="vm-section-hint">
            Live status across conversion, scene QA, AI review, and the client-facing link.
          </p>
        </div>
        <span className="vm-label">Live</span>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Chip
          label="Conversion"
          tone={conversionTone(conversion.kind)}
          dot={chipDot(conversion.kind)}
        >
          {chipText(conversion)}
        </Chip>

        <Chip label="Scene Health" tone={healthTone(sceneHealth)}>
          {healthLabel(sceneHealth)}
          <div className="mt-1 text-[11px] text-ink-200/70">Rendering complexity</div>
        </Chip>

        <Chip label="Design QA" tone={countsTone(counts)}>
          <div className="flex items-baseline gap-1.5">
            <Severity n={counts.bySeverity.CRITICAL} tone="critical" />
            <span className="text-ink-200/30">/</span>
            <Severity n={counts.bySeverity.WARNING} tone="warning" />
            <span className="text-ink-200/30">/</span>
            <Severity n={counts.bySeverity.INFO} tone="info" />
          </div>
          <div className="mt-1 vm-label">critical · warning · info</div>
        </Chip>

        <Chip label="AI Review Summary" tone={aiTone(ai.kind)} dot={aiDot(ai.kind)}>
          {aiLabel(ai.kind)}
        </Chip>

        <Chip
          label="Client Review Link"
          tone={share.ready ? 'ok' : 'muted'}
          dot={share.ready ? 'ready' : 'disabled'}
        >
          {share.ready ? 'Ready to share' : shareReasonLabel(share.reason)}
        </Chip>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Chip primitive
// ---------------------------------------------------------------------------

type Tone = 'ok' | 'warn' | 'error' | 'muted' | 'ai';
type Dot = 'ready' | 'processing' | 'failed' | 'disabled';

const TONE: Record<Tone, { ring: string; bg: string; text: string }> = {
  ok: {
    ring: 'ring-status-ready-500/30',
    bg: 'bg-status-ready-900/25',
    text: 'text-status-ready-100',
  },
  warn: {
    ring: 'ring-status-processing-500/30',
    bg: 'bg-status-processing-900/25',
    text: 'text-status-processing-300',
  },
  error: {
    ring: 'ring-status-failed-500/35',
    bg: 'bg-status-failed-900/30',
    text: 'text-status-failed-300',
  },
  muted: {
    ring: 'ring-ink-700',
    bg: 'bg-ink-800/40',
    text: 'text-ink-200/75',
  },
  ai: {
    ring: 'ring-accent-500/30',
    bg: 'bg-accent-700/20',
    text: 'text-accent-100',
  },
};

const DOT: Record<Dot, string> = {
  ready: 'bg-status-ready-400',
  processing: 'bg-status-processing-400 animate-pulse',
  failed: 'bg-status-failed-400',
  disabled: 'bg-status-disabled-400',
};

function Chip({
  label,
  tone,
  dot,
  children,
}: {
  label: string;
  tone: Tone;
  dot?: Dot;
  children: React.ReactNode;
}) {
  const t = TONE[tone];
  return (
    <div
      className={`rounded-card border border-transparent px-3.5 py-3 ring-1 ring-inset ${t.ring} ${t.bg}`}
    >
      <div className="flex items-center justify-between">
        <div className="vm-label">{label}</div>
        {dot ? <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${DOT[dot]}`} /> : null}
      </div>
      <div className={`mt-1.5 text-sm font-semibold leading-snug ${t.text}`}>{children}</div>
    </div>
  );
}

function Severity({ n, tone }: { n: number; tone: 'critical' | 'warning' | 'info' }) {
  const cls =
    tone === 'critical'
      ? 'text-severity-critical-300'
      : tone === 'warning'
        ? 'text-severity-warning-300'
        : 'text-severity-info-300';
  return (
    <span className={`font-semibold tabular-nums ${n === 0 ? 'opacity-40' : ''} ${cls}`}>{n}</span>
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

function chipDot(kind: ReturnType<typeof deriveConversionStatus>['kind']): Dot | undefined {
  if (kind === 'ready') return 'ready';
  if (kind === 'processing') return 'processing';
  if (kind === 'failed') return 'failed';
  if (kind === 'idle') return 'disabled';
  return undefined;
}

function chipText(c: ReturnType<typeof deriveConversionStatus>): React.ReactNode {
  if (c.kind === 'ready') {
    return (
      <>
        Ready
        {c.provider ? (
          <div className="mt-0.5 text-[10px] font-normal uppercase tracking-wide text-ink-200/55">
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
        <div className="mt-0.5 line-clamp-2 text-[11px] font-normal text-status-failed-300/85">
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
  return 'muted';
}

function aiTone(k: ReturnType<typeof deriveAiSummaryUiState>['kind']): Tone {
  if (k === 'generated') return 'ai';
  if (k === 'failed') return 'error';
  return 'muted';
}

function aiDot(k: ReturnType<typeof deriveAiSummaryUiState>['kind']): Dot | undefined {
  if (k === 'failed') return 'failed';
  if (k === 'generated') return 'ready';
  return 'disabled';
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
