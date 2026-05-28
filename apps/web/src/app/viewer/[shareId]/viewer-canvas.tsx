'use client';

import type {
  CommentDto,
  ViewerPayloadDto,
  ViewerSceneIssueDto,
} from '@viewmark/contracts';
import {
  addDevHelpers,
  computeSceneBounds,
  createViewerEngine,
  extractSceneMetadata,
  frameCameraOnBounds,
  loadGltfModel,
  pickAnchor,
  projectPins,
  scorePerformance,
  type DevHelpers,
  type PerformanceVerdict,
  type SceneMetadata,
} from '@viewmark/viewer-core';
import type { CommentAnchor } from '@viewmark/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/lib/api';

type Props = { payload: ViewerPayloadDto };

export function ViewerCanvas({ payload }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pinElementsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  // Issue pins are tracked separately so a comment id can't collide with an issue id.
  const issuePinElementsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const sceneRef = useRef<Awaited<ReturnType<typeof createViewerEngine>> | null>(null);
  const helpersRef = useRef<DevHelpers | null>(null);

  const [comments, setComments] = useState<CommentDto[]>(payload.comments);
  const commentsRef = useRef(comments);
  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  const issues = payload.issues;
  const positionedIssues = useMemo(() => issues.filter((i) => i.position != null), [issues]);
  const positionedIssuesRef = useRef(positionedIssues);
  useEffect(() => {
    positionedIssuesRef.current = positionedIssues;
  }, [positionedIssues]);

  const [pendingAnchor, setPendingAnchor] = useState<CommentAnchor | null>(null);
  const [openCommentId, setOpenCommentId] = useState<string | null>(null);
  const [openIssueId, setOpenIssueId] = useState<string | null>(null);
  // Single side panel — tabs swap between Issues and Comments. Replaces
  // the older two-toggle pattern so the HUD stays uncluttered.
  const [panelTab, setPanelTab] = useState<'comments' | 'issues' | null>(null);
  const [loadingProgress, setLoadingProgress] = useState<number | null>(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<SceneMetadata | null>(null);

  // Dev helpers toggle: enabled via ?dev=1 on the URL. Off in production
  // viewer for clients. Reading once at mount is enough — no SSR.
  const devHelpersEnabled = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).has('dev');
  }, []);

  const pointerDownAt = useRef<{ x: number; y: number; t: number } | null>(null);

  useEffect(() => {
    if (!canvasRef.current) return;
    let cancelled = false;
    let observer: ResizeObserver | null = null;

    (async () => {
      try {
        const engine = await createViewerEngine(canvasRef.current!);
        if (cancelled) {
          engine.dispose();
          return;
        }
        sceneRef.current = engine;

        await loadGltfModel(engine.scene, payload.modelVersion.modelUrl, {
          onProgress: (loaded, total) =>
            setLoadingProgress(total > 0 ? loaded / total : null),
        });
        setLoadingProgress(null);

        const bounds = computeSceneBounds(engine.scene);
        frameCameraOnBounds(engine.camera, bounds);

        const meta = extractSceneMetadata(engine.scene);
        setMetadata(meta);

        if (devHelpersEnabled) {
          helpersRef.current = addDevHelpers(engine.scene, bounds, {
            grid: true,
            axes: true,
            boundingBox: true,
          });
        }

        // Per-frame: project comment + issue pins to DOM coordinates without
        // going through React state. Both maps are written imperatively so
        // we stay at ~16 ms/frame regardless of count.
        engine.scene.onBeforeRenderObservable.add(() => {
          const list = commentsRef.current;
          if (list.length && pinElementsRef.current.size) {
            const projected = projectPins(
              engine.scene,
              list.map((c) => ({ id: c.id, position: c.position })),
            );
            for (const p of projected) {
              const el = pinElementsRef.current.get(p.id);
              if (!el) continue;
              if (p.visible) {
                el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%)`;
                el.style.display = '';
              } else {
                el.style.display = 'none';
              }
            }
          }

          const issuesList = positionedIssuesRef.current;
          if (issuesList.length && issuePinElementsRef.current.size) {
            const projected = projectPins(
              engine.scene,
              issuesList.map((i) => ({ id: i.id, position: i.position! })),
            );
            for (const p of projected) {
              const el = issuePinElementsRef.current.get(p.id);
              if (!el) continue;
              if (p.visible) {
                el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%)`;
                el.style.display = '';
              } else {
                el.style.display = 'none';
              }
            }
          }
        });

        observer = new ResizeObserver(() => engine.engine.resize());
        observer.observe(canvasRef.current!);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load model');
      }
    })();

    return () => {
      cancelled = true;
      observer?.disconnect();
      helpersRef.current?.dispose();
      helpersRef.current = null;
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [payload.modelVersion.modelUrl, devHelpersEnabled]);

  const onResetCamera = useCallback(() => {
    const engine = sceneRef.current;
    if (!engine) return;
    // Recompute bounds: if helpers were added they don't count, but a model
    // that animated/streamed in might have new geometry.
    const bounds = computeSceneBounds(engine.scene);
    frameCameraOnBounds(engine.camera, bounds);
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointerDownAt.current = { x: e.clientX, y: e.clientY, t: Date.now() };
  };

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const down = pointerDownAt.current;
      pointerDownAt.current = null;
      if (!down) return;
      const moved =
        Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || Date.now() - down.t > 400;
      if (moved) return; // drag → camera
      if (!sceneRef.current || !payload.allowComments) return;

      const anchor = pickAnchor(sceneRef.current.scene, sceneRef.current.camera);
      if (anchor) setPendingAnchor(anchor);
    },
    [payload.allowComments],
  );

  const submitNewComment = useCallback(
    async (body: string, authorName: string) => {
      if (!pendingAnchor) return;
      const created = await api.createComment(payload.modelVersion.id, {
        body,
        authorName: authorName || null,
        meshName: pendingAnchor.meshName,
        position: pendingAnchor.position,
        normal: pendingAnchor.normal ?? null,
        camera: pendingAnchor.camera ?? null,
      });
      setComments((prev) => [...prev, created]);
      setPendingAnchor(null);
    },
    [payload.modelVersion.id, pendingAnchor],
  );

  const openComment = openCommentId
    ? comments.find((c) => c.id === openCommentId) ?? null
    : null;
  const openIssue = openIssueId ? issues.find((i) => i.id === openIssueId) ?? null : null;

  const registerPinRef = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) pinElementsRef.current.set(id, el);
    else pinElementsRef.current.delete(id);
  };

  const registerIssuePinRef = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) issuePinElementsRef.current.set(id, el);
    else issuePinElementsRef.current.delete(id);
  };

  const verdict = useMemo<PerformanceVerdict | null>(
    () => (metadata ? scorePerformance(metadata) : null),
    [metadata],
  );

  return (
    <div className="relative h-full w-full">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full touch-none outline-none"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
      />

      <div
        ref={overlayRef}
        className="pointer-events-none absolute inset-0"
        aria-hidden={false}
      >
        {comments.map((c) => (
          <button
            key={c.id}
            ref={registerPinRef(c.id)}
            style={{ display: 'none', left: 0, top: 0 }}
            onClick={() => setOpenCommentId(c.id)}
            className={`pointer-events-auto absolute rounded-full px-2 py-1 text-xs font-semibold shadow ring-2 ring-white/80 ${
              c.resolved ? 'bg-emerald-500/90 text-white' : 'bg-amber-400/95 text-black'
            }`}
            title={c.body}
          >
            {(c.authorName ?? 'A').slice(0, 1).toUpperCase()}
          </button>
        ))}
        {positionedIssues.map((issue) => (
          <button
            key={issue.id}
            ref={registerIssuePinRef(issue.id)}
            style={{ display: 'none', left: 0, top: 0 }}
            onClick={() => {
              setOpenIssueId(issue.id);
              setPanelTab(null);
            }}
            className={`pointer-events-auto absolute h-5 w-5 rounded-sm shadow ring-2 ring-white/80 ${ISSUE_PIN_STYLES[issue.severity]}`}
            title={issue.title}
          >
            <span className="sr-only">{issue.title}</span>
          </button>
        ))}
      </div>

      <div className="pointer-events-none absolute left-4 top-4 rounded-md bg-black/60 px-3 py-2 text-sm text-white/90">
        <div className="font-medium">{payload.projectName}</div>
        <div className="text-xs text-white/60">
          v{payload.modelVersion.version} · {payload.modelVersion.sourceFormat}
        </div>
      </div>

      <div className="pointer-events-none absolute right-4 top-4 flex flex-col items-end gap-2">
        <div className="pointer-events-auto inline-flex overflow-hidden rounded-md shadow ring-1 ring-black/10">
          <HudButton onClick={onResetCamera} title="Re-center camera around the model">
            Reset camera
          </HudButton>
          <HudButton
            onClick={() => setPanelTab((t) => (t === 'comments' ? null : 'comments'))}
            active={panelTab === 'comments'}
            title="Client comments left on this model"
          >
            <span>Comments</span>
            <HudCount value={comments.length} />
          </HudButton>
          {issues.length > 0 ? (
            <HudButton
              onClick={() => setPanelTab((t) => (t === 'issues' ? null : 'issues'))}
              active={panelTab === 'issues'}
              title="Design QA issues detected by ViewMark"
            >
              <span>Issues</span>
              <HudCount value={issues.length} tone="amber" />
            </HudButton>
          ) : null}
        </div>
        {devHelpersEnabled ? (
          <span className="pointer-events-none rounded bg-purple-500/30 px-2 py-0.5 text-[10px] uppercase tracking-wide text-purple-100">
            dev helpers on
          </span>
        ) : null}
      </div>

      {metadata && verdict ? <SceneHealthPanel meta={metadata} verdict={verdict} /> : null}

      {loadingProgress !== null ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/60 text-white/80">
          Loading model… {Math.round(loadingProgress * 100)}%
        </div>
      ) : null}
      {loadError ? (
        <div className="absolute inset-0 flex items-center justify-center bg-black/70 text-white">
          <div className="max-w-md text-center">
            <div className="font-medium">Failed to load model</div>
            <div className="mt-2 text-sm text-white/60">{loadError}</div>
          </div>
        </div>
      ) : null}

      {pendingAnchor ? (
        <NewCommentPanel
          anchor={pendingAnchor}
          onCancel={() => setPendingAnchor(null)}
          onSubmit={submitNewComment}
        />
      ) : null}

      {openComment ? (
        <CommentPopover comment={openComment} onClose={() => setOpenCommentId(null)} />
      ) : null}

      {openIssue ? (
        <IssuePopover issue={openIssue} onClose={() => setOpenIssueId(null)} />
      ) : null}

      {panelTab ? (
        <SidePanel
          tab={panelTab}
          onTabChange={setPanelTab}
          onClose={() => setPanelTab(null)}
          comments={comments}
          issues={issues}
          allowComments={payload.allowComments}
          onOpenComment={(id) => {
            setPanelTab(null);
            setOpenCommentId(id);
          }}
          onOpenIssue={(id) => {
            setPanelTab(null);
            setOpenIssueId(id);
          }}
        />
      ) : null}
    </div>
  );
}

function HudButton({
  onClick,
  active,
  title,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition ${
        active
          ? 'bg-ink-900 text-white'
          : 'bg-white/95 text-ink-900 hover:bg-white'
      }`}
    >
      {children}
    </button>
  );
}

function HudCount({ value, tone = 'neutral' }: { value: number; tone?: 'neutral' | 'amber' }) {
  const cls =
    tone === 'amber'
      ? 'bg-amber-400/90 text-ink-900'
      : 'bg-black/15 text-current';
  return (
    <span className={`rounded px-1.5 text-[10px] font-semibold ${cls}`}>{value}</span>
  );
}

const TIER_STYLES = {
  good: 'bg-emerald-500/20 text-emerald-200 ring-emerald-400/40',
  medium: 'bg-amber-500/20 text-amber-100 ring-amber-400/40',
  heavy: 'bg-red-500/25 text-red-100 ring-red-400/40',
} as const;

const ISSUE_PIN_STYLES: Record<ViewerSceneIssueDto['severity'], string> = {
  INFO: 'bg-blue-400',
  WARNING: 'bg-amber-400',
  CRITICAL: 'bg-red-500',
};

const ISSUE_BADGE_STYLES: Record<ViewerSceneIssueDto['severity'], string> = {
  INFO: 'bg-blue-500/15 text-blue-200 ring-blue-400/30',
  WARNING: 'bg-amber-500/20 text-amber-200 ring-amber-400/30',
  CRITICAL: 'bg-red-500/25 text-red-100 ring-red-400/40',
};

/**
 * Unified side panel. Tabs let a client jump between issues and comments
 * without juggling two HUD toggles. Empty states explain how to interact
 * (drop a comment by clicking the model, etc.) so a first-time visitor
 * isn't staring at a blank list.
 */
function SidePanel({
  tab,
  onTabChange,
  onClose,
  comments,
  issues,
  allowComments,
  onOpenComment,
  onOpenIssue,
}: {
  tab: 'comments' | 'issues';
  onTabChange: (t: 'comments' | 'issues') => void;
  onClose: () => void;
  comments: CommentDto[];
  issues: ViewerSceneIssueDto[];
  allowComments: boolean;
  onOpenComment: (id: string) => void;
  onOpenIssue: (id: string) => void;
}) {
  return (
    <div className="absolute right-4 top-16 w-[min(360px,90vw)] rounded-lg bg-ink-900/95 shadow-2xl ring-1 ring-white/10">
      <div className="flex items-center justify-between px-4 pt-3">
        <div className="inline-flex overflow-hidden rounded-md border border-white/15">
          <PanelTab active={tab === 'comments'} onClick={() => onTabChange('comments')}>
            Comments
            <span className="ml-1.5 rounded bg-white/10 px-1 text-[10px] font-semibold">
              {comments.length}
            </span>
          </PanelTab>
          <PanelTab active={tab === 'issues'} onClick={() => onTabChange('issues')}>
            Issues
            <span className="ml-1.5 rounded bg-white/10 px-1 text-[10px] font-semibold">
              {issues.length}
            </span>
          </PanelTab>
        </div>
        <button
          onClick={onClose}
          aria-label="Close panel"
          className="text-xs text-white/60 hover:text-white"
        >
          Close
        </button>
      </div>

      <div className="max-h-[60vh] overflow-y-auto px-4 pb-3 pt-2">
        {tab === 'issues' ? (
          issues.length === 0 ? (
            <PanelEmpty
              title="No design issues detected."
              body="The deterministic scene analyzer flagged nothing on this model."
            />
          ) : (
            <ul className="divide-y divide-white/10">
              {issues.map((issue) => (
                <li key={issue.id}>
                  <button
                    onClick={() => onOpenIssue(issue.id)}
                    className="w-full py-2 text-left hover:bg-white/5"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ring-1 ${ISSUE_BADGE_STYLES[issue.severity]}`}
                      >
                        {issue.severity}
                      </span>
                      <span className="text-sm font-medium text-white">{issue.title}</span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-white/65">{issue.description}</p>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : comments.length === 0 ? (
          <PanelEmpty
            title="No comments yet."
            body={
              allowComments
                ? 'Click anywhere on the model to leave a comment. Pins appear on the scene for the designer to review.'
                : 'The designer hasn’t opened comments for this review link.'
            }
          />
        ) : (
          <ul className="divide-y divide-white/10">
            {comments.map((c) => (
              <li key={c.id}>
                <button
                  onClick={() => onOpenComment(c.id)}
                  className="w-full py-2 text-left hover:bg-white/5"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${
                        c.resolved ? 'bg-emerald-500/80 text-white' : 'bg-amber-400/95 text-black'
                      }`}
                    >
                      {(c.authorName ?? 'A').slice(0, 1).toUpperCase()}
                    </span>
                    <span className="text-sm font-medium text-white">
                      {c.authorName ?? 'Anonymous'}
                    </span>
                    {c.resolved ? (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-emerald-200">
                        resolved
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-white/65">{c.body}</p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function PanelTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center px-2.5 py-1 text-xs ${
        active ? 'bg-white/15 text-white' : 'text-white/60 hover:bg-white/5 hover:text-white/85'
      }`}
    >
      {children}
    </button>
  );
}

function PanelEmpty({ title, body }: { title: string; body: string }) {
  return (
    <div className="py-6 text-center">
      <p className="text-sm font-medium text-white/85">{title}</p>
      <p className="mx-auto mt-1 max-w-[240px] text-xs text-white/55">{body}</p>
    </div>
  );
}

function IssuePopover({
  issue,
  onClose,
}: {
  issue: ViewerSceneIssueDto;
  onClose: () => void;
}) {
  return (
    <div className="absolute right-6 top-32 w-[min(380px,90vw)] rounded-lg bg-ink-900/95 p-4 shadow-2xl ring-1 ring-white/10">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span
            className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ring-1 ${ISSUE_BADGE_STYLES[issue.severity]}`}
          >
            {issue.severity}
          </span>
          <span className="text-sm font-medium text-white">{issue.title}</span>
        </div>
        <button onClick={onClose} className="text-xs text-white/60 hover:text-white">
          Close
        </button>
      </div>
      <p className="mt-2 text-sm text-white/90">{issue.description}</p>
      <p className="mt-2 font-mono text-[10px] text-white/40">
        {issue.type}
        {issue.meshName ? ` · mesh: ${issue.meshName}` : ''}
      </p>
    </div>
  );
}

function SceneHealthPanel({
  meta,
  verdict,
}: {
  meta: SceneMetadata;
  verdict: PerformanceVerdict;
}) {
  return (
    <div className="pointer-events-none absolute bottom-4 right-4 w-[min(320px,90vw)] rounded-lg bg-black/65 p-3 text-xs text-white/85 ring-1 ring-white/10 backdrop-blur">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium text-white">Scene health</div>
        <span
          className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ring-1 ${TIER_STYLES[verdict.tier]}`}
        >
          {verdict.tier}
        </span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <span className="text-white/55">Meshes</span>
        <span className="text-right">{meta.renderableMeshCount.toLocaleString('en-US')}</span>
        <span className="text-white/55">Materials</span>
        <span className="text-right">{meta.materialCount.toLocaleString('en-US')}</span>
        <span className="text-white/55">Triangles</span>
        <span className="text-right">~ {meta.triangleCount.toLocaleString('en-US')}</span>
        <span className="text-white/55">Bounds</span>
        <span className="text-right">
          {meta.bounds.size.x.toFixed(2)} × {meta.bounds.size.y.toFixed(2)} ×{' '}
          {meta.bounds.size.z.toFixed(2)}
        </span>
      </div>
      <p className="mt-2 text-[10px] text-white/55">{verdict.reason}</p>
    </div>
  );
}

function NewCommentPanel({
  anchor,
  onSubmit,
  onCancel,
}: {
  anchor: CommentAnchor;
  onSubmit: (body: string, authorName: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [body, setBody] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="absolute bottom-6 left-1/2 w-[min(420px,90vw)] -translate-x-1/2 rounded-lg bg-ink-900/95 p-4 shadow-2xl ring-1 ring-white/10">
      <div className="text-sm font-medium text-white">New comment</div>
      <p className="mt-1 text-xs text-white/60">
        {anchor.meshName ? `mesh: ${anchor.meshName} · ` : ''}
        pos:{' '}
        {`${anchor.position.x.toFixed(2)}, ${anchor.position.y.toFixed(2)}, ${anchor.position.z.toFixed(2)}`}
      </p>
      <input
        value={authorName}
        onChange={(e) => setAuthorName(e.target.value)}
        placeholder="Your name (optional)"
        className="mt-3 w-full rounded-md border border-ink-600 bg-ink-800 px-3 py-2 text-sm text-white outline-none focus:border-white"
      />
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={3}
        placeholder="Leave a note for the designer…"
        className="mt-2 w-full rounded-md border border-ink-600 bg-ink-800 px-3 py-2 text-sm text-white outline-none focus:border-white"
      />
      {error ? <p className="mt-2 text-xs text-red-300">{error}</p> : null}
      <div className="mt-3 flex justify-end gap-2">
        <button
          onClick={onCancel}
          className="rounded-md border border-ink-600 px-3 py-1.5 text-sm text-white/80 hover:bg-ink-800"
        >
          Cancel
        </button>
        <button
          disabled={busy || !body.trim()}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onSubmit(body.trim(), authorName.trim());
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Failed to post comment');
            } finally {
              setBusy(false);
            }
          }}
          className="rounded-md bg-white px-3 py-1.5 text-sm font-medium text-ink-900 hover:bg-ink-200 disabled:opacity-50"
        >
          {busy ? 'Posting…' : 'Post'}
        </button>
      </div>
    </div>
  );
}

function CommentPopover({ comment, onClose }: { comment: CommentDto; onClose: () => void }) {
  return (
    <div className="absolute right-6 top-16 w-[min(360px,90vw)] rounded-lg bg-ink-900/95 p-4 shadow-2xl ring-1 ring-white/10">
      <div className="flex items-center justify-between">
        <div className="text-sm font-medium text-white">
          {comment.authorName ?? 'Anonymous'}{' '}
          {comment.resolved ? (
            <span className="ml-2 rounded bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
              resolved
            </span>
          ) : null}
        </div>
        <button onClick={onClose} className="rounded text-xs text-white/60 hover:text-white">
          Close
        </button>
      </div>
      <p className="mt-2 text-sm text-white/90">{comment.body}</p>
      <p className="mt-2 text-xs text-white/40">{new Date(comment.createdAt).toLocaleString()}</p>
    </div>
  );
}
