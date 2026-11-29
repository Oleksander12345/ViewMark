import Link from 'next/link';

type Props = {
  workspaceLabel: string;
};

/**
 * Persistent desktop navigation for the workspace. The settings and storage
 * entries intentionally communicate their current availability instead of
 * routing to placeholder pages that do not exist yet.
 */
export function DashboardSidebar({ workspaceLabel }: Props) {
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-ink-700/70 bg-ink-950/85 px-3 py-4 backdrop-blur lg:flex">
      <Link
        href="/dashboard"
        className="flex items-center gap-2.5 rounded-md px-2 py-2 text-ink-50"
        aria-label="ViewMark projects"
      >
        <span
          aria-hidden
          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-gradient-to-br from-accent-500 to-accent-700 text-[10px] font-mono font-semibold text-white shadow-card ring-1 ring-accent-400/30"
        >
          VM
        </span>
        <span>
          <span className="block text-sm font-semibold tracking-tight">ViewMark</span>
          <span className="block text-[9px] uppercase tracking-[0.16em] text-ink-200/45">
            3D review workspace
          </span>
        </span>
      </Link>

      <nav className="mt-8 space-y-1" aria-label="Workspace navigation">
        <Link
          href="/dashboard"
          className="flex min-h-10 items-center gap-2.5 rounded-md bg-accent-500/15 px-3 text-sm font-medium text-accent-50 ring-1 ring-inset ring-accent-500/25"
          aria-current="page"
        >
          <ProjectsIcon />
          Projects
        </Link>
        <span
          className="flex min-h-10 cursor-not-allowed items-center gap-2.5 rounded-md px-3 text-sm text-ink-200/35"
          aria-disabled="true"
          title="Workspace settings are planned for a later MVP step"
        >
          <SettingsIcon />
          Settings
          <span className="ml-auto text-[9px] uppercase tracking-wide text-ink-200/30">Soon</span>
        </span>
      </nav>

      <div className="mt-auto rounded-card border border-ink-700/70 bg-ink-900/45 p-3">
        <p className="vm-label">Workspace</p>
        <p className="mt-1 truncate text-sm font-medium text-ink-100" title={workspaceLabel}>
          {workspaceLabel}
        </p>
        <p className="mt-3 text-[11px] leading-relaxed text-ink-200/50">
          Storage insights will appear here once usage reporting is available.
        </p>
      </div>
    </aside>
  );
}

function ProjectsIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      fill="none"
      className="h-4 w-4"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <path d="M4.5 5.25h11v10h-11z" />
      <path d="M7 3.5h6M7 16.5h6" strokeLinecap="round" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      fill="none"
      className="h-4 w-4"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <path d="M10 7.25a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5Z" />
      <path
        d="m16 10 1.1-1.1-1.55-2.68-1.48.42a6.2 6.2 0 0 0-1.15-.67L12.6 4.5H7.4l-.32 1.47c-.4.18-.79.4-1.15.67l-1.48-.42L2.9 8.9 4 10c0 .46.05.91.16 1.34l-1.1 1.1 1.55 2.68 1.48-.42c.36.27.75.49 1.15.67l.32 1.47h5.2l.32-1.47c.4-.18.79-.4 1.15-.67l1.48.42 1.55-2.68-1.1-1.1c.11-.43.16-.88.16-1.34Z"
        strokeLinejoin="round"
      />
    </svg>
  );
}
