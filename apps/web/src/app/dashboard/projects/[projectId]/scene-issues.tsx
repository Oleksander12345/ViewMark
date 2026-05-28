'use client';

import type { SceneIssueDto } from '@viewmark/contracts';
import type {
  SceneIssueSeverity,
  SceneIssueSource,
  SceneIssueStatus,
} from '@viewmark/shared';
import { useMemo, useState } from 'react';

import { api } from '@/lib/api';
import {
  DEFAULT_ISSUE_FILTERS,
  ISSUE_GROUP_ORDER,
  filterIssues,
  groupIssuesBySeverity,
  type IssueFilters,
  type IssueGroupKey,
} from '@/lib/intelligence';

type Props = {
  modelVersionId: string | null;
  issues: SceneIssueDto[];
  onIssuesChanged: (next: SceneIssueDto[]) => void;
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

const SOURCE_LABELS: Record<SceneIssueSource, string> = {
  RULE: 'Rule',
  AI: 'AI',
  MANUAL: 'Manual',
};

const GROUP_LABELS: Record<IssueGroupKey, string> = {
  CRITICAL: 'Critical',
  WARNING: 'Warning',
  INFO: 'Info',
};

/**
 * Design QA panel: deterministic + manual issue list, filterable and
 * grouped by severity. The `ai.summary` issue is intentionally **not**
 * rendered here — it lives in its own `<AiSummaryCard>` so the AI
 * surface stays premium-looking.
 *
 * Filter / group rules live in `lib/intelligence.ts` and are exercised
 * by unit tests in `lib/intelligence.test.ts`.
 */
export function SceneIssuesSection({ modelVersionId, issues, onIssuesChanged }: Props) {
  const [filters, setFilters] = useState<IssueFilters>(DEFAULT_ISSUE_FILTERS);

  const visible = useMemo(() => filterIssues(issues, filters), [issues, filters]);
  const groups = useMemo(() => groupIssuesBySeverity(visible), [visible]);
  const visibleCount = ISSUE_GROUP_ORDER.reduce((n, k) => n + groups[k].length, 0);

  async function applyAction(
    action: 'resolve' | 'ignore' | 'reopen',
    issueId: string,
  ) {
    const fn =
      action === 'resolve'
        ? api.resolveSceneIssue
        : action === 'ignore'
          ? api.ignoreSceneIssue
          : api.reopenSceneIssue;
    const updated = await fn(issueId);
    onIssuesChanged(issues.map((i) => (i.id === updated.id ? updated : i)));
  }

  return (
    <section
      aria-label="Design QA"
      className="rounded-md border border-ink-700 bg-ink-900/50 p-5"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium">Design QA</h2>
          <p className="mt-0.5 text-xs text-ink-200/55">
            Issues detected by the deterministic scene analyzer. The AI
            review is shown separately above.
          </p>
        </div>
        {modelVersionId ? (
          <span className="text-[11px] text-ink-200/50">
            Showing <strong className="text-ink-200/90">{visibleCount}</strong> of{' '}
            {issues.filter((i) => !(i.source === 'AI' && i.type === 'ai.summary')).length}
          </span>
        ) : null}
      </header>

      {!modelVersionId ? (
        <EmptyState title="Issues are computed after a model becomes ready." />
      ) : (
        <>
          <Filters filters={filters} onChange={setFilters} />

          {visibleCount === 0 ? (
            <EmptyState
              title={
                issues.length === 0
                  ? 'No scene issues detected yet.'
                  : 'No issues match the current filters.'
              }
              subtitle={
                issues.length === 0
                  ? 'Issues appear here once scene analysis finishes.'
                  : 'Try widening status or severity.'
              }
            />
          ) : (
            <ul className="mt-4 space-y-5">
              {ISSUE_GROUP_ORDER.map((g) => {
                const rows = groups[g];
                if (rows.length === 0) return null;
                return (
                  <li key={g}>
                    <GroupHeading kind={g} count={rows.length} />
                    <ul className="mt-2 divide-y divide-ink-700/70 rounded-md border border-ink-700/70 bg-ink-900/30">
                      {rows.map((issue) => (
                        <li key={issue.id} className="px-4 py-3">
                          <IssueRow issue={issue} onAction={applyAction} />
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

function Filters({
  filters,
  onChange,
}: {
  filters: IssueFilters;
  onChange: (next: IssueFilters) => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[11px]">
      <Toggle
        label="Status"
        value={filters.status}
        options={[
          { v: 'OPEN', l: 'Open' },
          { v: 'IGNORED', l: 'Ignored' },
          { v: 'RESOLVED', l: 'Resolved' },
          { v: 'ALL', l: 'All' },
        ]}
        onChange={(v) => onChange({ ...filters, status: v as IssueFilters['status'] })}
      />
      <Toggle
        label="Severity"
        value={filters.severity}
        options={[
          { v: 'CRITICAL', l: 'Critical' },
          { v: 'WARNING', l: 'Warning' },
          { v: 'INFO', l: 'Info' },
          { v: 'ALL', l: 'All' },
        ]}
        onChange={(v) => onChange({ ...filters, severity: v as IssueFilters['severity'] })}
      />
      <Toggle
        label="Source"
        value={filters.source}
        options={[
          { v: 'RULE', l: 'Rule' },
          { v: 'AI', l: 'AI' },
          { v: 'MANUAL', l: 'Manual' },
          { v: 'ALL', l: 'All' },
        ]}
        onChange={(v) => onChange({ ...filters, source: v as IssueFilters['source'] })}
      />
    </div>
  );
}

function Toggle<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ v: T; l: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-ink-200/45">{label}</span>
      <div className="inline-flex overflow-hidden rounded-md border border-ink-700">
        {options.map((opt) => (
          <button
            key={opt.v}
            type="button"
            onClick={() => onChange(opt.v)}
            className={`px-2 py-0.5 text-[11px] transition ${
              opt.v === value
                ? 'bg-ink-700/80 text-ink-50'
                : 'text-ink-200/65 hover:bg-ink-800/60'
            }`}
          >
            {opt.l}
          </button>
        ))}
      </div>
    </div>
  );
}

function GroupHeading({ kind, count }: { kind: IssueGroupKey; count: number }) {
  const tone =
    kind === 'CRITICAL'
      ? 'text-red-200'
      : kind === 'WARNING'
        ? 'text-amber-200'
        : 'text-blue-200';
  return (
    <h3 className="flex items-baseline gap-2 text-[11px] font-medium uppercase tracking-wide">
      <span className={tone}>{GROUP_LABELS[kind]}</span>
      <span className="text-ink-200/40">·</span>
      <span className="text-ink-200/55">{count}</span>
    </h3>
  );
}

function IssueRow({
  issue,
  onAction,
}: {
  issue: SceneIssueDto;
  onAction: (action: 'resolve' | 'ignore' | 'reopen', id: string) => Promise<void>;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ring-1 ${SEVERITY_STYLES[issue.severity]}`}
          >
            {issue.severity}
          </span>
          <span className="rounded bg-ink-700/70 px-2 py-0.5 text-[10px] uppercase tracking-wide text-ink-200/80">
            {SOURCE_LABELS[issue.source]}
          </span>
          <span className="text-sm font-medium">{issue.title}</span>
          {issue.meshName ? (
            <span className="rounded bg-ink-800 px-2 py-0.5 text-[10px] font-medium text-ink-200/90">
              mesh: <span className="font-mono">{issue.meshName}</span>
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
            onClick={() => onAction('resolve', issue.id)}
            className="rounded-md border border-ink-600 px-2 py-1 text-[10px] hover:bg-ink-800"
          >
            Resolve
          </button>
        ) : null}
        {issue.status !== 'IGNORED' && issue.status !== 'RESOLVED' ? (
          <button
            onClick={() => onAction('ignore', issue.id)}
            className="rounded-md border border-ink-600 px-2 py-1 text-[10px] hover:bg-ink-800"
          >
            Ignore
          </button>
        ) : null}
        {issue.status !== 'OPEN' ? (
          <button
            onClick={() => onAction('reopen', issue.id)}
            className="rounded-md border border-ink-600 px-2 py-1 text-[10px] hover:bg-ink-800"
          >
            Reopen
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Per-row collapsible technical metadata. AI summary rows are handled by
 * `<AiSummaryCard>` and never reach this renderer.
 */
function IssueDetails({ issue }: { issue: SceneIssueDto }) {
  const meta = issue.metadata;
  if (!meta) return null;

  const isMissingTextures = issue.type === 'scene.texture.missing';
  const paths = Array.isArray(meta.paths)
    ? (meta.paths.filter((p) => typeof p === 'string') as string[])
    : [];

  const rest = Object.entries(meta).filter(
    ([k]) => !(isMissingTextures && (k === 'paths' || k === 'count')),
  );

  if (!isMissingTextures && rest.length === 0) return null;
  if (isMissingTextures && paths.length === 0 && rest.length === 0) return null;

  return (
    <details className="mt-2 rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-[11px]">
      <summary className="cursor-pointer select-none text-ink-200/85">Technical details</summary>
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

function EmptyState({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mt-4 rounded-md border border-dashed border-ink-700 bg-ink-900/30 px-4 py-5 text-center text-sm">
      <p className="text-ink-100/90">{title}</p>
      {subtitle ? <p className="mt-1 text-xs text-ink-200/55">{subtitle}</p> : null}
    </div>
  );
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
