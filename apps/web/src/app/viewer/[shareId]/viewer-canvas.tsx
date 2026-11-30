'use client';

import type {
  CommentDto,
  ViewerPayloadDto,
  PreviewPayloadDto,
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

import { useViewerComments } from './use-viewer-comments';

type Props = {
  payload: ViewerPayloadDto | PreviewPayloadDto;
  initialCommentId?: string;
  initialIssueId?: string;
};

export function ViewerCanvas({ payload, initialCommentId, initialIssueId }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pinElementsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  // Issue pins are tracked separately so a comment id can't collide with an issue id.
  const issuePinElementsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const sceneRef = useRef<Awaited<ReturnType<typeof createViewerEngine>> | null>(null);
  const helpersRef = useRef<DevHelpers | null>(null);

  const [comments, setComments] = useViewerComments(payload);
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

  const [placingComment, setPlacingComment] = useState(false);
  const [pickMissed, setPickMissed] = useState(false);
  const [pendingAnchor, setPendingAnchor] = useState<CommentAnchor | null>(null);
  const [openCommentId, setOpenCommentId] = useState<string | null>(initialCommentId ?? null);
  const [openIssueId, setOpenIssueId] = useState<string | null>(initialIssueId ?? null);
  // Single side panel — tabs swap between Issues and Comments. Replaces
  // the older two-toggle pattern so the HUD stays uncluttered.
  const [panelTab, setPanelTab] = useState<'comments' | 'issues' | null>(null);
  const [loadingProgress, setLoadingProgress] = useState<number | null>(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<SceneMetadata | null>(null);
  const initialFocus = useRef(payload.comments.find((comment) => comment.id === initialCommentId));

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
        const engine = await createViewerEngine(canvasRef.current!, { preferWebGPU: false });
        if (cancelled) {
          engine.dispose();
          return;
        }
        sceneRef.current = engine;

        await loadGltfModel(engine.scene, payload.modelVersion.modelUrl, {
          onProgress: (loaded, total) => setLoadingProgress(total > 0 ? loaded / total : null),
        });
        if (cancelled) return;
        setLoadingProgress(null);

        const bounds = computeSceneBounds(engine.scene);
        frameCameraOnBounds(engine.camera, bounds);
        const focus = initialFocus.current;
        if (focus) {
          const { camera } = engine;
          const target = focus.camera?.target ?? { ...focus.position, x: -focus.position.x };
          camera.setTarget(camera.target.clone().set(target.x, target.y, target.z));
          if (focus.camera) {
            const { x, y, z } = focus.camera.position;
            camera.setPosition(camera.position.clone().set(x, y, z));
          }
        }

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
              list.map((c) => ({
                id: c.id,
                position: c.camera ? c.position : { ...c.position, x: -c.position.x },
              })),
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
              issuesList.map((i) => ({
                id: i.id,
                // The Babylon glTF root mirrors X. Analyzer positions use glTF space.
                position: { ...i.position!, x: -i.position!.x },
              })),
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
      if (!sceneRef.current || !payload.allowComments || !placingComment || pendingAnchor) return;

      const anchor = pickAnchor(sceneRef.current.scene, sceneRef.current.camera);
      setPickMissed(!anchor);
      if (anchor) {
        setPendingAnchor(anchor);
        setPlacingComment(false);
      }
    },
    [payload.allowComments, pendingAnchor, placingComment],
  );

  const submitNewComment = useCallback(
    async (body: string, authorName: string) => {
      if (!pendingAnchor || !payload.shareId) return;
      const created = await api.createShareComment(payload.shareId, payload.modelVersion.id, {
        body,
        authorName: authorName || null,
        meshName: pendingAnchor.meshName,
        position: pendingAnchor.position,
        normal: pendingAnchor.normal ?? null,
        camera: pendingAnchor.camera ?? null,
      });
      setComments((prev) => [...prev.filter((item) => item.id !== created.id), created]);
      setPendingAnchor(null);
    },
    [payload.shareId, payload.modelVersion.id, pendingAnchor, setComments],
  );

  const submitReply = useCallback(
    async (commentId: string, body: string, authorName: string) => {
      if (!payload.shareId) return;
      const reply = await api.addShareReply(payload.shareId, commentId, {
        body,
        authorName: authorName || null,
      });
      setComments((prev) =>
        prev.map((comment) =>
          comment.id === commentId
            ? {
                ...comment,
                replies: [...comment.replies.filter((item) => item.id !== reply.id), reply],
              }
            : comment,
        ),
      );
    },
    [payload.shareId, setComments],
  );

  const openComment = openCommentId ? (comments.find((c) => c.id === openCommentId) ?? null) : null;
  const openIssue = openIssueId ? (issues.find((i) => i.id === openIssueId) ?? null) : null;
  const selectedPosition = openIssue?.position;
  useEffect(() => {
    if (!metadata || !selectedPosition) return;
    const { x, y, z } = selectedPosition;
    const camera = sceneRef.current?.camera;
    if (camera) {
      const { alpha, beta, radius } = camera;
      camera.setTarget(camera.target.clone().set(-x, y, z));
      camera.alpha = alpha;
      camera.beta = beta;
      camera.radius = radius;
    }
  }, [metadata, selectedPosition]);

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

      <div ref={overlayRef} className="pointer-events-none absolute inset-0" aria-hidden={false}>
        {comments.map((c) => (
          <button
            key={c.id}
            ref={registerPinRef(c.id)}
            style={{ display: 'none', left: 0, top: 0 }}
            onClick={() => setOpenCommentId(c.id)}
            className={`pointer-events-auto absolute h-7 w-7 rounded-full text-xs font-semibold shadow-elevated ring-2 ring-white/85 transition hover:scale-110 ${
              c.resolved
                ? 'bg-status-ready-500/95 text-white'
                : 'bg-status-processing-400 text-ink-950'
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
            className={`pointer-events-auto absolute rotate-45 shadow-elevated transition hover:scale-110 ${ISSUE_PIN_STYLES[issue.severity]} ${
              openIssue?.position
                ? issue.id === openIssueId
                  ? 'z-10 h-7 w-7 ring-4 ring-white'
                  : 'invisible h-5 w-5'
                : 'h-5 w-5 ring-2 ring-white/85'
            }`}
            aria-pressed={issue.id === openIssueId}
            aria-label={`Marker for ${issue.title}${issue.meshName ? ` · ${issue.meshName}` : ''}`}
            title={issue.title}
          >
            <span className="sr-only">{issue.title}</span>
          </button>
        ))}
      </div>

      <div className="pointer-events-none absolute left-4 top-4 max-w-xs rounded-md border border-white/5 bg-black/65 px-3 py-2 text-sm text-white/90 shadow-elevated backdrop-blur">
        <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.18em] text-white/45">
          <span
            aria-hidden
            className="inline-flex h-4 w-4 items-center justify-center rounded-sm bg-gradient-to-br from-accent-500/80 to-accent-700/80 font-mono text-[9px] font-semibold text-white"
          >
            VM
          </span>
          {payload.shareId ? 'Client Review' : 'Private Preview'}
        </div>
        <div className="mt-1 truncate font-semibold text-white">{payload.projectName}</div>
        <div className="font-mono text-[11px] text-white/55">
          v{payload.modelVersion.version} · {payload.modelVersion.sourceFormat}
        </div>
      </div>

      <div className="pointer-events-none absolute right-4 top-4 flex flex-col items-end gap-2">
        <div className="pointer-events-auto inline-flex divide-x divide-black/15 overflow-hidden rounded-md bg-white/95 shadow-elevated ring-1 ring-black/10 backdrop-blur">
          <HudButton onClick={onResetCamera} title="Re-center camera around the model">
            <span aria-hidden className="text-ink-500">
              ⤺
            </span>
            Reset
          </HudButton>
          {payload.allowComments && metadata ? (
            <HudButton
              onClick={() => {
                setPickMissed(false);
                setPlacingComment((value) => !value);
              }}
              active={placingComment}
              title="Place a comment on the model surface"
            >
              {placingComment ? 'Cancel pin' : 'Add pin'}
            </HudButton>
          ) : null}
          <HudButton
            onClick={() => setPanelTab((t) => (t === 'comments' ? null : 'comments'))}
            active={panelTab === 'comments'}
            title="Client comments left on this model"
          >
            Comments
            <HudCount value={comments.length} />
          </HudButton>
          {issues.length > 0 ? (
            <HudButton
              onClick={() => setPanelTab((t) => (t === 'issues' ? null : 'issues'))}
              active={panelTab === 'issues'}
              title="Design QA issues detected by ViewMark"
            >
              Issues
              <HudCount value={issues.length} tone="amber" />
            </HudButton>
          ) : null}
        </div>
        {placingComment ? (
          <p role="status" className="rounded-md bg-black/70 px-2 py-1 text-xs text-white">
            {pickMissed
              ? 'No surface hit. Try another point on the model.'
              : 'Select a point on the model.'}
          </p>
        ) : null}
        {devHelpersEnabled ? (
          <span className="pointer-events-none rounded border border-accent-400/30 bg-accent-500/20 px-2 py-0.5 text-[10px] uppercase tracking-wide text-accent-100 shadow-card backdrop-blur">
            dev helpers on
          </span>
        ) : null}
      </div>

      {metadata && verdict ? <SceneHealthPanel meta={metadata} verdict={verdict} /> : null}

      {loadingProgress !== null ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-ink-950/70 backdrop-blur-sm">
          <div className="rounded-md border border-white/10 bg-ink-900/80 px-4 py-3 text-center shadow-elevated">
            <div className="flex items-center gap-2 text-sm text-white/85">
              <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-accent-400" />
              Loading 3D scene
            </div>
            <div className="mt-1 font-mono text-xs text-white/55">
              {Math.round(loadingProgress * 100)}%
            </div>
          </div>
        </div>
      ) : null}
      {loadError ? (
        <div className="absolute inset-0 flex items-center justify-center bg-ink-950/85 text-white">
          <div className="max-w-md rounded-md border border-severity-critical-500/30 bg-severity-critical-900/40 px-5 py-4 text-center shadow-elevated">
            <div className="text-sm font-medium text-severity-critical-50">
              Failed to load the 3D scene
            </div>
            <div className="mt-2 text-xs text-white/65">{loadError}</div>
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
        <CommentPopover
          comment={openComment}
          allowReplies={payload.allowComments}
          onClose={() => setOpenCommentId(null)}
          onSubmitReply={submitReply}
        />
      ) : null}

      {openIssue ? <IssuePopover issue={openIssue} onClose={() => setOpenIssueId(null)} /> : null}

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
        active ? 'bg-ink-900 text-white' : 'text-ink-900 hover:bg-ink-50'
      }`}
    >
      {children}
    </button>
  );
}

function HudCount({ value, tone = 'neutral' }: { value: number; tone?: 'neutral' | 'amber' }) {
  const cls =
    tone === 'amber' ? 'bg-status-processing-400 text-ink-950' : 'bg-ink-700/15 text-current';
  return (
    <span
      className={`min-w-[1.25rem] rounded px-1.5 text-center text-[10px] font-semibold tabular-nums ${cls}`}
    >
      {value}
    </span>
  );
}

const TIER_STYLES = {
  good: 'bg-status-ready-900/40 text-status-ready-300 ring-status-ready-500/40',
  medium: 'bg-status-processing-900/40 text-status-processing-300 ring-status-processing-500/40',
  heavy: 'bg-severity-critical-900/40 text-severity-critical-300 ring-severity-critical-500/40',
} as const;

const ISSUE_PIN_STYLES: Record<ViewerSceneIssueDto['severity'], string> = {
  INFO: 'bg-severity-info-500',
  WARNING: 'bg-severity-warning-500',
  CRITICAL: 'bg-severity-critical-500',
};

const ISSUE_BADGE_STYLES: Record<ViewerSceneIssueDto['severity'], string> = {
  INFO: 'bg-severity-info-900/40 text-severity-info-300 ring-severity-info-500/30',
  WARNING: 'bg-severity-warning-900/40 text-severity-warning-300 ring-severity-warning-500/30',
  CRITICAL: 'bg-severity-critical-900/40 text-severity-critical-300 ring-severity-critical-500/35',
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
    <div className="absolute right-4 top-16 w-[min(380px,92vw)] overflow-hidden rounded-card border border-white/10 bg-ink-900/90 shadow-elevated ring-1 ring-inset ring-white/5 backdrop-blur">
      <div className="flex items-center justify-between border-b border-white/5 px-3 pb-2 pt-2.5">
        <div className="inline-flex overflow-hidden rounded-md bg-ink-950/60 ring-1 ring-inset ring-white/5">
          <PanelTab active={tab === 'comments'} onClick={() => onTabChange('comments')}>
            Comments
            <PanelTabCount value={comments.length} active={tab === 'comments'} />
          </PanelTab>
          <PanelTab active={tab === 'issues'} onClick={() => onTabChange('issues')}>
            Issues
            <PanelTabCount value={issues.length} active={tab === 'issues'} tone="amber" />
          </PanelTab>
        </div>
        <button
          onClick={onClose}
          aria-label="Close panel"
          className="rounded p-1 text-white/55 transition hover:bg-white/5 hover:text-white"
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className="h-3.5 w-3.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>

      <div className="max-h-[60vh] overflow-y-auto p-3">
        {tab === 'issues' ? (
          issues.length === 0 ? (
            <PanelEmpty
              title="No design issues detected"
              body="The deterministic scene analyzer flagged nothing on this model."
            />
          ) : (
            <ul className="space-y-1.5">
              {issues.map((issue) => (
                <li key={issue.id}>
                  <button
                    onClick={() => onOpenIssue(issue.id)}
                    className="w-full rounded-md border border-white/5 bg-ink-950/40 px-3 py-2 text-left transition hover:border-white/10 hover:bg-ink-800/60"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ${ISSUE_BADGE_STYLES[issue.severity]}`}
                      >
                        {issue.severity}
                      </span>
                      <span className="truncate text-sm font-medium text-white">{issue.title}</span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-white/65">{issue.description}</p>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : comments.length === 0 ? (
          <PanelEmpty
            title="No comments yet"
            body={
              allowComments
                ? 'Choose Add pin, then select a point on the model.'
                : "The designer hasn't opened comments for this review link."
            }
          />
        ) : (
          <ul className="space-y-1.5">
            {comments.map((c) => (
              <li key={c.id}>
                <button
                  onClick={() => onOpenComment(c.id)}
                  className="w-full rounded-md border border-white/5 bg-ink-950/40 px-3 py-2 text-left transition hover:border-white/10 hover:bg-ink-800/60"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${
                        c.resolved
                          ? 'bg-status-ready-500/85 text-white'
                          : 'bg-status-processing-400 text-ink-950'
                      }`}
                    >
                      {(c.authorName ?? 'A').slice(0, 1).toUpperCase()}
                    </span>
                    <span className="text-sm font-medium text-white">
                      {c.authorName ?? 'Anonymous'}
                    </span>
                    {c.resolved ? (
                      <span className="rounded bg-status-ready-900/40 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-status-ready-300">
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

function PanelTabCount({
  value,
  active,
  tone,
}: {
  value: number;
  active: boolean;
  tone?: 'amber';
}) {
  const cls = active
    ? tone === 'amber'
      ? 'bg-status-processing-400 text-ink-950'
      : 'bg-white/15 text-white'
    : 'bg-white/5 text-white/60';
  return (
    <span
      className={`ml-1.5 inline-block min-w-[1rem] rounded px-1 text-center text-[10px] font-semibold tabular-nums ${cls}`}
    >
      {value}
    </span>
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
      className={`inline-flex items-center px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide transition ${
        active ? 'bg-white/10 text-white' : 'text-white/55 hover:bg-white/5 hover:text-white/85'
      }`}
    >
      {children}
    </button>
  );
}

function PanelEmpty({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-md border border-dashed border-white/10 bg-ink-950/40 px-4 py-6 text-center">
      <p className="text-sm font-medium text-white/85">{title}</p>
      <p className="mx-auto mt-1 max-w-[260px] text-xs text-white/55">{body}</p>
    </div>
  );
}

function IssuePopover({ issue, onClose }: { issue: ViewerSceneIssueDto; onClose: () => void }) {
  return (
    <div className="absolute right-6 top-32 w-[min(380px,90vw)] rounded-card border border-white/10 bg-ink-900/90 p-4 shadow-elevated ring-1 ring-inset ring-white/5 backdrop-blur">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ${ISSUE_BADGE_STYLES[issue.severity]}`}
          >
            {issue.severity}
          </span>
          <span className="text-sm font-medium text-white">{issue.title}</span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className="rounded p-1 text-white/55 transition hover:bg-white/5 hover:text-white"
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className="h-3.5 w-3.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <p className="mt-2.5 text-sm leading-relaxed text-white/90">{issue.description}</p>
      <p className="mt-3 font-mono text-[10px] text-white/40">
        {issue.type}
        {issue.meshName ? ` · ${issue.meshName}` : ''}
      </p>
    </div>
  );
}

function SceneHealthPanel({ meta, verdict }: { meta: SceneMetadata; verdict: PerformanceVerdict }) {
  const tierLabel = verdict.tier[0]!.toUpperCase() + verdict.tier.slice(1);
  return (
    <div className="pointer-events-none absolute bottom-4 right-4 w-[min(340px,90vw)] rounded-card border border-white/10 bg-ink-950/65 p-3.5 text-xs text-white/85 shadow-elevated ring-1 ring-inset ring-white/5 backdrop-blur">
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold tracking-tight text-white">Scene Health</div>
        <span
          className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ${TIER_STYLES[verdict.tier]}`}
        >
          {tierLabel}
        </span>
      </div>
      <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
        <dt className="text-white/45">Meshes</dt>
        <dd className="text-right font-mono tabular-nums text-white/90">
          {meta.renderableMeshCount.toLocaleString('en-US')}
        </dd>
        <dt className="text-white/45">Materials</dt>
        <dd className="text-right font-mono tabular-nums text-white/90">
          {meta.materialCount.toLocaleString('en-US')}
        </dd>
        <dt className="text-white/45">Triangles</dt>
        <dd className="text-right font-mono tabular-nums text-white/90">
          ~{meta.triangleCount.toLocaleString('en-US')}
        </dd>
        <dt className="text-white/45">Bounds</dt>
        <dd className="text-right font-mono tabular-nums text-white/90">
          {meta.bounds.size.x.toFixed(2)} × {meta.bounds.size.y.toFixed(2)} ×{' '}
          {meta.bounds.size.z.toFixed(2)}
        </dd>
      </dl>
      <p className="mt-2.5 border-t border-white/5 pt-2 text-[10px] leading-relaxed text-white/55">
        Rendering complexity estimate based on scene statistics. Design QA checks placement
        independently. {verdict.reason}
      </p>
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
    <div className="absolute bottom-6 left-1/2 w-[min(440px,92vw)] -translate-x-1/2 rounded-card border border-white/10 bg-ink-900/90 p-4 shadow-elevated ring-1 ring-inset ring-white/5 backdrop-blur">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-status-processing-400 text-[10px] font-bold text-ink-950"
        >
          +
        </span>
        <div className="text-sm font-semibold text-white">New comment</div>
      </div>
      <p className="mt-1 text-xs text-white/55">
        {anchor.meshName ? `mesh: ${anchor.meshName} · ` : ''}
        <span className="font-mono">
          {anchor.position.x.toFixed(2)}, {anchor.position.y.toFixed(2)},{' '}
          {anchor.position.z.toFixed(2)}
        </span>
      </p>
      <input
        value={authorName}
        onChange={(e) => setAuthorName(e.target.value)}
        placeholder="Your name (optional)"
        className="mt-3 w-full rounded-md border border-white/10 bg-ink-950/60 px-3 py-2 text-sm text-white outline-none placeholder:text-white/35 focus:border-accent-400/60 focus:ring-1 focus:ring-accent-400/30"
      />
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={3}
        placeholder="Leave a note for the designer…"
        className="mt-2 w-full rounded-md border border-white/10 bg-ink-950/60 px-3 py-2 text-sm text-white outline-none placeholder:text-white/35 focus:border-accent-400/60 focus:ring-1 focus:ring-accent-400/30"
      />
      {error ? (
        <p className="mt-2 rounded border border-severity-critical-500/30 bg-severity-critical-900/30 px-2 py-1 text-xs text-severity-critical-300">
          {error}
        </p>
      ) : null}
      <div className="mt-3 flex justify-end gap-2">
        <button
          onClick={onCancel}
          className="rounded-md px-3 py-1.5 text-sm text-white/70 transition hover:bg-white/5 hover:text-white"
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
          className="rounded-md bg-white px-3 py-1.5 text-sm font-semibold text-ink-900 transition hover:bg-ink-100 disabled:opacity-50"
        >
          {busy ? 'Posting…' : 'Post comment'}
        </button>
      </div>
    </div>
  );
}

function CommentPopover({
  comment,
  allowReplies,
  onClose,
  onSubmitReply,
}: {
  comment: CommentDto;
  allowReplies: boolean;
  onClose: () => void;
  onSubmitReply: (commentId: string, body: string, authorName: string) => Promise<void>;
}) {
  return (
    <div className="absolute right-6 top-16 max-h-[min(620px,calc(100vh-7rem))] w-[min(380px,90vw)] overflow-y-auto rounded-card border border-white/10 bg-ink-900/90 p-4 shadow-elevated ring-1 ring-inset ring-white/5 backdrop-blur">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold ${
              comment.resolved
                ? 'bg-status-ready-500/85 text-white'
                : 'bg-status-processing-400 text-ink-950'
            }`}
          >
            {(comment.authorName ?? 'A').slice(0, 1).toUpperCase()}
          </span>
          <div className="text-sm font-medium text-white">{comment.authorName ?? 'Anonymous'}</div>
          {comment.resolved ? (
            <span className="rounded bg-status-ready-900/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-status-ready-300">
              resolved
            </span>
          ) : null}
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className="rounded p-1 text-white/55 transition hover:bg-white/5 hover:text-white"
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className="h-3.5 w-3.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <p className="mt-2.5 text-sm leading-relaxed text-white/90">{comment.body}</p>
      <p className="mt-3 text-[11px] text-white/40">
        {new Date(comment.createdAt).toLocaleString()}
      </p>
      <ReplyThread comment={comment} allowReplies={allowReplies} onSubmitReply={onSubmitReply} />
    </div>
  );
}

function ReplyThread({
  comment,
  allowReplies,
  onSubmitReply,
}: {
  comment: CommentDto;
  allowReplies: boolean;
  onSubmitReply: (commentId: string, body: string, authorName: string) => Promise<void>;
}) {
  const [body, setBody] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmitReply(comment.id, body.trim(), authorName.trim());
      setBody('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post reply');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 border-t border-white/10 pt-3">
      {comment.replies.length ? (
        <ul className="space-y-3">
          {comment.replies.map((reply) => (
            <li key={reply.id} className="border-l border-white/15 pl-3">
              <p className="text-xs font-medium text-white/75">{reply.authorName ?? 'Anonymous'}</p>
              <p className="mt-1 text-sm text-white/85">{reply.body}</p>
              <p className="mt-1 text-[10px] text-white/40">
                {new Date(reply.createdAt).toLocaleString()}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {allowReplies ? (
        <form onSubmit={submit} className="mt-3 space-y-2">
          <input
            value={authorName}
            onChange={(event) => setAuthorName(event.target.value)}
            maxLength={120}
            placeholder="Your name (optional)"
            className="w-full rounded-md border border-white/10 bg-ink-950/60 px-2.5 py-1.5 text-xs text-white outline-none placeholder:text-white/35 focus:border-accent-400/60"
          />
          <textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            maxLength={4000}
            rows={3}
            required
            placeholder="Write a reply…"
            className="w-full resize-y rounded-md border border-white/10 bg-ink-950/60 px-2.5 py-2 text-sm text-white outline-none placeholder:text-white/35 focus:border-accent-400/60"
          />
          {error ? <p className="text-xs text-severity-critical-300">{error}</p> : null}
          <button
            type="submit"
            disabled={!body.trim() || busy}
            className="rounded-md bg-white px-2.5 py-1.5 text-xs font-semibold text-ink-900 transition hover:bg-ink-100 disabled:opacity-50"
          >
            {busy ? 'Posting…' : 'Reply'}
          </button>
        </form>
      ) : null}
    </div>
  );
}
