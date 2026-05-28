'use client';

import type { CommentDto, ModelVersionDto, ProjectDto } from '@viewmark/contracts';
import { IN_PROGRESS_STATUSES, type ModelVersionStatus } from '@viewmark/shared';
import { useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';

import { ConversionReport } from './conversion-report';
import { SceneIssuesSection } from './scene-issues';
import { SceneMetadataSection } from './scene-metadata';

type Props = {
  project: ProjectDto;
  initialModelVersions: ModelVersionDto[];
  initialComments: CommentDto[];
};

const IN_PROGRESS_SET = new Set<ModelVersionStatus>(IN_PROGRESS_STATUSES);

export function ProjectDetailClient({
  project: initialProject,
  initialModelVersions,
  initialComments,
}: Props) {
  const [project, setProject] = useState(initialProject);
  const [modelVersions, setModelVersions] = useState(initialModelVersions);
  const [comments, setComments] = useState(initialComments);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const latest = modelVersions[0];
  const activeVersion = modelVersions.find((m) => m.id === project.activeModelVersionId) ?? null;

  // Poll the latest version while it's still in-progress. When it becomes
  // READY, refresh the project (active version flips) and the comment list.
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
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">{project.name}</h1>
        {project.description ? (
          <p className="mt-1 text-ink-200/70">{project.description}</p>
        ) : null}
      </div>

      <section className="rounded-md border border-ink-700 bg-ink-900/50 p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-medium">Model</h2>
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

        <p className="mt-1 text-xs text-ink-200/50">
          Supported: <span className="text-ink-200/80">GLB</span>,{' '}
          <span className="text-ink-200/80">GLTF</span>,{' '}
          <span className="text-ink-200/80">
            MAX <span className="ml-0.5 rounded bg-purple-500/10 px-1 text-[9px] uppercase text-purple-300">beta</span>
          </span>
          .
        </p>

        {showMockNotice ? (
          <p className="mt-3 rounded bg-purple-500/10 px-3 py-2 text-xs text-purple-200">
            Dev only: this project is using a mocked .max conversion result. Real
            conversion needs a Windows host with 3ds Max.
          </p>
        ) : null}

        {error ? <p className="mt-3 text-sm text-red-400">{error}</p> : null}

        <div className="mt-4">
          {modelVersions.length === 0 ? (
            <p className="text-ink-200/60">No model uploaded yet.</p>
          ) : (
            <ul className="divide-y divide-ink-700">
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

      <ConversionReport
        modelVersionId={project.activeModelVersionId ?? latest?.id ?? null}
        refreshKey={`${project.activeModelVersionId ?? ''}|${latest?.status ?? ''}|${latest?.updatedAt ?? ''}`}
      />

      <SceneMetadataSection
        modelVersionId={project.activeModelVersionId ?? latest?.id ?? null}
        refreshKey={`${project.activeModelVersionId ?? ''}|${latest?.status ?? ''}|${latest?.updatedAt ?? ''}`}
      />

      <SceneIssuesSection
        modelVersionId={project.activeModelVersionId ?? latest?.id ?? null}
        refreshKey={`${project.activeModelVersionId ?? ''}|${latest?.status ?? ''}|${latest?.updatedAt ?? ''}`}
      />

      <section className="rounded-md border border-ink-700 bg-ink-900/50 p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-medium">Share link</h2>
          <button
            onClick={onCreateShareLink}
            disabled={!project.activeModelVersionId}
            className="rounded-md border border-ink-600 px-3 py-2 text-sm hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Create share link
          </button>
        </div>
        {!project.activeModelVersionId ? (
          <p className="mt-3 text-sm text-ink-200/60">
            Available after the first model finishes processing.
          </p>
        ) : shareUrl ? (
          <p className="mt-3 break-all rounded-md bg-ink-800 px-3 py-2 text-sm text-ink-200/80">
            {shareUrl} <span className="text-ink-200/50">(copied)</span>
          </p>
        ) : (
          <p className="mt-3 text-sm text-ink-200/60">
            Generate a public link clients can open without an account.
          </p>
        )}
      </section>

      <section className="rounded-md border border-ink-700 bg-ink-900/50 p-5">
        <h2 className="text-lg font-medium">Comments</h2>
        {comments.length === 0 ? (
          <p className="mt-2 text-sm text-ink-200/60">
            Comments left by clients in the viewer will appear here.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-ink-700">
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
    </div>
  );
}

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
