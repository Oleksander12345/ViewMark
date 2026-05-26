'use client';

import type { CommentDto, ViewerPayloadDto } from '@viewmark/contracts';
import { createViewerEngine, loadGltfModel, pickAnchor, projectPins } from '@viewmark/viewer-core';
import type { CommentAnchor } from '@viewmark/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';

type Props = { payload: ViewerPayloadDto };

export function ViewerCanvas({ payload }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pinElementsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const sceneRef = useRef<Awaited<ReturnType<typeof createViewerEngine>> | null>(null);

  const [comments, setComments] = useState<CommentDto[]>(payload.comments);
  const commentsRef = useRef(comments);
  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  const [pendingAnchor, setPendingAnchor] = useState<CommentAnchor | null>(null);
  const [openCommentId, setOpenCommentId] = useState<string | null>(null);
  const [loadingProgress, setLoadingProgress] = useState<number | null>(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Click vs. drag: only treat the pointer-up as a click when the pointer
  // barely moved between down and up.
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

        // Update pin DOM positions every frame WITHOUT going through React.
        // React only owns the list of pins; per-frame transforms are written
        // directly to each button element via refs.
        engine.scene.onBeforeRenderObservable.add(() => {
          const list = commentsRef.current;
          if (!list.length || !pinElementsRef.current.size) return;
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
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [payload.modelVersion.modelUrl]);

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
      if (moved) return; // drag -> let camera handle it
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

  // Ref callback factory so each pin registers itself in the map and we can
  // imperatively move it from the render loop.
  const registerPinRef = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) pinElementsRef.current.set(id, el);
    else pinElementsRef.current.delete(id);
  };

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
            // Hidden until first projection writes a transform onto it.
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
      </div>

      <div className="pointer-events-none absolute left-4 top-4 rounded-md bg-black/60 px-3 py-2 text-sm text-white/90">
        <div className="font-medium">{payload.projectName}</div>
        <div className="text-xs text-white/60">
          v{payload.modelVersion.version} · {payload.modelVersion.sourceFormat}
        </div>
      </div>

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
    <div className="absolute right-6 top-6 w-[min(360px,90vw)] rounded-lg bg-ink-900/95 p-4 shadow-2xl ring-1 ring-white/10">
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
