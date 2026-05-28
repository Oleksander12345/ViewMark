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
        api.listSceneIssues(focusVersionId),
      ]);
      setSceneAnalysis(analysis);
      setIssues(issuesList);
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
    setError(null);
    try {
      const created = await api.uploadModelVersion(project.id, file);
      setModelVersions((prev) => [created, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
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
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{project.name}</h1>
          {project.description ? (
            <p className="mt-1 text-ink-200/70">{project.description}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-200/65">
            {activeVersion ? (
              <>
                <span>
                  Active v{activeVersion.version}
                </span>
                <span className="text-ink-200/35">·</span>
                <span className="rounded bg-ink-700 px-2 py-0.5 text-[10px] uppercase text-ink-200/80">
                  {activeVersion.sourceFormat}
                </span>
                <span className="text-ink-200/35">·</span>
                <StatusBadge status={activeVersion.status} sourceFormat={activeVersion.sourceFormat} />
              </>
            ) : (
              <span className="text-ink-200/50">No active model yet</span>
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
      <section className="rounded-md border border-ink-700 bg-ink-900/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-medium">Model</h2>
            <p className="mt-0.5 text-xs text-ink-200/55">
              Supported: <span className="text-ink-200/80">GLB</span>,{' '}
              <span className="text-ink-200/80">GLTF</span>,{' '}
              <span className="text-ink-200/80">
                MAX <span className="ml-0.5 rounded bg-purple-500/10 px-1 text-[9px] uppercase text-purple-300">beta</span>
              </span>
              .
            </p>
          </div>
          <label className="cursor-pointer rounded-md bg-white px-3 py-2 text-sm font-medium text-ink-900 hover:bg-ink-200">
            {uploading ? 'Uploading…' : 'Upload .glb / .gltf / .max'}
            <input
              ref={fileInputRef}
              type="file"
              accept=".glb,.gltf,.max,model/gltf-binary,model/gltf+json"
              className="hidden"
              onChange={onUpload}
              disabled={uploading}
            />
          </label>
        </div>

        {showMockNotice ? (
          <p className="mt-3 rounded bg-purple-500/10 px-3 py-2 text-xs text-purple-200">
            Dev only: this project is using a mocked .max conversion result. Real
            conversion needs a Windows host with 3ds Max.
          </p>
        ) : null}

        {error ? <p className="mt-3 text-sm text-red-400">{error}</p> : null}

        <div className="mt-4">
          {modelVersions.length === 0 ? (
            <p className="text-sm text-ink-200/60">
              No model uploaded yet. Drop in a .glb, .gltf, or .max to start a review.
            </p>
          ) : (
            <ul className="divide-y divide-ink-700/70">
              {modelVersions.map((m) => {
                const isActive = m.id === project.activeModelVersionId;
                return (
                  <li key={m.id} className="flex items-start justify-between gap-4 py-2 text-sm">
                    <div>
                      <div>
                        v{m.version} ·{' '}
                        <span className="rounded bg-ink-700 px-1.5 py-0.5 text-[10px] uppercase text-ink-200/80">
                          {m.sourceFormat}
                        </span>{' '}
                        {m.originalFileName}{' '}
                        <span className="text-ink-200/50">
                          ({Math.round(m.originalSize / 1024)} KB)
                        </span>
                        {isActive ? (
                          <span className="ml-2 rounded bg-blue-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blue-300">
                            active
                          </span>
                        ) : null}
                      </div>
                      {m.status === 'FAILED' && m.errorMessage ? (
                        <p className="mt-1 text-xs text-red-300/90">
                          {m.errorMessage}{' '}
                          <button
                            onClick={async () => {
                              await api.reprocessModelVersion(m.id);
                              const updated = await api.getModelVersion(m.id);
                              setModelVersions((prev) =>
                                prev.map((x) => (x.id === updated.id ? updated : x)),
                              );
                            }}
                            className="underline hover:text-red-200"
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
      <section className="rounded-md border border-ink-700 bg-ink-900/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-medium">Client Review Link</h2>
            <p className="mt-0.5 text-xs text-ink-200/55">
              A public viewer URL clients can open without an account. Available
              once the model is ready.
            </p>
          </div>
          <button
            onClick={onCreateShareLink}
            disabled={!project.activeModelVersionId}
            className="rounded-md border border-ink-600 px-3 py-2 text-sm hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {shareUrl ? 'Recreate link' : 'Create share link'}
          </button>
        </div>
        {shareUrl ? (
          <p className="mt-3 break-all rounded-md bg-ink-800 px-3 py-2 text-sm text-ink-200/80">
            {shareUrl} <span className="text-ink-200/50">(copied to clipboard)</span>
          </p>
        ) : null}
      </section>

      {/* ────────── 9. Comments from the viewer ────────── */}
      <section className="rounded-md border border-ink-700 bg-ink-900/50 p-5">
        <h2 className="text-lg font-medium">Client comments</h2>
        <p className="mt-0.5 text-xs text-ink-200/55">
          Notes left on the model in the viewer. Pinned to a mesh + position.
        </p>
        {comments.length === 0 ? (
          <p className="mt-3 text-sm text-ink-200/60">
            No comments yet. Comments appear here as clients drop pins in the viewer.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-ink-700/70">
            {comments.map((c) => (
              <li key={c.id} className="flex items-start justify-between gap-4 py-3">
                <div>
                  <div className="text-sm">
                    <span className="font-medium">{c.authorName ?? 'Anonymous'}</span>{' '}
                    <span className="text-ink-200/50">
                      · {new Date(c.createdAt).toLocaleString()}
                    </span>
                    {c.resolved ? (
                      <span className="ml-2 rounded bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-300">
                        resolved
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-sm text-ink-200/90">{c.body}</p>
                  <p className="mt-1 text-xs text-ink-200/40">
                    {c.meshName ? `mesh: ${c.meshName} · ` : ''}
                    pos:{' '}
                    {`${c.position.x.toFixed(2)}, ${c.position.y.toFixed(2)}, ${c.position.z.toFixed(2)}`}
                  </p>
                </div>
                {!c.resolved ? (
                  <button
                    onClick={() => onResolveComment(c.id)}
                    className="shrink-0 rounded-md border border-ink-600 px-2 py-1 text-xs hover:bg-ink-800"
                  >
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

const STATUS_STYLES: Record<ModelVersionStatus, string> = {
  UPLOADING: 'bg-amber-500/10 text-amber-300',
  QUEUED: 'bg-amber-500/10 text-amber-300',
  CONVERTING: 'bg-purple-500/10 text-purple-300',
  OPTIMIZING: 'bg-amber-500/10 text-amber-300',
  READY: 'bg-emerald-500/10 text-emerald-300',
  FAILED: 'bg-red-500/10 text-red-300',
};

function statusLabel(
  status: ModelVersionStatus,
  sourceFormat: ModelVersionDto['sourceFormat'],
): string {
  if (status === 'QUEUED' && sourceFormat === 'MAX') return 'queued for conversion';
  if (status === 'CONVERTING') return 'converting .max';
  if (status === 'OPTIMIZING') return 'optimizing';
  return status.toLowerCase();
}

function StatusBadge({
  status,
  sourceFormat,
}: {
  status: ModelVersionStatus;
  sourceFormat: ModelVersionDto['sourceFormat'];
}) {
  return (
    <span className={`rounded px-2 py-0.5 text-xs ${STATUS_STYLES[status]}`}>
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
      <span className="rounded-md border border-ink-700 bg-ink-900/40 px-3 py-1.5 text-xs text-ink-200/60">
        Client Review Link available when ready
      </span>
    );
  }
  return (
    <button
      onClick={onCreate}
      className="rounded-md bg-emerald-500/85 px-3 py-1.5 text-xs font-medium text-emerald-50 shadow hover:bg-emerald-500"
    >
      {shareUrl ? 'Recreate Client Review Link' : 'Create Client Review Link'}
    </button>
  );
}
