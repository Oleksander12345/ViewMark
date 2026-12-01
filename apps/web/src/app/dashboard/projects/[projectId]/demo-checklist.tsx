'use client';

import type {
  ModelVersionDto,
  ProjectDto,
  SceneAnalysisResponseDto,
  SceneIssueDto,
} from '@viewmark/contracts';
import { useMemo, useState, useEffect } from 'react';

import {
  deriveAiSummaryUiState,
  deriveConversionStatus,
  deriveShareReadiness,
} from '@/lib/intelligence';

type Props = {
  project: ProjectDto;
  activeVersion: ModelVersionDto | null;
  sceneAnalysis: SceneAnalysisResponseDto | null;
  issues: SceneIssueDto[];
  comments: { id: string; resolved: boolean }[];
};

/**
 * Dev-only checklist of the canonical demo flow. Visible when `?dev=1`
 * is in the URL — we deliberately don't ship this to clients to keep the
 * dashboard clean. Items tick themselves based on live state so a
 * demo-er gets immediate "you are here" feedback.
 *
 * Order mirrors the recommended demo flow documented in
 * `docs/demo-flow.md`.
 */
export function DemoChecklist({ project, activeVersion, sceneAnalysis, issues, comments }: Props) {
  const enabled = useDevMode();

  const items = useMemo(() => {
    const conversion = deriveConversionStatus(activeVersion);
    const share = deriveShareReadiness(project, activeVersion);
    const ai = deriveAiSummaryUiState(issues, sceneAnalysis);
    const hasIssues = issues.some((i) => !(i.source === 'AI' && i.type === 'ai.summary'));
    const hasResolvedIssue = issues.some((i) => i.status === 'RESOLVED');
    const hasResolvedComment = comments.some((c) => c.resolved);

    return [
      { label: 'Upload a model', done: activeVersion != null },
      { label: 'Conversion finished', done: conversion.kind === 'ready' },
      { label: 'Open Conversion Report', done: false, manual: true },
      {
        label: 'Review Scene Health',
        done: sceneAnalysis?.available === true,
      },
      { label: 'Review issues (Design QA)', done: hasIssues },
      { label: 'Generate AI Review Summary', done: ai.kind === 'generated' },
      {
        label: 'Open the viewer with the Client Review Link',
        done: share.ready,
        manual: !share.ready,
      },
      { label: 'Add a client comment in the viewer', done: comments.length > 0 },
      {
        label: 'Resolve an issue or comment',
        done: hasResolvedIssue || hasResolvedComment,
      },
    ];
  }, [project, activeVersion, sceneAnalysis, issues, comments]);

  if (!enabled) return null;

  const done = items.filter((i) => i.done).length;

  return (
    <section
      aria-label="Demo checklist (dev only)"
      className="rounded-md border border-dashed border-purple-400/30 bg-purple-500/5 p-5"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-purple-100">
          Demo checklist
          <span className="ml-2 rounded bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-purple-200">
            dev only
          </span>
        </h2>
        <span className="text-xs text-purple-200/65">
          {done} / {items.length}
        </span>
      </div>
      <ol className="mt-3 space-y-1.5 text-sm">
        {items.map((it, i) => (
          <li
            key={i}
            className={`flex items-center gap-2 ${
              it.done ? 'text-emerald-200/90' : it.manual ? 'text-purple-100/75' : 'text-ink-200/80'
            }`}
          >
            <span
              aria-hidden
              className={`inline-block h-3.5 w-3.5 rounded-sm border ${
                it.done
                  ? 'border-emerald-400/70 bg-emerald-400/60'
                  : 'border-purple-300/30 bg-transparent'
              }`}
            />
            <span>{it.label}</span>
            {it.manual && !it.done ? (
              <span className="text-[10px] uppercase tracking-wide text-purple-200/55">manual</span>
            ) : null}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-[11px] text-purple-200/55">
        Full walkthrough:{' '}
        <code className="rounded bg-black/30 px-1.5 py-0.5">docs/demo-flow.md</code>
      </p>
    </section>
  );
}

function useDevMode(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    setEnabled(new URLSearchParams(window.location.search).has('dev'));
  }, []);
  return enabled;
}
