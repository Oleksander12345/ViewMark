'use client';

import type { ViewerPayloadDto } from '@viewmark/contracts';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';

/**
 * The public viewer route. Primary path is the WebGPU-native ViewMark
 * viewer that consumes a Scene Package. Babylon.js remains as a
 * dev-only fallback behind `?engine=babylon`.
 *
 * Engine selection is intentionally explicit so a regression in the
 * WebGPU path doesn't silently mask itself behind a Babylon render —
 * we want failures to be loud during this transition.
 */

const WebGpuCanvas = dynamic(() => import('./webgpu-canvas').then((m) => m.WebGpuCanvas), {
  ssr: false,
  loading: () => <LoadingShell label="Loading WebGPU viewer…" />,
});

const ViewerCanvas = dynamic(() => import('./viewer-canvas').then((m) => m.ViewerCanvas), {
  ssr: false,
  loading: () => <LoadingShell label="Loading 3D viewer…" />,
});

type EngineChoice = 'webgpu' | 'babylon';

export function ViewerShell({ payload }: { payload: ViewerPayloadDto }) {
  const engine = useEngineChoice(payload);

  if (engine === null) return <LoadingShell label="Loading 3D viewer…" />;

  if (engine === 'babylon') {
    return <ViewerCanvas payload={payload} />;
  }

  // WebGPU primary path.
  if (!hasWebGpu()) {
    return <UnsupportedWebGpuScreen />;
  }
  if (!payload.modelVersion.viewerAsset) {
    // Worker hasn't produced a scene package yet (older upload, or the
    // optimizer failed). Show a clear message instead of silently
    // falling back to the deprecated engine — keeps the transition loud.
    return (
      <UnsupportedWebGpuScreen
        title="Scene package not ready"
        body="This model hasn't been packaged for the WebGPU viewer yet. Re-upload the model, or open this URL with ?engine=babylon to use the legacy renderer."
      />
    );
  }
  return <WebGpuCanvas payload={payload} />;
}

function useEngineChoice(payload: ViewerPayloadDto): EngineChoice | null {
  // SSR returns null until the client-side effect resolves the query string.
  const [choice, setChoice] = useState<EngineChoice | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') {
      setChoice('webgpu');
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const engineParam = params.get('engine');
    if (engineParam === 'babylon') {
      setChoice('babylon');
    } else {
      setChoice('webgpu');
    }
    // payload referenced so a hot-reload swap of the share-link payload
    // triggers a re-decision (e.g. viewerAsset becoming available).
    void payload;
  }, [payload]);
  return choice;
}

function hasWebGpu(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator && !!navigator.gpu;
}

function LoadingShell({ label }: { label: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center text-white/80">{label}</div>
  );
}

function UnsupportedWebGpuScreen({
  title = 'WebGPU required',
  body = 'This experimental ViewMark viewer requires WebGPU. Please use Chrome or Edge with WebGPU enabled, or open this URL with ?engine=babylon for the legacy renderer.',
}: {
  title?: string;
  body?: string;
}) {
  return (
    <div className="flex h-full w-full items-center justify-center bg-ink-950 p-6">
      <div className="max-w-md rounded-card border border-accent-500/30 bg-ink-900/70 p-6 text-center shadow-elevated">
        <div className="mx-auto mb-3 inline-flex h-9 w-9 items-center justify-center rounded-md bg-accent-500/20 text-accent-100 ring-1 ring-accent-400/30">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M4 6h16v12H4z" />
            <path d="M8 18v3M16 18v3" strokeLinecap="round" />
          </svg>
        </div>
        <h1 className="text-lg font-semibold text-ink-50">{title}</h1>
        <p className="mt-2 text-sm text-ink-200/75">{body}</p>
      </div>
    </div>
  );
}
