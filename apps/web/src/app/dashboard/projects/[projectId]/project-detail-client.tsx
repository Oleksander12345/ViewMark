'use client';

import type {
  CommentDto,
  ModelVersionDto,
  ProjectDto,
  SceneAnalysisResponseDto,
  SceneIssueDto,
} from '@viewmark/contracts';
import { IN_PROGRESS_STATUSES, type ModelVersionStatus } from '@viewmark/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';

import { AiSummaryCard } from './ai-summary-card';
import { ConversionReport } from './conversion-report';
import { DemoChecklist } from './demo-checklist';
import { IntelligenceOverview } from './intelligence-overview';
import { SceneIssuesSection } from './scene-issues';
import { SceneMetadataSection } from './scene-metadata';

type Props = {
  project: ProjectDto;
  initialModelVersions: ModelVersionDto[];
  initialComments: CommentDto[];
};

const IN_PROGRESS_SET = new Set<ModelVersionStatus>(IN_PROGRESS_STATUSES);

/**
 * Project detail page (dashboard).
 *
 * Information architecture, top to bottom — the order a designer reads
 * after upload, with the highest-value cards above the technical reads:
 *
 *  1. Project header
 *  2. Model & uploads  (the source-of-truth for "what is loaded")
 *  3. Intelligence Overview — single-glance status
 *  4. AI Review Summary  — premium card, regenerate inline
 *  5. Design QA          — filterable, grouped issue list (no AI here)
 *  6. Conversion Report  — collapsible, default closed
 *  7. Scene Metadata     — collapsible, default closed
 *  8. Client Review Link
 *  9. Client comments    — captured from the viewer
 *
 * All shared state (model versions, scene analysis, issues, comments)
 * lives here so the cards stay in lock-step after upload / regenerate /
 * resolve actions.
 */
export function ProjectDetailClient({
  project: initialProject,
  initialModelVersions,
  initialComments,
}: Props) {
  const [project, setProject] = useState(initialProject);
  const [modelVersions, setModelVersions] = useState(initialModelVersions);
  const [comments, setComments] = useState(initialComments);
  const [issues, setIssues] = useState<SceneIssueDto[]>([]);
  const [sceneAnalysis, setSceneAnalysis] = useState<SceneAnalysisResponseDto | null>(null);
  const [intelligenceLoading, setIntelligenceLoading] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const latest = modelVersions[0];
  const activeVersion =
    modelVersions.find((m) => m.id === project.activeModelVersionId) ?? null;
  // Show the active version first, fall back to the latest upload so designers
  // can watch the first conversion progress before it becomes active.
  const focusVersionId = project.activeModelVersionId ?? latest?.id ?? null;

  // Centralized intelligence fetch — keeps Overview / AI card / Issues in
  // sync after every upload / regenerate / resolve / poll tick.
  const refreshIntelligence = useCallback(async () => {
    if (!focusVersionId) {
      setIssues([]);
      setSceneAnalysis(null);
      return;
    }
    setIntelligenceLoading(true);
    try {
      const [analysis, issuesList] = await Promise.all([
        api.getSceneAnalysis(focusVersionId).catch(() => null),
        api.listSceneIssuesPage(focusVersionId, { limit: 50, offset: 0 }),
      ]);
      setSceneAnalysis(analysis);
      setIssues(issuesList.items);
    } finally {
      setIntelligenceLoading(false);
    }
  }, [focusVersionId]);

  // Initial + reactive load: refreshes when the focused version changes or
  // when its updatedAt advances (post-processing rewrites metadata).
  useEffect(() => {
    refreshIntelligence();
  }, [refreshIntelligence, latest?.updatedAt, latest?.status]);

  // Poll the latest version while it's still in-progress. When it becomes
  // READY, refresh the project (active version flips), comments, and the
  // intelligence panels.
  useEffect(() => {
    if (!latest || !IN_PROGRESS_SET.has(latest.status)) return;
    const id = setInterval(async () => {
      try {
        const updated = await api.getModelVersion(latest.id);
        setModelVersions((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
        if (updated.status === 'READY') {
          const [freshProject, freshComments] = await Promise.all([
            api.getProject(project.id),
            api.listComments(updated.id),
          ]);
          setProject(freshProject);
          setComments(freshComments);
          clearInterval(id);
        }
        if (updated.status === 'FAILED') {
          clearInterval(id);
        }
      } catch {
        // Ignore transient errors during polling.
      }
    }, 1500);
    return () => clearInterval(id);
  }, [latest, project.id]);

  async function onUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadPct(0);
    setError(null);
    try {
      const created = await api.uploadModelVersionDirect(project.id, file, ({ loaded, total }) => {
        setUploadPct(total > 0 ? Math.round((loaded / total) * 100) : null);
      });
      setModelVersions((prev) => [created, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      setUploadPct(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function onCreateShareLink() {
    try {
      const link = await api.createShareLink(project.id, { allowComments: true });
      const url = `${window.location.origin}/viewer/${link.shareId}`;
      setShareUrl(url);
      await navigator.clipboard.writeText(url).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create share link');
    }
  }

  async function onResolveComment(commentId: string) {
    const updated = await api.resolveComment(commentId);
    setComments((prev) => prev.map((c) => (c.id === commentId ? updated : c)));
  }

  const showMockNotice = activeVersion?.conversionProvider === 'MOCK';

  return (
    <div className="space-y-6">
      {/* ────────── 1. Project header ────────── */}
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-ink-700/60 pb-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.18em] text-ink-200/45">
            <span aria-hidden className="h-px w-6 bg-ink-200/30" />
            Project review
          </div>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-ink-50">
            {project.name}
          </h1>
          {project.description ? (
            <p className="mt-1.5 max-w-2xl text-sm text-ink-200/65">
              {project.description}
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-ink-200/70">
            {activeVersion ? (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden className="text-ink-200/40">Active</span>
                  <span className="font-mono text-ink-100">v{activeVersion.version}</span>
                </span>
                <span aria-hidden className="text-ink-200/25">•</span>
                <span className="rounded border border-ink-700 bg-ink-800/60 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-100">
                  {activeVersion.sourceFormat}
                </span>
                <span aria-hidden className="text-ink-200/25">•</span>
                <StatusBadge status={activeVersion.status} sourceFormat={activeVersion.sourceFormat} />
              </>
            ) : (
              <span className="rounded border border-ink-700 bg-ink-800/40 px-2 py-1 text-ink-200/55">
                No active model yet
              </span>
            )}
          </div>
        </div>

        <ShareLinkCallout
          activeVersionId={project.activeModelVersionId}
          shareUrl={shareUrl}
          onCreate={onCreateShareLink}
        />
      </header>

      {/* ────────── 2. Model & uploads ────────── */}
      <section className="vm-card vm-card-body">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="vm-section-title">Model</h2>
            <p className="vm-section-hint">
              Supported: <span className="text-ink-100">GLB</span>,{' '}
              <span className="text-ink-100">GLTF</span>,{' '}
              <span className="text-ink-100">ZIP (MAX/glTF/OBJ)</span>,{' '}
              <span className="text-ink-100">
                MAX <span className="ml-0.5 rounded bg-accent-500/15 px-1 text-[9px] font-semibold uppercase tracking-wide text-accent-200">beta</span>
              </span>
            </p>
          </div>
          <label className="vm-btn-primary cursor-pointer">
            {uploading
              ? uploadPct === null
                ? 'Uploading…'
                : `Uploading… ${uploadPct}%`
              : 'Upload model'}
            <input
              ref={fileInputRef}
              type="file"
              accept=".glb,.gltf,.max,.zip,model/gltf-binary,model/gltf+json,application/zip,application/x-zip-compressed"
              className="hidden"
              onChange={onUpload}
              disabled={uploading}
            />
          </label>
        </div>

        {showMockNotice ? (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-accent-500/20 bg-accent-500/10 px-3 py-2 text-xs text-accent-50">
            <span aria-hidden className="mt-0.5 text-accent-200">ⓘ</span>
            <span>
              Dev only: this project is using a mocked .max conversion result.
              Real conversion needs a Windows host with 3ds Max.
            </span>
          </div>
        ) : null}

        {error ? (
          <p className="mt-3 rounded-md border border-severity-critical-500/30 bg-severity-critical-900/40 px-3 py-2 text-sm text-severity-critical-50">
            {error}
          </p>
        ) : null}

        <div className="mt-4">
          {modelVersions.length === 0 ? (
            <div className="vm-card-empty px-4 py-6 text-center">
              <p className="text-sm font-medium text-ink-100">No model uploaded yet</p>
              <p className="mx-auto mt-1 max-w-md text-xs text-ink-200/60">
                Drop in a .glb, .gltf, or .max to start a review.
              </p>
            </div>
          ) : (
            <ul className="vm-row-divider">
              {modelVersions.map((m) => {
                const isActive = m.id === project.activeModelVersionId;
                return (
                  <li
                    key={m.id}
                    className="flex flex-wrap items-start justify-between gap-3 py-2.5 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs text-ink-100">v{m.version}</span>
                        <span className="rounded border border-ink-700 bg-ink-800/60 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-200">
                          {m.sourceFormat}
                        </span>
                        <span className="truncate font-medium text-ink-100">
                          {m.originalFileName}
                        </span>
                        <span className="text-xs text-ink-200/45">
                          {Math.round(m.originalSize / 1024)} KB
                        </span>
                        {isActive ? (
                          <span className="rounded border border-status-ready-500/30 bg-status-ready-900/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-status-ready-300">
                            active
                          </span>
                        ) : null}
                      </div>
                      {m.status === 'FAILED' && m.errorMessage ? (
                        <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-severity-critical-300">
                          <span>{m.errorMessage}</span>
                          <button
                            onClick={async () => {
                              await api.reprocessModelVersion(m.id);
                              const updated = await api.getModelVersion(m.id);
                              setModelVersions((prev) =>
                                prev.map((x) => (x.id === updated.id ? updated : x)),
                              );
                            }}
                            className="rounded border border-severity-critical-500/40 bg-severity-critical-900/40 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-severity-critical-300 hover:bg-severity-critical-900/60"
                          >
                            Retry
                          </button>
                        </p>
                      ) : null}
                    </div>
                    <StatusBadge status={m.status} sourceFormat={m.sourceFormat} />
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* ────────── 3. Intelligence Overview (single-glance status) ────────── */}
      <IntelligenceOverview
        project={project}
        activeVersion={activeVersion}
        sceneAnalysis={sceneAnalysis}
        issues={issues}
      />

      {/* ────────── 4. AI Review Summary (premium card) ────────── */}
      <AiSummaryCard
        modelVersionId={focusVersionId}
        issues={issues}
        sceneAnalysis={sceneAnalysis}
        onRegenerated={refreshIntelligence}
      />

      {/* ────────── 5. Design QA (rule + manual issues) ────────── */}
      <SceneIssuesSection
        modelVersionId={focusVersionId}
        issues={issues}
        onIssuesChanged={setIssues}
      />

      {/* ────────── 6 / 7. Advanced sections — collapsed by default ────────── */}
      <ConversionReport
        modelVersionId={focusVersionId}
        refreshKey={`${focusVersionId ?? ''}|${latest?.status ?? ''}|${latest?.updatedAt ?? ''}`}
      />
      <SceneMetadataSection
        modelVersionId={focusVersionId}
        refreshKey={`${focusVersionId ?? ''}|${latest?.status ?? ''}|${latest?.updatedAt ?? ''}`}
      />

      {/* ────────── 8. Client Review Link details ────────── */}
      <section className="vm-card vm-card-body">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="vm-section-title">Client Review Link</h2>
            <p className="vm-section-hint">
              A public viewer URL clients can open without an account.
              Available once the model is ready.
            </p>
          </div>
          <button
            onClick={onCreateShareLink}
            disabled={!project.activeModelVersionId}
            className="vm-btn-secondary"
          >
            {shareUrl ? 'Recreate link' : 'Create share link'}
          </button>
        </div>
        {shareUrl ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-status-ready-500/20 bg-status-ready-900/30 px-3 py-2 text-xs">
            <span aria-hidden className="text-status-ready-300">↗</span>
            <a
              href={shareUrl}
              target="_blank"
              rel="noreferrer"
              className="break-all font-mono text-status-ready-100 hover:underline"
            >
              {shareUrl}
            </a>
            <span className="text-status-ready-300/65">copied to clipboard</span>
          </div>
        ) : !project.activeModelVersionId ? (
          <p className="mt-3 text-xs text-ink-200/55">
            Becomes available once the first model finishes processing.
          </p>
        ) : null}
      </section>

      {/* ────────── 9. Comments from the viewer ────────── */}
      <section className="vm-card vm-card-body">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="vm-section-title">Client comments</h2>
            <p className="vm-section-hint">
              Notes left on the model in the viewer. Each comment is pinned to
              a mesh + 3D position.
            </p>
          </div>
          {comments.length > 0 ? (
            <span className="rounded-md border border-ink-700 bg-ink-800/40 px-2 py-1 text-[11px] text-ink-200/70">
              {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
            </span>
          ) : null}
        </div>
        {comments.length === 0 ? (
          <div className="vm-card-empty mt-3 px-4 py-6 text-center">
            <p className="text-sm font-medium text-ink-100">No comments yet</p>
            <p className="mx-auto mt-1 max-w-md text-xs text-ink-200/60">
              Comments appear here as clients drop pins in the viewer. Open the
              Client Review Link above and click anywhere on the model.
            </p>
          </div>
        ) : (
          <ul className="vm-row-divider mt-3">
            {comments.map((c) => (
              <li key={c.id} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span
                      aria-hidden
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${
                        c.resolved
                          ? 'bg-status-ready-500/80 text-white'
                          : 'bg-status-processing-400/95 text-ink-950'
                      }`}
                    >
                      {(c.authorName ?? 'A').slice(0, 1).toUpperCase()}
                    </span>
                    <span className="font-medium text-ink-100">
                      {c.authorName ?? 'Anonymous'}
                    </span>
                    <span className="text-xs text-ink-200/45">
                      {new Date(c.createdAt).toLocaleString()}
                    </span>
                    {c.resolved ? (
                      <span className="rounded border border-status-ready-500/30 bg-status-ready-900/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-status-ready-300">
                        resolved
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-sm text-ink-100/95">{c.body}</p>
                  <p className="mt-1 text-[11px] text-ink-200/40">
                    {c.meshName ? `mesh: ${c.meshName} · ` : ''}
                    <span className="font-mono">
                      {c.position.x.toFixed(2)}, {c.position.y.toFixed(2)},{' '}
                      {c.position.z.toFixed(2)}
                    </span>
                  </p>
                </div>
                {!c.resolved ? (
                  <button onClick={() => onResolveComment(c.id)} className="vm-btn-ghost">
                    Resolve
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Dev-only: only visible with ?dev=1 */}
      <DemoChecklist
        project={project}
        activeVersion={activeVersion}
        sceneAnalysis={sceneAnalysis}
        issues={issues}
        comments={comments}
      />

      {/* The refresh-key signal lets later additions hook into the same load
          tick if needed without having to thread state-setters everywhere. */}
      <span className="sr-only" aria-hidden>
        {intelligenceLoading ? 'loading' : 'idle'}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------

/**
 * Status badges share the same shape across the model list, header, and
 * Intelligence Overview. A small live "dot" indicates processing — gives
 * the demo a sense of "something is happening" without spinners.
 */
const STATUS_STYLES: Record<
  ModelVersionStatus,
  { wrapper: string; dot?: string; pulse?: boolean }
> = {
  UPLOADING: {
    wrapper:
      'bg-status-processing-900/40 text-status-processing-300 border-status-processing-500/30',
    dot: 'bg-status-processing-400',
    pulse: true,
  },
  QUEUED: {
    wrapper:
      'bg-status-processing-900/40 text-status-processing-300 border-status-processing-500/30',
    dot: 'bg-status-processing-400',
    pulse: true,
  },
  CONVERTING: {
    wrapper: 'bg-accent-700/30 text-accent-200 border-accent-500/30',
    dot: 'bg-accent-400',
    pulse: true,
  },
  OPTIMIZING: {
    wrapper:
      'bg-status-processing-900/40 text-status-processing-300 border-status-processing-500/30',
    dot: 'bg-status-processing-400',
    pulse: true,
  },
  READY: {
    wrapper: 'bg-status-ready-900/40 text-status-ready-300 border-status-ready-500/30',
    dot: 'bg-status-ready-400',
  },
  FAILED: {
    wrapper:
      'bg-status-failed-900/40 text-status-failed-300 border-status-failed-500/30',
    dot: 'bg-status-failed-400',
  },
};

function statusLabel(
  status: ModelVersionStatus,
  sourceFormat: ModelVersionDto['sourceFormat'],
): string {
  if (status === 'QUEUED' && sourceFormat === 'MAX') return 'Queued for conversion';
  if (status === 'CONVERTING') return 'Converting .max';
  if (status === 'OPTIMIZING') return 'Optimizing';
  if (status === 'UPLOADING') return 'Uploading';
  if (status === 'READY') return 'Ready';
  if (status === 'FAILED') return 'Failed';
  return status;
}

function StatusBadge({
  status,
  sourceFormat,
}: {
  status: ModelVersionStatus;
  sourceFormat: ModelVersionDto['sourceFormat'];
}) {
  const t = STATUS_STYLES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium ${t.wrapper}`}
    >
      {t.dot ? (
        <span
          aria-hidden
          className={`h-1.5 w-1.5 rounded-full ${t.dot} ${t.pulse ? 'animate-pulse' : ''}`}
        />
      ) : null}
      {statusLabel(status, sourceFormat)}
    </span>
  );
}

function ShareLinkCallout({
  activeVersionId,
  shareUrl,
  onCreate,
}: {
  activeVersionId: string | null;
  shareUrl: string | null;
  onCreate: () => Promise<void>;
}) {
  if (!activeVersionId) {
    return (
      <span className="inline-flex items-center gap-2 rounded-md border border-ink-700 bg-ink-800/40 px-3 py-1.5 text-xs text-ink-200/60">
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-status-disabled-400" />
        Client Review Link available when ready
      </span>
    );
  }
  return (
    <button
      onClick={onCreate}
      className="inline-flex items-center gap-1.5 rounded-md bg-status-ready-500 px-3 py-1.5 text-xs font-semibold tracking-tight text-ink-950 shadow-card transition hover:bg-status-ready-400"
    >
      <span aria-hidden>↗</span>
      {shareUrl ? 'Recreate Client Review Link' : 'Create Client Review Link'}
    </button>
  );
}
