'use client';

import type { SceneAnalysisResponseDto, SceneIssueDto } from '@viewmark/contracts';
import { useState } from 'react';

import { api } from '@/lib/api';
import {
  deriveAiSummaryUiState,
  type AiSummaryDetails,
  type AiSummaryUiState,
} from '@/lib/intelligence';

type Props = {
  modelVersionId: string | null;
  issues: SceneIssueDto[];
  sceneAnalysis: SceneAnalysisResponseDto | null;
  onRegenerated: () => Promise<void>;
};

/**
 * AI Review Summary — the dashboard's premium card.
 *
 * Distinct violet accent + soft glow + slightly larger typography make
 * this read as "the AI piece" without leaning on emoji or marketing
 * copy. State machine lives in `lib/intelligence.ts` so the Overview
 * chip and this card never disagree.
 */
export function AiSummaryCard({ modelVersionId, issues, sceneAnalysis, onRegenerated }: Props) {
  const state = deriveAiSummaryUiState(issues, sceneAnalysis);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{
    tone: 'success' | 'warn' | 'error';
    message: string;
  } | null>(null);

  async function regenerate() {
    if (!modelVersionId || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const { status, body, raw } = await api.regenerateAiSummary(modelVersionId);
      if (status === 200 && body?.status === 'persisted') {
        setNotice({
          tone: 'success',
          message: `AI summary regenerated (${body.model}, prompt v${body.promptVersion}).`,
        });
      } else if (status === 503 && body?.status === 'skipped') {
        setNotice({
          tone: 'warn',
          message: `AI summary is offline: ${body.reason}. Set ANTHROPIC_API_KEY (and unset AI_SUMMARY_DISABLED) to enable.`,
        });
      } else if (status === 502 && body?.status === 'failed') {
        setNotice({
          tone: 'error',
          message: `AI summary failed: ${body.error}. The previous summary (if any) is preserved.`,
        });
      } else if (status === 409) {
        setNotice({
          tone: 'warn',
          message:
            'Scene analysis has not run for this version yet. Try again once processing finishes.',
        });
      } else {
        setNotice({
          tone: 'error',
          message: `AI summary failed (HTTP ${status}): ${raw || 'unknown error'}`,
        });
      }
      await onRegenerated();
    } catch (err) {
      setNotice({
        tone: 'error',
        message: err instanceof Error ? err.message : 'AI summary network error',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="AI review summary"
      className="relative overflow-hidden rounded-card border border-accent-500/25 bg-gradient-to-br from-accent-700/15 via-ink-900/70 to-ink-900/90 p-5 shadow-elevated ring-1 ring-inset ring-accent-400/10"
    >
      {/* Decorative accent glow — purely visual, sits behind content. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-accent-500/15 blur-3xl"
      />

      <div className="relative">
        <Header
          state={state}
          busy={busy}
          canRegenerate={Boolean(modelVersionId)}
          onRegenerate={regenerate}
        />

        {notice ? <Notice tone={notice.tone}>{notice.message}</Notice> : null}

        <div className="mt-5">
          {state.kind === 'generated' ? (
            <SummaryBody details={state.details} />
          ) : state.kind === 'failed' ? (
            <FailedBody state={state} />
          ) : state.kind === 'not_generated' ? (
            <EmptyState
              title="No AI review yet."
              body="Click Generate to produce a designer-focused summary, recommendations, and risk areas from the deterministic scene analysis."
            />
          ) : (
            <EmptyState
              title="Waiting on scene analysis."
              body="The AI review runs after the deterministic scene analyzer has produced a snapshot. Upload a model — this card lights up automatically."
            />
          )}
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function Header({
  state,
  busy,
  canRegenerate,
  onRegenerate,
}: {
  state: AiSummaryUiState;
  busy: boolean;
  canRegenerate: boolean;
  onRegenerate: () => void;
}) {
  const isGenerated = state.kind === 'generated';
  const hasPrevious = state.kind === 'failed' && state.previous != null;
  const enabled =
    canRegenerate &&
    (state.kind === 'generated' || state.kind === 'failed' || state.kind === 'not_generated');
  const label = isGenerated || hasPrevious ? 'Regenerate' : 'Generate AI summary';

  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md bg-accent-500/25 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-accent-50 ring-1 ring-accent-400/40">
            AI
          </span>
          <h2 className="text-xl font-semibold tracking-tight text-white">AI Review Summary</h2>
          {isGenerated && state.details.priority ? (
            <PriorityChip priority={state.details.priority} />
          ) : null}
        </div>
        <p className="mt-1 max-w-xl text-sm text-ink-200/65">
          A designer-focused review of the scene, with practical next steps and a short note you can
          paste into a client email. Generated from the deterministic scene analysis — never a
          verdict.
        </p>
      </div>

      <button
        type="button"
        onClick={onRegenerate}
        disabled={!enabled || busy}
        className="vm-btn-ai"
      >
        {busy ? (
          <>
            <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-300" />
            Generating…
          </>
        ) : (
          <>
            <span aria-hidden>✦</span>
            {label}
          </>
        )}
      </button>
    </div>
  );
}

function SummaryBody({ details }: { details: AiSummaryDetails }) {
  return (
    <div className="space-y-5 text-sm text-ink-100/90">
      <p className="text-[15px] leading-relaxed text-white/95">{details.issue.description}</p>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {details.recommendations.length > 0 ? (
          <Panel title="Recommendations" tone="ready">
            <ul className="space-y-2">
              {details.recommendations.map((item, i) => (
                <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-ink-100/95">
                  <span
                    aria-hidden
                    className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-status-ready-400"
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}

        {details.riskAreas.length > 0 ? (
          <Panel title="Risk areas to double-check" tone="warning">
            <ul className="space-y-2">
              {details.riskAreas.map((item, i) => (
                <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-ink-100/95">
                  <span
                    aria-hidden
                    className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-status-processing-400"
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
      </div>

      {details.clientFriendlySummary ? (
        <div className="rounded-md border border-white/10 bg-black/30 px-4 py-3 ring-1 ring-inset ring-white/5">
          <div className="vm-label">For the client</div>
          <p className="mt-1 text-[13px] italic leading-relaxed text-ink-100/95">
            “{details.clientFriendlySummary}”
          </p>
        </div>
      ) : null}

      <OperatorDetails details={details} />
    </div>
  );
}

function Panel({
  title,
  tone,
  children,
}: {
  title: string;
  tone: 'ready' | 'warning';
  children: React.ReactNode;
}) {
  const ring =
    tone === 'ready'
      ? 'ring-status-ready-500/15 bg-status-ready-900/10'
      : 'ring-status-processing-500/15 bg-status-processing-900/10';
  return (
    <div className={`rounded-md border border-white/5 px-4 py-3 ring-1 ring-inset ${ring}`}>
      <div className="vm-label">{title}</div>
      <div className="mt-2.5">{children}</div>
    </div>
  );
}

const PRIORITY_STYLES = {
  low: 'bg-status-ready-900/40 text-status-ready-300 ring-status-ready-500/30',
  medium: 'bg-status-processing-900/40 text-status-processing-300 ring-status-processing-500/30',
  high: 'bg-severity-critical-900/40 text-severity-critical-300 ring-severity-critical-500/40',
} as const;

function PriorityChip({ priority }: { priority: 'low' | 'medium' | 'high' }) {
  return (
    <span
      className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ${PRIORITY_STYLES[priority]}`}
    >
      Priority: {priority}
    </span>
  );
}

function FailedBody({ state }: { state: Extract<AiSummaryUiState, { kind: 'failed' }> }) {
  return (
    <div className="space-y-4">
      <div className="rounded-md border border-severity-critical-500/30 bg-severity-critical-900/30 px-4 py-3 text-sm text-severity-critical-50">
        <div className="font-medium">Last regeneration failed</div>
        <p className="mt-1 text-xs text-severity-critical-50/85">{state.error.message}</p>
        <p className="mt-1 vm-label">
          {new Date(state.error.generatedAt).toLocaleString()}
          {state.error.model ? ` · ${state.error.model}` : ''}
        </p>
      </div>
      {state.previous ? (
        <div>
          <div className="vm-label">Showing previous summary (preserved on failure)</div>
          <div className="mt-2">
            <SummaryBody details={state.previous} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-md border border-dashed border-accent-500/20 bg-black/20 px-5 py-8 text-center">
      <p className="text-sm font-medium text-ink-50">{title}</p>
      <p className="mx-auto mt-1.5 max-w-md text-xs text-ink-200/65">{body}</p>
    </div>
  );
}

function Notice({
  tone,
  children,
}: {
  tone: 'success' | 'warn' | 'error';
  children: React.ReactNode;
}) {
  const cls =
    tone === 'success'
      ? 'border-status-ready-500/30 bg-status-ready-900/30 text-status-ready-100'
      : tone === 'warn'
        ? 'border-status-processing-500/30 bg-status-processing-900/30 text-status-processing-300'
        : 'border-severity-critical-500/30 bg-severity-critical-900/30 text-severity-critical-50';
  return <p className={`mt-3 rounded-md border px-3 py-2 text-xs ${cls}`}>{children}</p>;
}

/** Dev/operator-only run metadata. Plain `<details>` so it stays out of the way. */
function OperatorDetails({ details }: { details: AiSummaryDetails }) {
  if (!details.model && !details.provider && !details.promptVersion && !details.generatedAt) {
    return null;
  }
  return (
    <details className="group rounded-md border border-white/5 bg-black/20 px-3 py-2 text-[11px]">
      <summary className="cursor-pointer select-none text-ink-200/55 group-open:text-ink-200/80">
        Run details
      </summary>
      <dl className="mt-2 grid grid-cols-[120px_1fr] gap-y-1 text-ink-200/85">
        {details.model ? <Row label="Model" value={details.model} mono /> : null}
        {details.provider ? <Row label="Provider" value={details.provider} /> : null}
        {details.promptVersion != null ? (
          <Row label="Prompt version" value={`v${details.promptVersion}`} />
        ) : null}
        {details.generatedAt ? (
          <Row label="Generated" value={new Date(details.generatedAt).toLocaleString()} />
        ) : null}
      </dl>
    </details>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="contents">
      <dt className="text-ink-200/45">{label}</dt>
      <dd className={mono ? 'font-mono text-ink-100/90' : 'text-ink-100/90'}>{value}</dd>
    </div>
  );
}
