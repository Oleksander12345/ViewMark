'use client';

import type {
  CommentDto,
  ViewerPayloadDto,
  PreviewPayloadDto,
  ViewerSceneIssueDto,
} from '@viewmark/contracts';
import {
  WebGpuViewer,
  type StreamingLoadOptions,
  type WebGpuViewerStats,
} from '@viewmark/webgpu-viewer';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/lib/api';

import { useViewerComments } from './use-viewer-comments';

type Props = {
  payload: ViewerPayloadDto | PreviewPayloadDto;
  initialCommentId?: string;
  initialIssueId?: string;
};

/**
 * WebGPU-native ViewMark canvas. Owns a single `WebGpuViewer` instance
 * for the lifetime of the route. Comments + issues pins are still
 * React-rendered DOM elements positioned via `projectWorldToScreen` on
 * each frame; that keeps the existing UI behaviour identical while the
 * 3D side is replaced.
 *
 * Exact surface pins are placed in the compatible renderer.
 */
export function WebGpuCanvas({ payload, initialCommentId, initialIssueId }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<WebGpuViewer | null>(null);
  const commentPinsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const issuePinsRef = useRef<Map<string, HTMLButtonElement>>(new Map());

  const [comments, setComments] = useViewerComments(payload);
  const [openCommentId, setOpenCommentId] = useState<string | null>(initialCommentId ?? null);
  const [openIssueId, setOpenIssueId] = useState<string | null>(initialIssueId ?? null);
  const [panelTab, setPanelTab] = useState<'comments' | 'issues' | null>(null);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadProgress, setLoadProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [stats, setStats] = useState<WebGpuViewerStats | null>(null);
  const [ready, setReady] = useState(false);
  const initialFocus = useRef(payload.comments.find((comment) => comment.id === initialCommentId));

  // The initial payload carries only the top-50 issues for the pin overlay.
  // The full list is fetched lazily when the side panel opens.
  const [issues, setIssues] = useState(payload.issues);
  const issueCount = payload.issueCount ?? payload.issues.length;
  const positionedIssues = useMemo(() => issues.filter((i) => i.position != null), [issues]);

  // A scene can carry thousands of positioned issues (the 100 MiB stress
  // fixture has ~3.9k). Rendering a DOM pin for each — and projecting it
  // every frame — freezes the page, so we only pin the most severe ones
  // and surface the full count in the HUD. The side panel still lists all.
  const pinnedIssues = useMemo(() => {
    if (positionedIssues.length <= MAX_VISIBLE_PINS) return positionedIssues;
    return [...positionedIssues]
      .sort((a, b) => {
        if (a.id === openIssueId) return -1;
        if (b.id === openIssueId) return 1;
        return ISSUE_SEVERITY_RANK[a.severity] - ISSUE_SEVERITY_RANK[b.severity];
      })
      .slice(0, MAX_VISIBLE_PINS);
  }, [positionedIssues, openIssueId]);
  const hiddenPinCount = positionedIssues.length - pinnedIssues.length;

  const devEnabled = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).has('dev');
  }, []);

  // `?stream=1` opts the load into spatial streaming (camera-first chunk
  // fetch under a VRAM budget) instead of the eager load-everything path —
  // the lever that lets a 2-5 GB package open in-browser. Optional tuning:
  //   ?vram=<MB>      VRAM budget; over it, far/out-of-view chunks evict
  //   ?inflight=<n>   max concurrent chunk fetches
  // Omitted → eager (default, unchanged).
  const streamOpts = useMemo<StreamingLoadOptions | null>(() => {
    if (typeof window === 'undefined') return null;
    const sp = new URLSearchParams(window.location.search);
    if (!sp.has('stream')) return null;
    const opts: StreamingLoadOptions = { streaming: true };
    const vramMb = Number(sp.get('vram'));
    if (Number.isFinite(vramMb) && vramMb > 0) opts.vramBudgetBytes = vramMb * 1024 * 1024;
    const inflight = Number(sp.get('inflight'));
    if (Number.isFinite(inflight) && inflight > 0) opts.maxInflightChunks = Math.floor(inflight);
    return opts;
  }, []);

  // ────────────────────────────────────────────────────────────────────────
  // Viewer lifecycle
  // ────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!canvasRef.current) return;
    const canvas = canvasRef.current;
    let cancelled = false;
    let observer: ResizeObserver | null = null;

    // `?dev=1` enables the one-shot scene-load timing/size dump in the console
    // (and the extra manifest-size instrumentation behind it).
    //
    // workerFactory: offloads the 37 ms objects-binary decode off the main
    // thread so picking activation never causes a visible frame drop.
    const viewer = new WebGpuViewer({
      logTimings: devEnabled,
      workerFactory:
        typeof Worker !== 'undefined'
          ? () =>
              new Worker(
                new URL('@viewmark/webgpu-viewer/src/objects-decode-worker', import.meta.url),
              )
          : undefined,
    });
    viewerRef.current = viewer;

    (async () => {
      try {
        await viewer.init(canvas);
        if (cancelled) {
          viewer.dispose();
          return;
        }
        if (!payload.modelVersion.viewerAsset) {
          throw new Error('Model version is missing a viewer asset.');
        }
        if (streamOpts && typeof console !== 'undefined') {
          console.log('[ViewMark] spatial streaming enabled', streamOpts);
        }
        await viewer.loadScenePackage(payload.modelVersion.viewerAsset.manifestUrl, {
          onChunkProgress: (loaded, total) => {
            if (!cancelled) setLoadProgress({ loaded, total });
          },
          ...(streamOpts ?? {}),
        });
        if (cancelled) {
          viewer.dispose();
          return;
        }
        const focus = initialFocus.current;
        if (focus) {
          const { x, y, z } = focus.position;
          viewer.setCamera({ target: [focus.camera ? -x : x, y, z] });
        }
        viewer.startRenderLoop();
        setReady(true);

        observer = new ResizeObserver(() => viewer.resize());
        observer.observe(canvas);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to initialise WebGPU viewer.');
        }
      }
    })();

    return () => {
      cancelled = true;
      observer?.disconnect();
      viewer.dispose();
      viewerRef.current = null;
    };
  }, [payload.modelVersion.viewerAsset?.manifestUrl]);

  // ────────────────────────────────────────────────────────────────────────
  // Pin projection: re-run every frame via onFrame; updates DOM transforms
  // imperatively so the React tree doesn't churn at 60Hz.
  // ────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    // Re-project pins only when the camera (or canvas size) actually
    // changed since the last frame. For a static review scene this skips
    // the projection + DOM mutation work on the overwhelming majority of
    // frames. `lastProjectionKey` resets to '' so the first frame always
    // runs, and changing `comments`/`pinnedIssues` re-subscribes the effect.
    let lastProjectionKey = '';
    const unsub = viewer.onFrame((s) => {
      if (devEnabled) setStats(s);

      const cw = canvasRef.current?.clientWidth ?? 1;
      const ch = canvasRef.current?.clientHeight ?? 1;
      const cam = viewer.getCamera();
      const key = `${cam.theta},${cam.phi},${cam.radius},${cam.target[0]},${cam.target[1]},${cam.target[2]},${cw},${ch}`;
      if (key === lastProjectionKey) return;
      lastProjectionKey = key;

      for (const c of comments) {
        const p = viewer.projectWorldToScreen([
          // Babylon's default glTF root mirrors X. Its surface pins carry a
          // camera snapshot; legacy WebGPU bounds pins have no snapshot.
          c.camera ? -c.position.x : c.position.x,
          c.position.y,
          c.position.z,
        ]);
        const el = commentPinsRef.current.get(c.id);
        if (!el) continue;
        if (p.visible) {
          el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%)`;
          el.style.display = '';
        } else {
          el.style.display = 'none';
        }
      }
      for (const issue of pinnedIssues) {
        const pos = issue.position!;
        const p = viewer.projectWorldToScreen([pos.x, pos.y, pos.z]);
        const el = issuePinsRef.current.get(issue.id);
        if (!el) continue;
        if (p.visible) {
          el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%)`;
          el.style.display = '';
        } else {
          el.style.display = 'none';
        }
      }
    });
    return unsub;
  }, [comments, pinnedIssues, devEnabled]);

  // Keep stats pin-counts current — surfaces in the dev overlay.
  useEffect(() => {
    viewerRef.current?.setPinCounts(comments.length, positionedIssues.length);
  }, [comments.length, positionedIssues.length]);

  // ────────────────────────────────────────────────────────────────────────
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

  // ────────────────────────────────────────────────────────────────────────
  const openComment = openCommentId ? (comments.find((c) => c.id === openCommentId) ?? null) : null;
  const openIssue = openIssueId ? (issues.find((i) => i.id === openIssueId) ?? null) : null;
  const selectedPosition = openIssue?.position;
  useEffect(() => {
    if (!ready || !selectedPosition) return;
    const { x, y, z } = selectedPosition;
    viewerRef.current?.setCamera({ target: [x, y, z] });
  }, [ready, selectedPosition]);

  const registerCommentPin = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) commentPinsRef.current.set(id, el);
    else commentPinsRef.current.delete(id);
  };
  const registerIssuePin = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) issuePinsRef.current.set(id, el);
    else issuePinsRef.current.delete(id);
  };

  const onResetCamera = () => viewerRef.current?.resetCamera();

  return (
    <div className="relative h-full w-full">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full touch-none outline-none" />

      <div className="pointer-events-none absolute inset-0">
        {comments.map((c) => (
          <button
            key={c.id}
            ref={registerCommentPin(c.id)}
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
        {pinnedIssues.map((issue) => (
          <button
            key={issue.id}
            ref={registerIssuePin(issue.id)}
            style={{ display: 'none', left: 0, top: 0 }}
            onClick={() => {
              setOpenIssueId(issue.id);
              setPanelTab(null);
            }}
            className={`pointer-events-auto absolute rotate-45 shadow-elevated transition hover:scale-110 ${ISSUE_PIN[issue.severity]} ${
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
          {payload.shareId ? 'Client Review' : 'Private Preview'} · WebGPU
        </div>
        <div className="mt-1 truncate font-semibold text-white">{payload.projectName}</div>
        <div className="font-mono text-[11px] text-white/55">
          v{payload.modelVersion.version} · {payload.modelVersion.sourceFormat}
        </div>
      </div>

      <div className="pointer-events-none absolute right-4 top-4 flex flex-col items-end gap-2">
        <div className="pointer-events-auto inline-flex divide-x divide-black/15 overflow-hidden rounded-md bg-white/95 shadow-elevated ring-1 ring-black/10 backdrop-blur">
          <HudButton onClick={onResetCamera} title="Re-center camera">
            Reset
          </HudButton>
          <HudButton
            onClick={() => setPanelTab((t) => (t === 'comments' ? null : 'comments'))}
            active={panelTab === 'comments'}
          >
            Comments
            <HudCount value={comments.length} />
          </HudButton>
          {issueCount > 0 ? (
            <HudButton
              onClick={async () => {
                if (panelTab === 'issues') {
                  setPanelTab(null);
                  return;
                }
                setPanelTab('issues');
                // Lazy-load full issues list on first panel open.
                if (payload.shareId && issues.length < issueCount && !issuesLoading) {
                  setIssuesLoading(true);
                  try {
                    const page = await api.getShareIssuesPage(payload.shareId, 1, 500);
                    setIssues(page.issues);
                  } catch {
                    /* keep the top-50 pins on error */
                  } finally {
                    setIssuesLoading(false);
                  }
                }
              }}
              active={panelTab === 'issues'}
            >
              {issuesLoading ? 'Loading…' : 'Issues'}
              <HudCount value={issueCount} tone="amber" />
            </HudButton>
          ) : null}
        </div>
        {hiddenPinCount > 0 ? (
          <div className="pointer-events-none rounded bg-black/55 px-2 py-1 text-[10px] text-white/65 backdrop-blur">
            Showing {MAX_VISIBLE_PINS} of {positionedIssues.length.toLocaleString('en-US')} issue
            pins
          </div>
        ) : null}
        {devEnabled && stats ? <DevOverlay stats={stats} /> : null}
      </div>

      {loadError ? (
        <div className="absolute inset-0 flex items-center justify-center bg-ink-950/85 text-white">
          <div className="max-w-md rounded-md border border-severity-critical-500/30 bg-severity-critical-900/40 px-5 py-4 text-center shadow-elevated">
            <div className="text-sm font-medium text-severity-critical-50">
              Failed to load the WebGPU scene
            </div>
            <div className="mt-2 text-xs text-white/65">{loadError}</div>
            <div className="mt-3 text-[10px] text-white/45">
              Use the compatible renderer to reopen this scene.
            </div>
          </div>
        </div>
      ) : !ready ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-ink-950/70 backdrop-blur-sm">
          <div className="w-64 rounded-md border border-white/10 bg-ink-900/80 px-4 py-3 text-center shadow-elevated">
            <div className="flex items-center justify-center gap-2 text-sm text-white/85">
              <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-accent-400" />
              {loadProgress ? 'Loading scene…' : 'Initialising WebGPU…'}
            </div>
            {loadProgress ? (
              <>
                <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-accent-400 transition-[width] duration-150"
                    style={{
                      width: `${Math.round((loadProgress.loaded / Math.max(1, loadProgress.total)) * 100)}%`,
                    }}
                  />
                </div>
                <div className="mt-1 font-mono text-[10px] text-white/50">
                  {loadProgress.loaded.toLocaleString('en-US')} /{' '}
                  {loadProgress.total.toLocaleString('en-US')} chunks
                </div>
              </>
            ) : null}
          </div>
        </div>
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

// ─────────────────────────────────────────────────────────────────────────────
// helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Max issue pins rendered as DOM nodes + projected per frame. */
const MAX_VISIBLE_PINS = 150;

/** Max issue rows rendered in the side panel before truncating. */
const MAX_PANEL_ROWS = 200;

/** Lower rank = pinned first when the scene exceeds {@link MAX_VISIBLE_PINS}. */
const ISSUE_SEVERITY_RANK: Record<ViewerSceneIssueDto['severity'], number> = {
  CRITICAL: 0,
  WARNING: 1,
  INFO: 2,
};

const ISSUE_PIN: Record<ViewerSceneIssueDto['severity'], string> = {
  INFO: 'bg-severity-info-500',
  WARNING: 'bg-severity-warning-500',
  CRITICAL: 'bg-severity-critical-500',
};

const ISSUE_BADGE: Record<ViewerSceneIssueDto['severity'], string> = {
  INFO: 'bg-severity-info-900/40 text-severity-info-300 ring-severity-info-500/30',
  WARNING: 'bg-severity-warning-900/40 text-severity-warning-300 ring-severity-warning-500/30',
  CRITICAL: 'bg-severity-critical-900/40 text-severity-critical-300 ring-severity-critical-500/35',
};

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

function DevOverlay({ stats }: { stats: WebGpuViewerStats }) {
  const rows: Array<[string, string]> = [
    ['renderer', stats.renderer],
    ['adapter', stats.adapter ?? '—'],
    ['fps', stats.fps.toFixed(0)],
    ['frame (cpu)', `${stats.frameTimeMs.toFixed(1)} ms`],
    ['frame (gpu)', stats.gpuFrameTimeMs != null ? `${stats.gpuFrameTimeMs.toFixed(2)} ms` : 'n/a'],
    ['draws', `${stats.drawCallsLastFrame}`],
    ['chunks vis/total', `${stats.visibleChunkCount}/${stats.chunkCount}`],
    ['vertices', stats.vertexCount.toLocaleString('en-US')],
    ['triangles', stats.triangleCount.toLocaleString('en-US')],
    ['textures', String(stats.textureCount)],
    ['comments', String(stats.pinCommentCount)],
    ['issues', String(stats.pinIssueCount)],
    ['manifest ms', stats.manifestLoadMs?.toFixed(0) ?? '—'],
    ['chunks ms', stats.chunksLoadMs?.toFixed(0) ?? '—'],
    ['gpu upload ms', stats.gpuUploadMs?.toFixed(0) ?? '—'],
    ['texture ms', stats.textureLoadMs?.toFixed(0) ?? '—'],
    ['ttff ms', stats.timeToFirstFrameMs?.toFixed(0) ?? '—'],
    [
      'manifest',
      stats.manifestBytes != null ? `${(stats.manifestBytes / 1_048_576).toFixed(2)} MB` : '—',
    ],
    [
      'objects %',
      stats.objectsBytes != null && stats.manifestBytes
        ? `${((stats.objectsBytes / stats.manifestBytes) * 100).toFixed(0)}%`
        : '—',
    ],
  ];
  return (
    <div className="pointer-events-none rounded-md border border-accent-400/30 bg-ink-950/85 px-3 py-2 font-mono text-[10px] text-accent-50 shadow-elevated backdrop-blur">
      <div className="mb-1 uppercase tracking-wide text-accent-200/85">webgpu dev</div>
      <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-0.5">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-white/45">{k}</dt>
            <dd className="text-right text-white/85">{v}</dd>
          </div>
        ))}
      </dl>
      {stats.textureFailures.length > 0 ? (
        <div className="mt-2 max-w-[260px] border-t border-accent-400/15 pt-2">
          <div className="mb-1 uppercase tracking-wide text-severity-warning-300/85">
            texture failures ({stats.textureFailures.length})
          </div>
          <ul className="space-y-0.5 text-[9px] text-white/70">
            {stats.textureFailures.slice(0, 5).map((f, i) => (
              <li key={i} className="truncate">
                {f.materialId}: {f.reason}
              </li>
            ))}
            {stats.textureFailures.length > 5 ? (
              <li className="text-white/40">+{stats.textureFailures.length - 5} more</li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Panels (slimmed-down copies of the Babylon route's components — the dark-
// glass styling stays consistent across engines)
// ────────────────────────────────────────────────────────────────────────────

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
        <div className="text-sm font-medium text-white">{comment.authorName ?? 'Anonymous'}</div>
        <button onClick={onClose} className="text-xs text-white/55 hover:text-white">
          Close
        </button>
      </div>
      <p className="mt-2 text-sm text-white/90">{comment.body}</p>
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

function IssuePopover({ issue, onClose }: { issue: ViewerSceneIssueDto; onClose: () => void }) {
  return (
    <div className="absolute right-6 top-32 w-[min(380px,90vw)] rounded-card border border-white/10 bg-ink-900/90 p-4 shadow-elevated ring-1 ring-inset ring-white/5 backdrop-blur">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ${ISSUE_BADGE[issue.severity]}`}
        >
          {issue.severity}
        </span>
        <span className="text-sm font-medium text-white">{issue.title}</span>
        <button onClick={onClose} className="ml-auto text-xs text-white/55 hover:text-white">
          Close
        </button>
      </div>
      <p className="mt-2 text-sm text-white/90">{issue.description}</p>
      <p className="mt-3 font-mono text-[10px] text-white/40">
        {issue.type}
        {issue.meshName ? ` · ${issue.meshName}` : ''}
      </p>
    </div>
  );
}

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
          <button
            onClick={() => onTabChange('comments')}
            className={`inline-flex items-center px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide transition ${
              tab === 'comments'
                ? 'bg-white/10 text-white'
                : 'text-white/55 hover:bg-white/5 hover:text-white/85'
            }`}
          >
            Comments
            <span className="ml-1.5 inline-block min-w-[1rem] rounded bg-white/5 px-1 text-center text-[10px] font-semibold tabular-nums">
              {comments.length}
            </span>
          </button>
          <button
            onClick={() => onTabChange('issues')}
            className={`inline-flex items-center px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide transition ${
              tab === 'issues'
                ? 'bg-white/10 text-white'
                : 'text-white/55 hover:bg-white/5 hover:text-white/85'
            }`}
          >
            Issues
            <span className="ml-1.5 inline-block min-w-[1rem] rounded bg-white/5 px-1 text-center text-[10px] font-semibold tabular-nums">
              {issues.length}
            </span>
          </button>
        </div>
        <button onClick={onClose} className="text-xs text-white/55 hover:text-white">
          Close
        </button>
      </div>
      <div className="max-h-[60vh] overflow-y-auto p-3">
        {tab === 'issues' ? (
          issues.length === 0 ? (
            <div className="rounded-md border border-dashed border-white/10 bg-ink-950/40 px-4 py-6 text-center text-xs text-white/55">
              No design issues on this model.
            </div>
          ) : (
            <>
              <ul className="space-y-1.5">
                {issues.slice(0, MAX_PANEL_ROWS).map((i) => (
                  <li key={i.id}>
                    <button
                      onClick={() => onOpenIssue(i.id)}
                      className="w-full rounded-md border border-white/5 bg-ink-950/40 px-3 py-2 text-left transition hover:border-white/10 hover:bg-ink-800/60"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ${ISSUE_BADGE[i.severity]}`}
                        >
                          {i.severity}
                        </span>
                        <span className="truncate text-sm font-medium text-white">{i.title}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-white/60">{i.description}</p>
                    </button>
                  </li>
                ))}
              </ul>
              {issues.length > MAX_PANEL_ROWS ? (
                <p className="mt-2 px-1 text-center text-[11px] text-white/45">
                  Showing first {MAX_PANEL_ROWS} of {issues.length.toLocaleString('en-US')} issues
                </p>
              ) : null}
            </>
          )
        ) : comments.length === 0 ? (
          <div className="rounded-md border border-dashed border-white/10 bg-ink-950/40 px-4 py-6 text-center text-xs text-white/55">
            {allowComments
              ? 'Switch to the compatible renderer to place a pin on the model surface.'
              : "The designer hasn't opened comments for this review link."}
          </div>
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
