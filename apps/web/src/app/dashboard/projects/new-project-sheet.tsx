'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';

// Keep this aligned with the API upload gate. A .max upload is converted by
// the Windows MAX worker after the project has been created.
const INITIAL_UPLOAD_EXTENSIONS = new Set(['glb', 'gltf', 'max', 'zip']);

type Props = {
  open: boolean;
  onClose: () => void;
};

/**
 * A project can be created without a model. When an initial file is selected,
 * this sheet creates the project first and then uses the existing direct upload
 * API; a failed upload therefore never retries project creation accidentally.
 */
export function NewProjectSheet({ open, onClose }: Props) {
  const router = useRouter();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastFocusedElement = useRef<HTMLElement | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createdProjectId, setCreatedProjectId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    lastFocusedElement.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    nameInputRef.current?.focus();
    return () => lastFocusedElement.current?.focus();
  }, [open]);

  if (!open) return null;

  const resetAndClose = () => {
    if (busy) return;
    setName('');
    setDescription('');
    setFile(null);
    setError(null);
    setCreatedProjectId(null);
    onClose();
  };

  const chooseFile = (candidate: File | null) => {
    if (!candidate) return;
    const extension = candidate.name.split('.').pop()?.toLocaleLowerCase() ?? '';
    if (!INITIAL_UPLOAD_EXTENSIONS.has(extension)) {
      setFile(null);
      setError('Choose a supported model: GLB, GLTF, MAX, or ZIP archive.');
      return;
    }
    setError(null);
    setFile(candidate);
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim() || busy || createdProjectId) return;
    setBusy(true);
    setError(null);
    let projectId: string | null = null;
    try {
      const project = await api.createProject({
        name: name.trim(),
        description: description.trim() || null,
      });
      projectId = project.id;
      setCreatedProjectId(project.id);

      if (file) {
        setUploadProgress(0);
        await api.uploadModelVersionDirect(project.id, file, ({ loaded, total }) => {
          setUploadProgress(total > 0 ? Math.round((loaded / total) * 100) : null);
        });
      }
      router.push(`/dashboard/projects/${project.id}`);
      router.refresh();
    } catch (err) {
      setError(
        projectId
          ? 'Project was created, but the initial upload did not finish. Open the project to retry the upload.'
          : err instanceof Error
            ? err.message
            : 'Failed to create project',
      );
    } finally {
      setBusy(false);
      setUploadProgress(null);
    }
  };

  const goToCreatedProject = () => {
    if (!createdProjectId) return;
    router.push(`/dashboard/projects/${createdProjectId}`);
    router.refresh();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-project-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape') resetAndClose();
        if (event.key === 'Tab') trapSheetFocus(event);
      }}
    >
      <button
        type="button"
        className="absolute inset-0 cursor-default bg-ink-950/75 backdrop-blur-sm"
        onClick={resetAndClose}
        aria-label="Close new project form"
      />
      <div className="relative max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-card border border-ink-700 bg-ink-900 p-5 shadow-elevated sm:rounded-card sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="vm-label">New review workspace</p>
            <h2
              id="new-project-title"
              className="mt-1 text-xl font-semibold tracking-tight text-ink-50"
            >
              Create project
            </h2>
            <p className="mt-1 text-sm text-ink-200/60">
              Add a model now, or create an empty project and upload it later.
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            disabled={busy}
            className="vm-btn-ghost min-h-10"
          >
            Close
          </button>
        </div>

        {createdProjectId && error ? (
          <div className="mt-5 rounded-md border border-status-processing-500/30 bg-status-processing-900/30 p-4">
            <p className="text-sm font-medium text-status-processing-50">Project created</p>
            <p className="mt-1 text-sm text-ink-200/70">{error}</p>
            <button
              type="button"
              onClick={goToCreatedProject}
              className="vm-btn-primary mt-4 min-h-10"
            >
              Open project
            </button>
          </div>
        ) : (
          <form className="mt-6 space-y-5" onSubmit={submit}>
            <label className="block">
              <span className="text-sm font-medium text-ink-100">Project name</span>
              <input
                ref={nameInputRef}
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={120}
                disabled={busy}
                placeholder="e.g. Apartment 21 — client review"
                className="mt-2 h-11 w-full rounded-md border border-ink-600 bg-ink-950/50 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-200/35 focus:border-accent-400/70 disabled:opacity-60"
              />
            </label>

            <label className="block">
              <span className="text-sm font-medium text-ink-100">
                Description <span className="font-normal text-ink-200/50">optional</span>
              </span>
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={2000}
                rows={3}
                disabled={busy}
                placeholder="What should the client review?"
                className="mt-2 w-full resize-y rounded-md border border-ink-600 bg-ink-950/50 px-3 py-2 text-sm text-ink-100 outline-none placeholder:text-ink-200/35 focus:border-accent-400/70 disabled:opacity-60"
              />
            </label>

            <div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium text-ink-100">
                  Initial model <span className="font-normal text-ink-200/50">optional</span>
                </span>
                <span className="text-[11px] text-ink-200/45">GLB, GLTF, MAX, or ZIP</span>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(event) => {
                  event.preventDefault();
                  if (!busy) setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  if (!busy) chooseFile(event.dataTransfer.files[0] ?? null);
                }}
                disabled={busy}
                className={`mt-2 flex min-h-32 w-full flex-col items-center justify-center rounded-card border border-dashed px-4 text-center transition disabled:opacity-60 ${
                  isDragging
                    ? 'border-accent-400 bg-accent-500/10'
                    : 'border-ink-600 bg-ink-950/25 hover:border-ink-500 hover:bg-ink-800/35'
                }`}
              >
                <UploadIcon />
                {file ? (
                  <>
                    <span className="mt-2 max-w-full truncate text-sm font-medium text-ink-100">
                      {file.name}
                    </span>
                    <span className="mt-1 text-xs text-ink-200/55">
                      {formatBytes(file.size)} · click to replace
                    </span>
                  </>
                ) : (
                  <>
                    <span className="mt-2 text-sm font-medium text-ink-100">
                      Drop a model here or choose a file
                    </span>
                    <span className="mt-1 text-xs text-ink-200/55">
                      Direct upload keeps large files out of the API process.
                    </span>
                  </>
                )}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".glb,.gltf,.max,.zip,model/gltf-binary,model/gltf+json,application/x-max,application/zip"
                className="sr-only"
                onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
              />
            </div>

            {uploadProgress !== null ? (
              <div className="rounded-md border border-ink-700 bg-ink-950/40 p-3">
                <div className="flex items-center justify-between gap-3 text-xs text-ink-200/65">
                  <span>Uploading initial model</span>
                  <span>{uploadProgress}%</span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-700">
                  <div
                    className="h-full rounded-full bg-accent-400 transition-[width]"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>
            ) : null}

            {error ? (
              <p
                role="alert"
                className="rounded-md border border-severity-critical-500/30 bg-severity-critical-900/30 px-3 py-2 text-sm text-severity-critical-50"
              >
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap justify-end gap-3 border-t border-ink-700/70 pt-5">
              <button
                type="button"
                onClick={resetAndClose}
                disabled={busy}
                className="vm-btn-secondary min-h-10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !name.trim()}
                className="vm-btn-primary min-h-10"
              >
                {busy ? (file ? 'Creating & uploading…' : 'Creating…') : 'Create project'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function trapSheetFocus(event: React.KeyboardEvent<HTMLDivElement>) {
  const focusable = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => !element.hasAttribute('aria-hidden'));
  if (focusable.length === 0) return;
  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function UploadIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      className="h-6 w-6 text-accent-200"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <path
        d="M12 15V4m0 0L8.5 7.5M12 4l3.5 3.5M5 14.5V19h14v-4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function formatBytes(value: number): string {
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
