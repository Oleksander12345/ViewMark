'use client';

import type { SceneIssueDto } from '@viewmark/contracts';
import type { SceneIssueSeverity, SceneIssueSource, SceneIssueStatus } from '@viewmark/shared';
import Link from 'next/link';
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
  projectId: string;
  modelVersionId: string | null;
  issues: SceneIssueDto[];
  onIssuesChanged: (next: SceneIssueDto[]) => void;
};

const SEVERITY_BADGE: Record<SceneIssueSeverity, string> = {
  INFO: 'bg-severity-info-900/35 text-severity-info-300 ring-severity-info-500/30',
  WARNING: 'bg-severity-warning-900/35 text-severity-warning-300 ring-severity-warning-500/30',
  CRITICAL: 'bg-severity-critical-900/35 text-severity-critical-300 ring-severity-critical-500/35',
};

const SEVERITY_RULE: Record<SceneIssueSeverity, string> = {
  INFO: 'border-l-severity-info-500/60',
  WARNING: 'border-l-severity-warning-500/65',
  CRITICAL: 'border-l-severity-critical-500/75',
};

const STATUS_LABEL: Record<SceneIssueStatus, string> = {
  OPEN: 'Open',
  IGNORED: 'Ignored',
  RESOLVED: 'Resolved',
};

const STATUS_TEXT: Record<SceneIssueStatus, string> = {
  OPEN: 'text-status-processing-300',
  IGNORED: 'text-ink-200/45',
  RESOLVED: 'text-status-ready-300',
};

const SOURCE_LABELS: Record<SceneIssueSource, string> = {
  RULE: 'Rule',
  AI: 'AI',
  MANUAL: 'Manual',
};

const GROUP_META: Record<IssueGroupKey, { label: string; text: string }> = {
  CRITICAL: { label: 'Critical', text: 'text-severity-critical-300' },
  WARNING: { label: 'Warning', text: 'text-severity-warning-300' },
  INFO: { label: 'Info', text: 'text-severity-info-300' },
};

/**
 * Design QA — deterministic and manual issues, filterable and grouped by
 * severity. The `ai.summary` issue lives in its own card above this
 * section and is dropped by `groupIssuesBySeverity` here.
 */
export function SceneIssuesSection({ projectId, modelVersionId, issues, onIssuesChanged }: Props) {
  const [filters, setFilters] = useState<IssueFilters>(DEFAULT_ISSUE_FILTERS);

  const visible = useMemo(() => filterIssues(issues, filters), [issues, filters]);
  const groups = useMemo(() => groupIssuesBySeverity(visible), [visible]);
  const visibleCount = ISSUE_GROUP_ORDER.reduce((n, k) => n + groups[k].length, 0);

  const totalReviewable = issues.filter(
    (i) => !(i.source === 'AI' && i.type === 'ai.summary'),
  ).length;

  async function applyAction(action: 'resolve' | 'ignore' | 'reopen', issueId: string) {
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
    <section aria-label="Design QA" className="vm-card vm-card-body">
      <header className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2 className="vm-section-title">Design QA</h2>
          <p className="vm-section-hint">
            Rules flag areas that may need inspection. Resolve, Ignore and Reopen update the review
            status. To change geometry, upload a new model version.
          </p>
        </div>
        {modelVersionId ? (
          <span className="rounded-md border border-ink-700 bg-ink-800/40 px-2 py-1 text-[11px] text-ink-200/70">
            <span className="font-semibold text-ink-100">{visibleCount}</span>
            <span className="text-ink-200/40"> / {totalReviewable}</span>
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
                totalReviewable === 0
                  ? 'No scene issues detected yet.'
                  : 'No issues match the current filters.'
              }
              subtitle={
                totalReviewable === 0
                  ? 'Issues appear here once scene analysis finishes.'
                  : 'Try widening status or severity.'
              }
            />
          ) : (
            <ul className="mt-5 space-y-5">
              {ISSUE_GROUP_ORDER.map((g) => {
                const rows = groups[g];
                if (rows.length === 0) return null;
                return (
                  <li key={g}>
                    <GroupHeading kind={g} count={rows.length} />
                    <ul className="mt-2 space-y-2">
                      {rows.map((issue) => (
                        <li key={issue.id}>
                          <IssueRow
                            issue={issue}
                            previewHref={`/dashboard/projects/${projectId}/preview?version=${issue.modelVersionId}&issue=${issue.id}`}
                            onAction={applyAction}
                          />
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
    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]">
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
    <div className="flex items-center gap-2">
      <span className="vm-label">{label}</span>
      <div className="inline-flex overflow-hidden rounded-md border border-ink-700 bg-ink-900/50">
        {options.map((opt) => (
          <button
            key={opt.v}
            type="button"
            onClick={() => onChange(opt.v)}
            className={`px-2.5 py-1 text-[11px] transition ${
              opt.v === value
                ? 'bg-ink-700 text-ink-50'
                : 'text-ink-200/70 hover:bg-ink-800/60 hover:text-ink-100'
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
  const m = GROUP_META[kind];
  return (
    <div className="flex items-baseline gap-2 px-1">
      <h3 className={`text-[11px] font-semibold uppercase tracking-[0.18em] ${m.text}`}>
        {m.label}
      </h3>
      <span className="text-[11px] text-ink-200/35">·</span>
      <span className="text-[11px] text-ink-200/55">
        {count} {count === 1 ? 'issue' : 'issues'}
      </span>
    </div>
  );
}

function IssueRow({
  issue,
  previewHref,
  onAction,
}: {
  issue: SceneIssueDto;
  previewHref: string;
  onAction: (action: 'resolve' | 'ignore' | 'reopen', id: string) => Promise<void>;
}) {
  return (
    <div
      className={`rounded-md border border-ink-700/70 border-l-2 bg-ink-900/40 px-4 py-3 ${SEVERITY_RULE[issue.severity]}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ${SEVERITY_BADGE[issue.severity]}`}
            >
              {issue.severity}
            </span>
            <span className="rounded border border-ink-700 bg-ink-800/60 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-200/75">
              {SOURCE_LABELS[issue.source]}
            </span>
            <span className="text-sm font-medium text-ink-100">{issue.title}</span>
            {issue.meshName ? (
              <span className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[10px] text-ink-200/85">
                {issue.meshName}
              </span>
            ) : null}
            <span className={`text-[10px] uppercase tracking-wide ${STATUS_TEXT[issue.status]}`}>
              · {STATUS_LABEL[issue.status]}
            </span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-ink-200/75">{issue.description}</p>
          <p className="mt-1 font-mono text-[10px] text-ink-200/35">{issue.type}</p>
          <IssueDetails issue={issue} />
        </div>
        <div className="flex shrink-0 flex-col gap-1">
          {issue.position ? (
            <Link href={previewHref} className="vm-btn-ghost">
              Show in Preview
            </Link>
          ) : null}
          {issue.status !== 'RESOLVED' ? (
            <button onClick={() => onAction('resolve', issue.id)} className="vm-btn-ghost">
              Resolve
            </button>
          ) : null}
          {issue.status !== 'IGNORED' && issue.status !== 'RESOLVED' ? (
            <button onClick={() => onAction('ignore', issue.id)} className="vm-btn-ghost">
              Ignore
            </button>
          ) : null}
          {issue.status !== 'OPEN' ? (
            <button onClick={() => onAction('reopen', issue.id)} className="vm-btn-ghost">
              Reopen
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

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
    <details className="mt-2 rounded border border-ink-700/70 bg-ink-900/60 px-3 py-2 text-[11px]">
      <summary className="cursor-pointer select-none text-ink-200/70 hover:text-ink-100">
        Technical details
      </summary>
      {isMissingTextures && paths.length > 0 ? (
        <div className="mt-2">
          <div className="text-ink-200/65">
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
              <dt className="text-ink-200/50">{k}</dt>
              <dd className="break-all text-ink-100/90">{formatValue(v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </details>
  );
}

function EmptyState({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="vm-card-empty mt-4 px-4 py-6 text-center text-sm">
      <p className="font-medium text-ink-100">{title}</p>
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
