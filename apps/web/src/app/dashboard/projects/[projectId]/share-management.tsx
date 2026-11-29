'use client';

import type { ShareLinkDto } from '@viewmark/contracts';
import { useEffect, useState, type FormEvent } from 'react';

import { api } from '@/lib/api';

export function ShareManagement({ projectId, ready }: { projectId: string; ready: boolean }) {
  const [links, setLinks] = useState<ShareLinkDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let disposed = false;
    api.listShareLinks(projectId).then(
      (result) => {
        if (!disposed) setLinks(result);
      },
      () => {
        if (!disposed) setError('Unable to load review links. Reload the project to retry.');
      },
    );
    return () => {
      disposed = true;
    };
  }, [projectId]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    const form = new FormData(event.currentTarget);
    const expires = form.get('expires');
    const expiresAt = typeof expires === 'string' && expires ? new Date(expires) : null;
    if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date())) {
      setError('Choose an expiration in the future.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const link = await api.createShareLink(projectId, {
        allowComments: form.has('comments'),
        expiresAt,
      });
      setLinks((previous) => [link, ...(previous ?? [])]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create the review link.');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(shareId: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.revokeShareLink(projectId, shareId);
      setLinks(await api.listShareLinks(projectId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh the review links.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="share-management" className="vm-card vm-card-body">
      <h2 className="vm-section-title">Client review links</h2>
      <p className="vm-section-hint">Clients can open an active link without an account.</p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-severity-critical-300">
          {error}
        </p>
      ) : null}
      <form onSubmit={create} className="mt-4 flex flex-wrap items-end gap-3">
        <label className="inline-flex min-h-11 items-center gap-2 text-sm">
          <input name="comments" type="checkbox" defaultChecked />
          Allow comments
        </label>
        <label className="grid gap-1 text-sm">
          Expires (optional)
          <input
            name="expires"
            type="datetime-local"
            className="min-h-11 rounded bg-ink-800 px-2"
          />
        </label>
        <button
          type="submit"
          className="vm-btn-secondary min-h-11"
          disabled={!ready || busy || !links}
        >
          Create review link
        </button>
      </form>
      {!ready ? (
        <p className="vm-section-hint">Link creation is available when a model is ready.</p>
      ) : null}
      {!links && !error ? (
        <p role="status" className="vm-section-hint">
          Loading review links…
        </p>
      ) : null}
      {links?.length === 0 ? <p className="vm-section-hint">No review links yet.</p> : null}
      {links?.length ? (
        <ul className="mt-4 divide-y divide-ink-700/70">
          {links.map((link) => {
            const expired = !!link.expiresAt && Date.parse(link.expiresAt) <= Date.now();
            const state = link.revokedAt ? 'Revoked' : expired ? 'Expired' : 'Active';
            return (
              <li
                key={link.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
              >
                <div>
                  {state === 'Active' ? (
                    <a
                      href={`/viewer/${link.shareId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      Open review link
                    </a>
                  ) : (
                    <span>Review link</span>
                  )}
                  <p className="vm-section-hint">
                    {state} · Comments {link.allowComments ? 'on' : 'off'} ·{' '}
                    {link.expiresAt ? new Date(link.expiresAt).toLocaleString() : 'No expiration'}
                  </p>
                </div>
                {state === 'Active' ? (
                  <button
                    type="button"
                    className="vm-btn-ghost min-h-11"
                    disabled={busy}
                    onClick={() => void revoke(link.shareId)}
                  >
                    Revoke link
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
