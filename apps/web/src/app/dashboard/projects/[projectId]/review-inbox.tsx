'use client';

import type { CommentDto } from '@viewmark/contracts';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { api } from '@/lib/api';

type Filter = 'open' | 'resolved' | 'all';

type Props = {
  projectId: string;
  comments: CommentDto[];
  onCommentUpdated: (comment: CommentDto) => void;
};

/**
 * Designer-facing review inbox. API data remains owned by the project-detail
 * client; this component owns only the filter, expanded thread, and unsent
 * reply drafts so a transient failed request cannot discard a user's text.
 */
export function ReviewInbox({ projectId, comments, onCommentUpdated }: Props) {
  const [filter, setFilter] = useState<Filter>('open');
  const [expandedCommentId, setExpandedCommentId] = useState<string | null>(null);

  const filteredComments = useMemo(() => {
    if (filter === 'all') return comments;
    return comments.filter((comment) =>
      filter === 'resolved' ? comment.resolved : !comment.resolved,
    );
  }, [comments, filter]);

  const openCount = comments.filter((comment) => !comment.resolved).length;

  return (
    <section className="vm-card vm-card-body">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="vm-label">Review feedback</p>
          <h2 className="mt-1 vm-section-title">Client comments</h2>
          <p className="vm-section-hint">
            Review feedback left on the scene. Replies and resolution stay attached to the original
            pin.
          </p>
        </div>
        <span className="rounded-md border border-ink-700 bg-ink-800/50 px-2 py-1 text-xs text-ink-200/70">
          {openCount} open {openCount === 1 ? 'thread' : 'threads'}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Filter comment threads">
        {(
          [
            ['open', 'Open'],
            ['resolved', 'Resolved'],
            ['all', 'All'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setFilter(value)}
            className={`min-h-9 rounded-md px-3 text-xs font-medium transition ${
              filter === value
                ? 'bg-accent-500/20 text-accent-50 ring-1 ring-inset ring-accent-500/35'
                : 'bg-ink-800/45 text-ink-200/65 hover:bg-ink-700/55'
            }`}
            aria-pressed={filter === value}
          >
            {label}
          </button>
        ))}
      </div>

      {filteredComments.length === 0 ? (
        <div className="vm-card-empty mt-4 px-4 py-7 text-center">
          <p className="text-sm font-medium text-ink-100">
            {comments.length === 0 ? 'No comments yet' : `No ${filter} comments`}
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-ink-200/60">
            {comments.length === 0
              ? 'Comments appear here when a reviewer leaves feedback from an active share link.'
              : 'Choose another filter to view the rest of this project’s feedback.'}
          </p>
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-ink-700/70 border-y border-ink-700/70">
          {filteredComments.map((comment) => (
            <li key={comment.id} className="py-4">
              <CommentThread
                comment={comment}
                previewHref={`/dashboard/projects/${projectId}/preview?${new URLSearchParams({
                  version: comment.modelVersionId,
                  comment: comment.id,
                })}`}
                expanded={expandedCommentId === comment.id}
                onToggle={() =>
                  setExpandedCommentId((current) => (current === comment.id ? null : comment.id))
                }
                onCommentUpdated={onCommentUpdated}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CommentThread({
  comment,
  previewHref,
  expanded,
  onToggle,
  onCommentUpdated,
}: {
  comment: CommentDto;
  previewHref: string;
  expanded: boolean;
  onToggle: () => void;
  onCommentUpdated: (comment: CommentDto) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setResolved = async (resolved: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateComment(comment.id, { resolved });
      onCommentUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update comment status');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <button type="button" onClick={onToggle} className="min-w-0 flex-1 text-left">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Avatar name={comment.authorName} resolved={comment.resolved} />
            <span className="font-medium text-ink-100">{comment.authorName ?? 'Anonymous'}</span>
            <span className="text-xs text-ink-200/45">{formatDateTime(comment.createdAt)}</span>
            <StatusPill resolved={comment.resolved} />
            {comment.replies.length ? (
              <span className="text-xs text-ink-200/50">
                {comment.replies.length} {comment.replies.length === 1 ? 'reply' : 'replies'}
              </span>
            ) : null}
          </div>
          <p className="mt-2 text-sm leading-relaxed text-ink-100/95">{comment.body}</p>
          <p className="mt-1.5 text-[11px] text-ink-200/40">
            {comment.meshName ? `mesh: ${comment.meshName} · ` : ''}
            <span className="font-mono">
              {comment.position.x.toFixed(2)}, {comment.position.y.toFixed(2)},{' '}
              {comment.position.z.toFixed(2)}
            </span>
          </p>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          <Link href={previewHref} className="vm-btn-ghost min-h-11">
            Go to pin
          </Link>
          <button type="button" onClick={onToggle} className="vm-btn-ghost min-h-9">
            {expanded ? 'Hide thread' : 'Open thread'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void setResolved(!comment.resolved)}
            className="vm-btn-secondary min-h-9"
          >
            {busy ? 'Saving…' : comment.resolved ? 'Reopen' : 'Resolve'}
          </button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-severity-critical-300">
          {error}
        </p>
      ) : null}
      {expanded ? <ReplyThread comment={comment} onCommentUpdated={onCommentUpdated} /> : null}
    </div>
  );
}

function ReplyThread({
  comment,
  onCommentUpdated,
}: {
  comment: CommentDto;
  onCommentUpdated: (comment: CommentDto) => void;
}) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const reply = await api.addReply(comment.id, { body: body.trim() });
      onCommentUpdated({ ...comment, replies: [...comment.replies, reply] });
      setBody('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post reply');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 border-t border-ink-700/70 pt-4">
      {comment.replies.length ? (
        <ul className="space-y-3">
          {comment.replies.map((reply) => (
            <li key={reply.id} className="border-l border-ink-600 pl-3">
              <p className="text-xs font-medium text-ink-100">
                {reply.authorName ?? 'Workspace member'}
              </p>
              <p className="mt-1 text-sm text-ink-200/80">{reply.body}</p>
              <p className="mt-1 text-[11px] text-ink-200/40">{formatDateTime(reply.createdAt)}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-ink-200/50">No replies yet.</p>
      )}
      <form onSubmit={submit} className="mt-4 space-y-2">
        <label className="block">
          <span className="sr-only">Reply to this comment</span>
          <textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            required
            maxLength={4000}
            rows={3}
            placeholder="Write a reply…"
            className="w-full resize-y rounded-md border border-ink-600 bg-ink-950/45 px-3 py-2 text-sm text-ink-100 outline-none placeholder:text-ink-200/35 focus:border-accent-400/70"
          />
        </label>
        {error ? (
          <p role="alert" className="text-sm text-severity-critical-300">
            {error}
          </p>
        ) : null}
        <button type="submit" disabled={!body.trim() || busy} className="vm-btn-primary min-h-9">
          {busy ? 'Posting…' : 'Reply'}
        </button>
      </form>
    </div>
  );
}

function Avatar({ name, resolved }: { name: string | null; resolved: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${
        resolved ? 'bg-status-ready-500/80 text-white' : 'bg-status-processing-400/95 text-ink-950'
      }`}
    >
      {(name ?? 'A').slice(0, 1).toUpperCase()}
    </span>
  );
}

function StatusPill({ resolved }: { resolved: boolean }) {
  return (
    <span
      className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
        resolved
          ? 'border-status-ready-500/30 bg-status-ready-900/40 text-status-ready-300'
          : 'border-status-processing-500/30 bg-status-processing-900/35 text-status-processing-300'
      }`}
    >
      {resolved ? 'Resolved' : 'Open'}
    </span>
  );
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}
