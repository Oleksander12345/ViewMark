'use client';

import type { ProjectDto } from '@viewmark/contracts';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ProjectThumbnail } from './project-thumbnail';
import { NewProjectSheet } from './projects/new-project-sheet';

type Props = {
  projects: ProjectDto[];
};

/**
 * Owns only ephemeral dashboard state: a search draft, row selection, and the
 * mobile inspector drawer. Projects themselves remain server-provided data;
 * selecting a row must never mutate or refetch them.
 */
export function DashboardWorkspace({ projects }: Props) {
  const [query, setQuery] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    projects[0]?.id ?? null,
  );
  const [isDesktop, setDesktop] = useState(false);
  const [isInspectorOpen, setInspectorOpen] = useState(false);
  const [isCreateSheetOpen, setCreateSheetOpen] = useState(false);
  const [thumbnails] = useState(() => new Map<string, string>());
  const inspectorCloseButtonRef = useRef<HTMLButtonElement>(null);
  const inspectorTriggerRef = useRef<HTMLButtonElement | null>(null);

  const filteredProjects = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    if (!normalizedQuery) return projects;
    return projects.filter((project) =>
      [project.name, project.description ?? ''].some((value) =>
        value.toLocaleLowerCase().includes(normalizedQuery),
      ),
    );
  }, [projects, query]);

  const selectedProject =
    filteredProjects.find((project) => project.id === selectedProjectId) ??
    filteredProjects[0] ??
    null;

  const selectProject = (projectId: string, trigger: HTMLButtonElement) => {
    setSelectedProjectId(projectId);
    inspectorTriggerRef.current = trigger;
    setInspectorOpen(true);
  };

  const closeInspector = () => {
    setInspectorOpen(false);
    window.requestAnimationFrame(() => inspectorTriggerRef.current?.focus());
  };

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1280px)');
    const update = () => setDesktop(desktop.matches);
    update();
    desktop.addEventListener('change', update);
    return () => desktop.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!isInspectorOpen || isDesktop) return;
    inspectorCloseButtonRef.current?.focus();
  }, [isInspectorOpen, isDesktop]);

  return (
    <div className="grid min-h-[calc(100vh-8.25rem)] gap-5 xl:grid-cols-[minmax(0,1fr)_19rem]">
      <section className="min-w-0">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="vm-label">Workspace</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink-50">Projects</h1>
            <p className="mt-1 text-sm text-ink-200/60">
              Models and client reviews in your active workspace.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCreateSheetOpen(true)}
            className="vm-btn-primary min-h-10"
          >
            <span aria-hidden className="text-base leading-none">
              +
            </span>
            New project
          </button>
        </div>

        <div className="mt-6 flex items-center gap-3">
          <label className="relative block min-w-0 flex-1">
            <span className="sr-only">Search projects</span>
            <SearchIcon />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              type="search"
              placeholder="Search projects…"
              className="h-10 w-full rounded-md border border-ink-700 bg-ink-900/60 pl-9 pr-3 text-sm text-ink-100 outline-none placeholder:text-ink-200/35 focus:border-accent-400/70"
            />
          </label>
          <span className="hidden shrink-0 text-xs text-ink-200/45 sm:inline">
            {filteredProjects.length} {filteredProjects.length === 1 ? 'project' : 'projects'}
          </span>
        </div>

        {projects.length === 0 ? (
          <EmptyProjects onCreate={() => setCreateSheetOpen(true)} />
        ) : filteredProjects.length === 0 ? (
          <NoSearchResults query={query} onClear={() => setQuery('')} />
        ) : (
          <ProjectList
            projects={filteredProjects}
            selectedProjectId={selectedProject?.id ?? null}
            onSelect={selectProject}
          />
        )}
      </section>

      <aside className="hidden xl:block">
        <ProjectInspector
          project={selectedProject}
          showThumbnail={isDesktop}
          thumbnails={thumbnails}
        />
      </aside>

      {isInspectorOpen && !isDesktop && selectedProject ? (
        <div
          className="fixed inset-0 z-40 xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Project details"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              closeInspector();
              return;
            }
            if (event.key === 'Tab') trapFocus(event);
          }}
        >
          <button
            type="button"
            onClick={closeInspector}
            className="absolute inset-0 cursor-default bg-ink-950/70"
            aria-label="Close project details"
          />
          <div className="absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-card border border-ink-700 bg-ink-900 p-5 shadow-elevated sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[24rem] sm:rounded-l-card sm:rounded-tr-none">
            <div className="mb-4 flex items-center justify-between">
              <p className="vm-label">Selected project</p>
              <button
                ref={inspectorCloseButtonRef}
                type="button"
                onClick={closeInspector}
                className="vm-btn-ghost min-h-10"
              >
                Close
              </button>
            </div>
            <ProjectInspector project={selectedProject} showThumbnail thumbnails={thumbnails} />
          </div>
        </div>
      ) : null}
      <NewProjectSheet open={isCreateSheetOpen} onClose={() => setCreateSheetOpen(false)} />
    </div>
  );
}

function ProjectList({
  projects,
  selectedProjectId,
  onSelect,
}: {
  projects: ProjectDto[];
  selectedProjectId: string | null;
  onSelect: (projectId: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <ul
      className="mt-4 overflow-hidden rounded-card border border-ink-700/80 bg-ink-900/45 shadow-card"
      aria-label="Projects"
    >
      {projects.map((project) => {
        const selected = project.id === selectedProjectId;
        return (
          <li key={project.id} className="border-b border-ink-700/60 last:border-b-0">
            <button
              type="button"
              onClick={(event) => onSelect(project.id, event.currentTarget)}
              className={`flex min-h-[76px] w-full items-center gap-3 px-4 text-left transition sm:px-5 ${
                selected
                  ? 'bg-accent-500/10 ring-1 ring-inset ring-accent-500/35'
                  : 'hover:bg-ink-800/60'
              }`}
              aria-pressed={selected}
            >
              <ProjectGlyph active={project.activeModelVersionId !== null} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium text-ink-50">{project.name}</span>
                  <ProjectState project={project} />
                </span>
                <span className="mt-1 block truncate text-xs text-ink-200/55">
                  {project.description ?? 'No description yet'}
                </span>
              </span>
              <span className="hidden shrink-0 text-right text-xs text-ink-200/45 sm:block">
                <span className="block vm-label">Updated</span>
                {formatShortDate(project.updatedAt)}
              </span>
              <span aria-hidden className="text-ink-200/35">
                ›
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function ProjectInspector({
  project,
  showThumbnail,
  thumbnails,
}: {
  project: ProjectDto | null;
  showThumbnail: boolean;
  thumbnails: Map<string, string>;
}) {
  if (!project) {
    return (
      <div className="vm-card-empty p-5 text-center">
        <p className="text-sm font-medium text-ink-100">Select a project</p>
        <p className="mt-1 text-xs text-ink-200/55">Its current review context will appear here.</p>
      </div>
    );
  }

  const hasActiveModel = project.activeModelVersionId !== null;
  return (
    <div className="vm-card overflow-hidden">
      <div className="relative flex aspect-[16/9] items-center justify-center border-b border-ink-700/70 bg-gradient-to-br from-ink-800 via-ink-900 to-accent-700/20">
        <ProjectGlyph active={hasActiveModel} large />
        {showThumbnail && project.activeModelVersionId ? (
          <ProjectThumbnail
            key={`${project.id}:${project.activeModelVersionId}`}
            projectId={project.id}
            versionId={project.activeModelVersionId}
            cache={thumbnails}
          />
        ) : null}
      </div>
      <div className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="vm-label">Selected project</p>
            <h2 className="mt-1 truncate text-base font-semibold text-ink-50" title={project.name}>
              {project.name}
            </h2>
          </div>
          <ProjectState project={project} />
        </div>
        <p className="mt-3 min-h-10 text-sm leading-relaxed text-ink-200/60">
          {project.description ??
            'Add a description in the project workspace to give reviewers context.'}
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-ink-700/70 pt-4 text-xs">
          <div>
            <dt className="vm-label">Created</dt>
            <dd className="mt-1 text-ink-100">{formatShortDate(project.createdAt)}</dd>
          </div>
          <div>
            <dt className="vm-label">Updated</dt>
            <dd className="mt-1 text-ink-100">{formatShortDate(project.updatedAt)}</dd>
          </div>
        </dl>
        <Link
          href={`/dashboard/projects/${project.id}`}
          className="vm-btn-primary mt-5 min-h-10 w-full"
        >
          Open project
          <span aria-hidden>→</span>
        </Link>
        <p className="mt-3 text-center text-[11px] text-ink-200/45">
          Preview and sharing controls are available in the project workspace.
        </p>
      </div>
    </div>
  );
}

function ProjectState({ project }: { project: ProjectDto }) {
  const hasActiveModel = project.activeModelVersionId !== null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
        hasActiveModel
          ? 'border-status-ready-500/30 bg-status-ready-900/35 text-status-ready-300'
          : 'border-ink-600 bg-ink-800/60 text-ink-200/55'
      }`}
    >
      <span
        aria-hidden
        className={`h-1.5 w-1.5 rounded-full ${hasActiveModel ? 'bg-status-ready-400' : 'bg-ink-400'}`}
      />
      {hasActiveModel ? 'Active model' : 'No model'}
    </span>
  );
}

function EmptyProjects({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="vm-card-empty mt-4 p-10 text-center">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-md bg-accent-500/15 text-accent-100 ring-1 ring-accent-500/25">
        <ProjectsIcon />
      </div>
      <h2 className="mt-4 text-base font-medium text-ink-50">Start your first review</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-ink-200/60">
        Create a project, upload a GLB or GLTF scene, then share a focused 3D review with a client.
      </p>
      <button type="button" onClick={onCreate} className="vm-btn-primary mt-5 min-h-10">
        Create project
      </button>
    </div>
  );
}

function NoSearchResults({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <div className="vm-card-empty mt-4 p-10 text-center">
      <h2 className="text-base font-medium text-ink-50">No matching projects</h2>
      <p className="mt-2 text-sm text-ink-200/60">
        Nothing matches <span className="font-medium text-ink-100">“{query.trim()}”</span>.
      </p>
      <button type="button" className="vm-btn-secondary mt-5 min-h-10" onClick={onClear}>
        Clear search
      </button>
    </div>
  );
}

function ProjectGlyph({ active, large = false }: { active: boolean; large?: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-md border ${
        large ? 'h-14 w-14' : 'h-9 w-9'
      } ${
        active
          ? 'border-accent-500/35 bg-accent-500/15 text-accent-100'
          : 'border-ink-700 bg-ink-800 text-ink-200/55'
      }`}
    >
      <svg
        viewBox="0 0 20 20"
        fill="none"
        className={large ? 'h-7 w-7' : 'h-4 w-4'}
        stroke="currentColor"
        strokeWidth="1.4"
      >
        <path d="m10 2.75 6 3.5v7L10 16.75l-6-3.5v-7l6-3.5Z" strokeLinejoin="round" />
        <path d="m4 6.25 6 3.5 6-3.5M10 9.75v7" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function SearchIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      fill="none"
      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-200/45"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <circle cx="8.75" cy="8.75" r="4.75" />
      <path d="m12.5 12.5 3.5 3.5" strokeLinecap="round" />
    </svg>
  );
}

function ProjectsIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      fill="none"
      className="h-5 w-5"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <path d="M4.5 5.25h11v10h-11z" />
      <path d="M7 3.5h6M7 16.5h6" strokeLinecap="round" />
    </svg>
  );
}

function formatShortDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value));
}

function trapFocus(event: React.KeyboardEvent<HTMLDivElement>) {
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
