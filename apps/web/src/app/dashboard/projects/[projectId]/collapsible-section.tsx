'use client';

import { useState, type ReactNode } from 'react';

type Props = {
  title: ReactNode;
  /** Short helper line under the title — kept visible even when collapsed. */
  hint?: ReactNode;
  /** Right-aligned chips / status / count next to the title. */
  trailing?: ReactNode;
  /** Open by default. Operator/dev sections usually default closed. */
  defaultOpen?: boolean;
  children: ReactNode;
};

/**
 * Lightweight collapsible card used for "advanced" sections (Conversion
 * Report, Scene Metadata) on the project detail page. Keeps the high-value
 * cards (Overview, AI Summary, Issues) front-and-center, while pushing the
 * deep technical reads behind a single click.
 *
 * Native `<details>` semantics → keyboard + a11y work for free. The
 * chevron rotates on open via a CSS sibling-selector + `details[open]`.
 */
export function CollapsibleSection({
  title,
  hint,
  trailing,
  defaultOpen = false,
  children,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      className="group/section vm-card overflow-hidden"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 transition hover:bg-ink-800/30">
        <div className="flex items-center gap-3">
          <Chevron open={open} />
          <div>
            <h2 className="vm-section-title">{title}</h2>
            {hint ? <p className="vm-section-hint">{hint}</p> : null}
          </div>
        </div>
        {trailing ? <div className="flex items-center gap-2">{trailing}</div> : null}
      </summary>
      <div className="border-t border-ink-700/70 px-5 py-4">{children}</div>
    </details>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-flex h-6 w-6 items-center justify-center rounded border border-ink-700 bg-ink-900/60 text-ink-200/70 transition-transform ${
        open ? 'rotate-90' : ''
      }`}
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        className="h-3 w-3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 4l4 4-4 4" />
      </svg>
    </span>
  );
}
