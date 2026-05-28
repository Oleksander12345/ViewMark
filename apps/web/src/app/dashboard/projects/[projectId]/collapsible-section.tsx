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
 * Uses native `<details>` semantics so keyboard / a11y work without extra
 * code.
 */
export function CollapsibleSection({ title, hint, trailing, defaultOpen = false, children }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      className="rounded-md border border-ink-700 bg-ink-900/50"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-md px-5 py-4 hover:bg-ink-800/30">
        <div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-block text-ink-200/55 transition-transform ${open ? 'rotate-90' : ''}`}
              aria-hidden
            >
              ▸
            </span>
            <h2 className="text-lg font-medium">{title}</h2>
          </div>
          {hint ? <p className="ml-5 mt-0.5 text-xs text-ink-200/55">{hint}</p> : null}
        </div>
        {trailing ? <div className="flex items-center gap-2">{trailing}</div> : null}
      </summary>
      <div className="border-t border-ink-700/70 px-5 py-4">{children}</div>
    </details>
  );
}
