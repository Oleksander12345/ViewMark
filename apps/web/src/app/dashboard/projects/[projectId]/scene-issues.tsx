'use client';

import type { SceneIssueDto } from '@viewmark/contracts';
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

  useEffect(() => {
    if (!modelVersionId) {
      setIssues(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .listSceneIssues(modelVersionId)
      .then((rows) => {
        if (!cancelled) setIssues(rows);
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

  const list = issues ?? [];
  const open = list.filter((i) => i.status === 'OPEN').length;
  const ignored = list.filter((i) => i.status === 'IGNORED').length;
  const resolved = list.filter((i) => i.status === 'RESOLVED').length;

  return (
    <section className="rounded-md border border-ink-700 bg-ink-900/50 p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium">Issues</h2>
        {loading ? <span className="text-xs text-ink-200/50">refreshing…</span> : null}
      </div>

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
                  <div className="flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ring-1 ${SEVERITY_STYLES[issue.severity]}`}
                      >
                        {issue.severity}
                      </span>
                      <span className="text-sm font-medium">{issue.title}</span>
                      <span className={`text-[10px] uppercase ${STATUS_STYLES[issue.status]}`}>
                        {issue.status.toLowerCase()}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-ink-200/75">{issue.description}</p>
                    <p className="mt-1 font-mono text-[10px] text-ink-200/40">
                      {issue.type}
                      {issue.meshName ? ` · mesh: ${issue.meshName}` : ''}
                    </p>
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
