'use client';

import type { SceneAnalysisResponseDto, SceneIssueDto } from '@viewmark/contracts';
import type { SceneIssueSeverity, SceneIssueStatus } from '@viewmark/shared';
import { useEffect, useState } from 'react';

import { api } from '@/lib/api';

type Props = {
  modelVersionId: string | null;
  refreshKey: unknown;
};

const SEVERITY_STYLES: Record<SceneIssueSeverity, string> = {
  INFO: 'bg-blue-500/10 text-blue-200 ring-blue-400/30',
  WARNING: 'bg-amber-500/15 text-amber-200 ring-amber-400/30',
  CRITICAL: 'bg-red-500/20 text-red-100 ring-red-400/40',
};

const STATUS_STYLES: Record<SceneIssueStatus, string> = {
  OPEN: 'text-amber-200',
  IGNORED: 'text-ink-200/45',
  RESOLVED: 'text-emerald-300',
};

export function SceneIssuesSection({ modelVersionId, refreshKey }: Props) {
  const [issues, setIssues] = useState<SceneIssueDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sceneAnalysis, setSceneAnalysis] = useState<SceneAnalysisResponseDto | null>(null);
  // AI regenerate UX state: drives the inline button/banner. Reset on
  // every modelVersion change so a previous error doesn't leak.
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNotice, setAiNotice] = useState<{
    tone: 'success' | 'warn' | 'error';
    message: string;
  } | null>(null);

  async function reloadIssues() {
    if (!modelVersionId) return;
    const rows = await api.listSceneIssues(modelVersionId);
    setIssues(rows);
  }

  useEffect(() => {
    if (!modelVersionId) {
      setIssues(null);
      setSceneAnalysis(null);
      setAiNotice(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAiNotice(null);
    Promise.all([
      api.listSceneIssues(modelVersionId),
      api.getSceneAnalysis(modelVersionId).catch(() => null),
    ])
      .then(([rows, analysis]) => {
        if (cancelled) return;
        setIssues(rows);
        setSceneAnalysis(analysis);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load issues');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modelVersionId, refreshKey]);

  async function applyAction(action: 'resolve' | 'ignore' | 'reopen', issueId: string) {
    const fn =
      action === 'resolve'
        ? api.resolveSceneIssue
        : action === 'ignore'
          ? api.ignoreSceneIssue
          : api.reopenSceneIssue;
    const updated = await fn(issueId);
    setIssues((prev) => (prev ? prev.map((i) => (i.id === updated.id ? updated : i)) : prev));
  }

  async function handleRegenerateAi() {
    if (!modelVersionId || aiBusy) return;
    setAiBusy(true);
    setAiNotice(null);
    try {
      const { status, body, raw } = await api.regenerateAiSummary(modelVersionId);
      if (status === 200 && body?.status === 'persisted') {
        setAiNotice({
          tone: 'success',
          message: `AI summary regenerated (model: ${body.model}, prompt v${body.promptVersion}).`,
        });
        await reloadIssues();
        // Pick up the freshly cleared aiSummaryError marker.
        const next = await api.getSceneAnalysis(modelVersionId).catch(() => null);
        setSceneAnalysis(next);
      } else if (status === 503 && body?.status === 'skipped') {
        setAiNotice({
          tone: 'warn',
          message: `AI summary is disabled: ${body.reason}. Set ANTHROPIC_API_KEY and unset AI_SUMMARY_DISABLED to enable.`,
        });
      } else if (status === 502 && body?.status === 'failed') {
        // The previous valid summary is preserved on the server, so we don't
        // touch the rendered issues list — just surface the failure.
        setAiNotice({ tone: 'error', message: `AI summary failed: ${body.error}` });
        const next = await api.getSceneAnalysis(modelVersionId).catch(() => null);
        setSceneAnalysis(next);
      } else if (status === 409) {
        setAiNotice({
          tone: 'warn',
          message:
            'Scene analysis has not run for this version yet. Wait for processing to complete and try again.',
        });
      } else {
        setAiNotice({
          tone: 'error',
          message: `AI summary failed (HTTP ${status}): ${raw || 'unknown error'}`,
        });
      }
    } catch (err) {
      setAiNotice({
        tone: 'error',
        message: err instanceof Error ? err.message : 'AI summary network error',
      });
    } finally {
      setAiBusy(false);
    }
  }

  const list = issues ?? [];
  const open = list.filter((i) => i.status === 'OPEN').length;
  const ignored = list.filter((i) => i.status === 'IGNORED').length;
  const resolved = list.filter((i) => i.status === 'RESOLVED').length;
  const hasAiSummary = list.some((i) => i.source === 'AI' && i.type === 'ai.summary');
  const canRegenerateAi = Boolean(modelVersionId && sceneAnalysis?.available);
  const aiSummaryError = sceneAnalysis?.aiSummaryError ?? null;

  return (
    <section className="rounded-md border border-ink-700 bg-ink-900/50 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-medium">Issues</h2>
        <div className="flex items-center gap-2">
          {loading ? <span className="text-xs text-ink-200/50">refreshing…</span> : null}
          <button
            type="button"
            onClick={handleRegenerateAi}
            disabled={!canRegenerateAi || aiBusy}
            title={
              canRegenerateAi
                ? hasAiSummary
                  ? 'Re-run the AI summary for this model version'
                  : 'Generate the AI summary for this model version'
                : 'Scene analysis has not produced a snapshot yet'
            }
            className="rounded-md border border-violet-400/30 bg-violet-500/10 px-2.5 py-1 text-[11px] font-medium text-violet-100 hover:bg-violet-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {aiBusy
              ? 'Generating…'
              : hasAiSummary
                ? 'Regenerate AI summary'
                : 'Generate AI summary'}
          </button>
        </div>
      </div>

      {aiNotice ? (
        <p
          className={`mt-3 rounded-md border px-3 py-2 text-xs ${
            aiNotice.tone === 'success'
              ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100'
              : aiNotice.tone === 'warn'
                ? 'border-amber-400/30 bg-amber-500/10 text-amber-100'
                : 'border-red-400/30 bg-red-500/10 text-red-100'
          }`}
        >
          {aiNotice.message}
        </p>
      ) : null}

      {aiSummaryError && (!aiNotice || aiNotice.tone !== 'success') ? (
        <p className="mt-3 rounded-md border border-red-400/30 bg-red-500/5 px-3 py-2 text-xs text-red-100/85">
          <span className="font-medium">Last AI summary error:</span> {aiSummaryError.message}
          <span className="ml-2 text-red-100/55">
            ({new Date(aiSummaryError.generatedAt).toLocaleString()}
            {aiSummaryError.model ? `, ${aiSummaryError.model}` : ''})
          </span>
        </p>
      ) : null}

      {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}

      {!modelVersionId ? (
        <p className="mt-2 text-sm text-ink-200/60">
          Issues are computed after a model becomes ready.
        </p>
      ) : list.length === 0 ? (
        <p className="mt-2 text-sm text-ink-200/60">No scene issues detected yet.</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-ink-200/75">
            <span>
              <strong className="text-ink-200">{list.length}</strong> total
            </span>
            <span>
              <strong className="text-amber-200">{open}</strong> open
            </span>
            <span>
              <strong className="text-ink-200/55">{ignored}</strong> ignored
            </span>
            <span>
              <strong className="text-emerald-300">{resolved}</strong> resolved
            </span>
          </div>
          <ul className="mt-3 divide-y divide-ink-700">
            {list.map((issue) => (
              <li key={issue.id} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ring-1 ${SEVERITY_STYLES[issue.severity]}`}
                      >
                        {issue.severity}
                      </span>
                      {issue.source === 'AI' ? (
                        <span
                          className="rounded bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-violet-200 ring-1 ring-violet-400/30"
                          title="Generated by AI from the deterministic scene analysis"
                        >
                          AI
                        </span>
                      ) : null}
                      <span className="text-sm font-medium">{issue.title}</span>
                      {issue.meshName ? (
                        <span className="rounded bg-ink-700 px-2 py-0.5 text-[10px] font-medium text-ink-200/90">
                          mesh:{' '}
                          <span className="font-mono">{issue.meshName}</span>
                        </span>
                      ) : null}
                      <span className={`text-[10px] uppercase ${STATUS_STYLES[issue.status]}`}>
                        {issue.status.toLowerCase()}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-ink-200/75">{issue.description}</p>
                    <p className="mt-1 font-mono text-[10px] text-ink-200/40">{issue.type}</p>
                    <IssueDetails issue={issue} />
                  </div>
                  <div className="flex shrink-0 flex-col gap-1">
                    {issue.status !== 'RESOLVED' ? (
                      <button
                        onClick={() => applyAction('resolve', issue.id)}
                        className="rounded-md border border-ink-600 px-2 py-1 text-[10px] hover:bg-ink-800"
                      >
                        Resolve
                      </button>
                    ) : null}
                    {issue.status !== 'IGNORED' && issue.status !== 'RESOLVED' ? (
                      <button
                        onClick={() => applyAction('ignore', issue.id)}
                        className="rounded-md border border-ink-600 px-2 py-1 text-[10px] hover:bg-ink-800"
                      >
                        Ignore
                      </button>
                    ) : null}
                    {issue.status !== 'OPEN' ? (
                      <button
                        onClick={() => applyAction('reopen', issue.id)}
                        className="rounded-md border border-ink-600 px-2 py-1 text-[10px] hover:bg-ink-800"
                      >
                        Reopen
                      </button>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/**
 * Compact `<details>` disclosure for per-issue metadata. Missing-texture
 * paths get a dedicated collapsed list; other metadata renders as
 * tabular key/value pairs.
 */
function IssueDetails({ issue }: { issue: SceneIssueDto }) {
  const meta = issue.metadata;
  if (!meta) return null;

  if (issue.source === 'AI' && issue.type === 'ai.summary') {
    return <AiSummaryDetails meta={meta} />;
  }

  const isMissingTextures = issue.type === 'scene.texture.missing';
  const paths = Array.isArray(meta.paths)
    ? (meta.paths.filter((p) => typeof p === 'string') as string[])
    : [];

  // Filter out fields we render specially.
  const rest = Object.entries(meta).filter(
    ([k]) => !(isMissingTextures && (k === 'paths' || k === 'count')),
  );

  if (!isMissingTextures && rest.length === 0) return null;
  if (isMissingTextures && paths.length === 0 && rest.length === 0) return null;

  return (
    <details className="mt-2 rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-[11px]">
      <summary className="cursor-pointer select-none text-ink-200/85">Details</summary>
      {isMissingTextures && paths.length > 0 ? (
        <div className="mt-2">
          <div className="text-ink-200/70">
            {paths.length} missing path{paths.length === 1 ? '' : 's'}:
          </div>
          <ul className="mt-1 max-h-40 overflow-y-auto font-mono text-[10px] text-ink-200/80">
            {paths.map((p, i) => (
              <li key={i} className="break-all">
                {p}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {rest.length > 0 ? (
        <dl className="mt-2 grid grid-cols-[140px_1fr] gap-y-1">
          {rest.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-200/55">{k}</dt>
              <dd className="break-all text-ink-200/90">{formatValue(v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </details>
  );
}

const AI_PRIORITY_STYLES: Record<'low' | 'medium' | 'high', string> = {
  low: 'bg-emerald-500/15 text-emerald-200 ring-emerald-400/30',
  medium: 'bg-amber-500/15 text-amber-200 ring-amber-400/30',
  high: 'bg-red-500/20 text-red-100 ring-red-400/40',
};

/**
 * Dedicated renderer for `ai.summary` issues. Pulls structured fields out
 * of metadata and lays them out as the AI step intended — no fallthrough to
 * the raw key/value renderer.
 */
function AiSummaryDetails({ meta }: { meta: Record<string, unknown> }) {
  const priorityRaw = typeof meta.priority === 'string' ? meta.priority.toLowerCase() : null;
  const priority =
    priorityRaw === 'low' || priorityRaw === 'medium' || priorityRaw === 'high' ? priorityRaw : null;
  const recommendations = pickStringArray(meta.recommendations);
  const riskAreas = pickStringArray(meta.riskAreas);
  const clientSummary =
    typeof meta.clientFriendlySummary === 'string' ? meta.clientFriendlySummary : null;
  const model = typeof meta.model === 'string' ? meta.model : null;

  return (
    <div className="mt-2 space-y-2 rounded border border-violet-500/20 bg-violet-500/[0.04] px-3 py-2 text-[11px]">
      <div className="flex flex-wrap items-center gap-2">
        {priority ? (
          <span
            className={`rounded px-2 py-0.5 text-[10px] font-medium uppercase ring-1 ${AI_PRIORITY_STYLES[priority]}`}
          >
            priority: {priority}
          </span>
        ) : null}
        {model ? (
          <span className="font-mono text-[10px] text-ink-200/45">{model}</span>
        ) : null}
      </div>

      {recommendations.length > 0 ? (
        <div>
          <div className="text-ink-200/70">Recommendations</div>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-ink-200/90">
            {recommendations.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {riskAreas.length > 0 ? (
        <div>
          <div className="text-ink-200/70">Risk areas to double-check</div>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-ink-200/90">
            {riskAreas.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {clientSummary ? (
        <div>
          <div className="text-ink-200/70">For the client</div>
          <p className="mt-1 italic text-ink-200/85">{clientSummary}</p>
        </div>
      ) : null}
    </div>
  );
}

function pickStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.length > 0);
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return v.toLocaleString('en-US');
    return v.toFixed(3);
  }
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
