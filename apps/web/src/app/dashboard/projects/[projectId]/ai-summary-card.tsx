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
  /** Re-fetched by the parent on success/failure to pick up new metadata + clearedAiSummaryError. */
  onRegenerated: () => Promise<void>;
};

/**
 * Premium AI Review Summary card.
 *
 * Distinct from the rule-based Issues panel: this is the card a designer
 * sends to themself, the card we show to investors, the card that proves
 * the AI is doing something. It carries the violet accent everywhere AI
 * surfaces (badge, button, regenerate state).
 *
 * State derivation lives in `lib/intelligence.ts` so the Overview chip
 * and this card can never disagree about whether AI is "generated",
 * "failed", "awaiting analysis", or "not generated".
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
          message: 'Scene analysis has not run for this version yet. Try again once processing finishes.',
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
      className="overflow-hidden rounded-md border border-violet-500/25 bg-gradient-to-br from-violet-500/[0.08] to-violet-500/[0.02] p-5 ring-1 ring-inset ring-violet-400/10"
    >
      <Header
        state={state}
        busy={busy}
        canRegenerate={Boolean(modelVersionId)}
        onRegenerate={regenerate}
      />

      {notice ? (
        <p
          className={`mt-3 rounded-md border px-3 py-2 text-xs ${
            notice.tone === 'success'
              ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100'
              : notice.tone === 'warn'
                ? 'border-amber-400/30 bg-amber-500/10 text-amber-100'
                : 'border-red-400/30 bg-red-500/10 text-red-100'
          }`}
        >
          {notice.message}
        </p>
      ) : null}

      <div className="mt-4">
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
  const enabled = canRegenerate && (state.kind === 'generated' || state.kind === 'failed' || state.kind === 'not_generated');
  const label = isGenerated || hasPrevious ? 'Regenerate' : 'Generate AI summary';

  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex items-center gap-2">
          <span className="rounded bg-violet-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-violet-100 ring-1 ring-violet-400/40">
            AI
          </span>
          <h2 className="text-lg font-medium text-white">AI Review Summary</h2>
          {isGenerated && state.details.priority ? (
            <PriorityChip priority={state.details.priority} />
          ) : null}
        </div>
        <p className="mt-1 text-xs text-ink-200/60">
          A designer-focused review of the scene, with practical next steps and a
          short note you can paste into a client email. Generated from the
          deterministic scene analysis — never a verdict.
        </p>
      </div>

      <button
        type="button"
        onClick={onRegenerate}
        disabled={!enabled || busy}
        className="rounded-md border border-violet-400/40 bg-violet-500/15 px-3 py-1.5 text-xs font-medium text-violet-50 hover:bg-violet-500/25 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {busy ? 'Generating…' : label}
      </button>
    </div>
  );
}

function SummaryBody({ details }: { details: AiSummaryDetails }) {
  return (
    <div className="space-y-4 text-sm text-ink-100/90">
      <p className="text-[15px] leading-relaxed text-white/95">{details.issue.description}</p>

      {details.recommendations.length > 0 ? (
        <List title="Recommendations" items={details.recommendations} accent="emerald" />
      ) : null}

      {details.riskAreas.length > 0 ? (
        <List title="Risk areas to double-check" items={details.riskAreas} accent="amber" />
      ) : null}

      {details.clientFriendlySummary ? (
        <div className="rounded-md border border-white/10 bg-black/20 px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-wide text-ink-200/60">
            For the client
          </div>
          <p className="mt-1 text-[13px] italic text-ink-100/95">
            {details.clientFriendlySummary}
          </p>
        </div>
      ) : null}

      <OperatorDetails details={details} />
    </div>
  );
}

function List({
  title,
  items,
  accent,
}: {
  title: string;
  items: string[];
  accent: 'emerald' | 'amber';
}) {
  const dot = accent === 'emerald' ? 'bg-emerald-400' : 'bg-amber-400';
  return (
    <div>
      <div className="text-[11px] font-medium uppercase tracking-wide text-ink-200/65">
        {title}
      </div>
      <ul className="mt-2 space-y-1.5">
        {items.map((item, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className={`mt-1.5 inline-block h-1.5 w-1.5 rounded-full ${dot}`} />
            <span className="text-[13px] leading-relaxed text-ink-100/90">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const PRIORITY_STYLES = {
  low: 'bg-emerald-500/15 text-emerald-200 ring-emerald-400/40',
  medium: 'bg-amber-500/15 text-amber-100 ring-amber-400/40',
  high: 'bg-red-500/25 text-red-100 ring-red-400/50',
} as const;

function PriorityChip({ priority }: { priority: 'low' | 'medium' | 'high' }) {
  return (
    <span
      className={`rounded px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ring-1 ${PRIORITY_STYLES[priority]}`}
    >
      Priority: {priority}
    </span>
  );
}

function FailedBody({
  state,
}: {
  state: Extract<AiSummaryUiState, { kind: 'failed' }>;
}) {
  return (
    <div className="space-y-4">
      <div className="rounded-md border border-red-400/30 bg-red-500/10 px-3 py-2.5 text-sm text-red-100">
        <div className="font-medium">Last regeneration failed</div>
        <p className="mt-1 text-xs text-red-100/85">{state.error.message}</p>
        <p className="mt-1 text-[10px] uppercase tracking-wide text-red-100/55">
          {new Date(state.error.generatedAt).toLocaleString()}
          {state.error.model ? ` · ${state.error.model}` : ''}
        </p>
      </div>
      {state.previous ? (
        <div>
          <div className="text-[11px] font-medium uppercase tracking-wide text-ink-200/60">
            Showing previous summary (preserved on failure)
          </div>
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
    <div className="rounded-md border border-dashed border-ink-700 bg-ink-900/30 px-4 py-6 text-center">
      <p className="text-sm font-medium text-ink-100/95">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-xs text-ink-200/65">{body}</p>
    </div>
  );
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
        {details.model ? (
          <Row label="Model" value={details.model} mono />
        ) : null}
        {details.provider ? (
          <Row label="Provider" value={details.provider} />
        ) : null}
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
