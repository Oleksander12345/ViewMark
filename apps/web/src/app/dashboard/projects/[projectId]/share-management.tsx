'use client';

import type { ShareLinkDto } from '@viewmark/contracts';
import { useEffect, useState, type FormEvent } from 'react';

import { api } from '@/lib/api';

const HOUR_MS = 60 * 60 * 1000;
const EXPIRATION_OPTIONS = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: 'custom', label: 'Choose date' },
] as const;

type Expiration = (typeof EXPIRATION_OPTIONS)[number]['value'] | null;

export function ShareManagement({ projectId, ready }: { projectId: string; ready: boolean }) {
  const [links, setLinks] = useState<ShareLinkDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expiration, setExpiration] = useState<Expiration>(null);
  const [customDate, setCustomDate] = useState('');
  const [previewedAt, setPreviewedAt] = useState<number | null>(null);
  const [prepared, setPrepared] = useState<{ link: ShareLinkDto; url: string } | null>(null);
  const [copyStatus, setCopyStatus] = useState('');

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

  const isPreset = expiration === '24h' || expiration === '7d';
  useEffect(() => {
    if (!isPreset) return;
    const timer = window.setInterval(() => setPreviewedAt(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [isPreset]);

  const expirationPreview =
    previewedAt === null ? null : resolveExpiration(expiration, customDate, previewedAt);

  function selectExpiration(option: Expiration) {
    setExpiration(option);
    setPreviewedAt(Date.now());
    if (option === null) setCustomDate('');
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    const form = new FormData(event.currentTarget);
    const submittedAt = Date.now();
    const expiresAt = resolveExpiration(expiration, customDate, submittedAt);
    if (
      expiration !== null &&
      (!expiresAt || !Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= submittedAt)
    ) {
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
      setPrepared({ link, url: new URL(`/viewer/${link.shareId}`, window.location.origin).href });
      setCopyStatus('');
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
      setPrepared((current) => (current?.link.shareId === shareId ? null : current));
      setLinks(await api.listShareLinks(projectId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh the review links.');
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus('Link copied.');
    } catch {
      setCopyStatus('Select the URL and copy it manually.');
    }
  }

  return (
    <section id="share-management" tabIndex={-1} className="vm-card vm-card-body scroll-mt-4">
      <h2 className="vm-section-title">Client review links</h2>
      <p className="vm-section-hint">Clients can open an active link without an account.</p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-severity-critical-300">
          {error}
        </p>
      ) : null}
      <form onSubmit={create} className="mt-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            className="vm-btn-primary min-h-11"
            disabled={!ready || busy || !links}
          >
            Create review link
          </button>
          <label className="inline-flex min-h-11 items-center gap-2 text-sm">
            <input name="comments" type="checkbox" defaultChecked />
            Allow comments
          </label>
          <button
            type="button"
            className="vm-btn-ghost min-h-11"
            aria-expanded={expiration !== null}
            onClick={() => selectExpiration(expiration === null ? '24h' : null)}
          >
            {expiration === null ? 'Add expiration' : 'Remove expiration'}
          </button>
        </div>
        {expiration !== null ? (
          <fieldset className="space-y-2 text-sm">
            <legend className="sr-only">Expiration</legend>
            <div className="flex flex-wrap gap-x-4">
              {EXPIRATION_OPTIONS.map(({ value, label }) => (
                <label key={value} className="inline-flex min-h-11 items-center gap-2">
                  <input
                    type="radio"
                    name="expiration"
                    value={value}
                    checked={expiration === value}
                    onChange={() => selectExpiration(value)}
                  />
                  {label}
                </label>
              ))}
            </div>
            {expiration === 'custom' ? (
              <label className="grid w-fit gap-1">
                Expires
                <input
                  name="expires"
                  type="datetime-local"
                  required
                  value={customDate}
                  onChange={(event) => setCustomDate(event.target.value)}
                  className="min-h-11 rounded bg-ink-800 px-2"
                />
              </label>
            ) : null}
            {expirationPreview && Number.isFinite(expirationPreview.getTime()) ? (
              <p className="vm-section-hint">
                {isPreset ? 'Estimated expiration' : 'Expires'} ·{' '}
                {formatExpiration(expirationPreview)}
              </p>
            ) : null}
          </fieldset>
        ) : null}
      </form>
      {prepared ? (
        <div className="mt-4 rounded-md border border-accent-500/35 p-3">
          <label className="grid gap-2 text-sm font-medium">
            Review link ready · Comments {prepared.link.allowComments ? 'on' : 'off'}
            <input
              type="url"
              readOnly
              value={prepared.url}
              onFocus={(event) => event.currentTarget.select()}
              className="min-h-11 w-full min-w-0 rounded bg-ink-800 px-2 font-normal"
            />
          </label>
          <p className="vm-section-hint">
            {prepared.link.expiresAt
              ? `Expires · ${formatExpiration(new Date(prepared.link.expiresAt))}`
              : 'No expiration'}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="vm-btn-secondary min-h-11"
              onClick={() => void copyLink(prepared.url)}
            >
              Copy link
            </button>
            <a
              href={prepared.url}
              target="_blank"
              rel="noreferrer"
              className="vm-btn-secondary min-h-11"
            >
              Open review link
            </a>
          </div>
          <p role="status" className="vm-section-hint">
            {copyStatus}
          </p>
        </div>
      ) : null}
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
                    {link.expiresAt ? formatExpiration(new Date(link.expiresAt)) : 'No expiration'}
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

function resolveExpiration(expiration: Expiration, customDate: string, now: number) {
  switch (expiration) {
    case '24h':
      return new Date(now + 24 * HOUR_MS);
    case '7d':
      return new Date(now + 7 * 24 * HOUR_MS);
    case 'custom':
      return customDate ? new Date(customDate) : null;
    case null:
      return null;
  }
}

function formatExpiration(value: Date) {
  return value.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}
