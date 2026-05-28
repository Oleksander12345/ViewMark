import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * Sticky dashboard chrome. A subtle blur + bottom border separates the
 * header from the page body without adding visual weight. The brand
 * wordmark uses a small monospace "3D" mark — reads as a 3D-review tool
 * rather than a generic SaaS app.
 */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-ink-700/60 bg-ink-950/75 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3">
          <Link
            href="/dashboard"
            className="group inline-flex items-center gap-2 text-ink-50"
            aria-label="ViewMark dashboard"
          >
            <span
              aria-hidden
              className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-gradient-to-br from-accent-500/70 to-accent-700/70 text-[10px] font-mono font-semibold tracking-tight text-white shadow-card ring-1 ring-accent-400/30"
            >
              VM
            </span>
            <span className="text-base font-semibold tracking-tight">
              ViewMark
            </span>
            <span className="hidden text-[10px] uppercase tracking-[0.18em] text-ink-200/45 sm:inline">
              3D Review &amp; Intelligence
            </span>
          </Link>
          <nav className="flex items-center gap-3 text-xs text-ink-200/70">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-ink-700/80 bg-ink-900/60 px-2 py-1">
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-status-ready-400" />
              Dev workspace
            </span>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
    </div>
  );
}
