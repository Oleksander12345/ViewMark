import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { apiServer } from '@/lib/api-server';

import { DashboardHeaderMenu } from './header-menu';
import { DashboardSidebar } from './dashboard-sidebar';

/**
 * Sticky dashboard chrome. A subtle blur + bottom border separates the
 * header from the page body without adding visual weight. The brand
 * wordmark uses a small monospace "3D" mark — reads as a 3D-review tool
 * rather than a generic SaaS app.
 *
 * Auth gate: the layout fetches `/auth/me` once per render — if the
 * cookie is missing or invalid we redirect to /login here so every
 * descendant page can assume an authenticated user without re-fetching.
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const session = await apiServer.meOrNull();
  if (!session) redirect('/login');
  const activeWorkspace = session.workspaces.find((w) => w.id === session.activeWorkspaceId);
  const workspaceLabel = activeWorkspace?.name ?? 'Workspace';
  return (
    <div className="min-h-screen lg:pl-60">
      <DashboardSidebar workspaceLabel={workspaceLabel} />
      <header className="sticky top-0 z-20 border-b border-ink-700/60 bg-ink-950/75 backdrop-blur">
        <div className="mx-auto flex max-w-[90rem] items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <Link
            href="/dashboard"
            className="group inline-flex items-center gap-2 text-ink-50 lg:hidden"
            aria-label="ViewMark dashboard"
          >
            <span
              aria-hidden
              className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-gradient-to-br from-accent-500/70 to-accent-700/70 text-[10px] font-mono font-semibold tracking-tight text-white shadow-card ring-1 ring-accent-400/30"
            >
              VM
            </span>
            <span className="text-base font-semibold tracking-tight">ViewMark</span>
            <span className="hidden text-[10px] uppercase tracking-[0.18em] text-ink-200/45 sm:inline">
              3D Review &amp; Intelligence
            </span>
          </Link>
          <DashboardHeaderMenu
            user={session.user}
            workspaceLabel={workspaceLabel}
            workspaceRole={activeWorkspace?.role ?? null}
          />
        </div>
      </header>
      <main className="mx-auto max-w-[90rem] px-4 py-6 sm:px-6 sm:py-8">{children}</main>
    </div>
  );
}
