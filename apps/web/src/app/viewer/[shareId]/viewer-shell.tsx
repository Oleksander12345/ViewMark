'use client';

import type { PreviewPayloadDto, ViewerPayloadDto } from '@viewmark/contracts';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useState } from 'react';

const WebGpuCanvas = dynamic(() => import('./webgpu-canvas').then((m) => m.WebGpuCanvas), {
  ssr: false,
  loading: () => <LoadingShell label="Loading WebGPU viewer…" />,
});

const ViewerCanvas = dynamic(() => import('./viewer-canvas').then((m) => m.ViewerCanvas), {
  ssr: false,
  loading: () => <LoadingShell label="Loading 3D viewer…" />,
});

type EngineChoice = 'webgpu' | 'babylon';

export function ViewerShell({
  payload,
  initialCommentId,
  initialIssueId,
  shareSettingsHref,
}: {
  payload: ViewerPayloadDto | PreviewPayloadDto;
  initialCommentId?: string;
  initialIssueId?: string;
  shareSettingsHref?: string;
}) {
  const [engine, setEngine] = useState<EngineChoice | null>(null);
  useEffect(() => {
    setEngine(
      new URLSearchParams(window.location.search).get('engine') === 'babylon'
        ? 'babylon'
        : 'webgpu',
    );
  }, []);

  if (engine === null) return <LoadingShell label="Loading 3D viewer…" />;

  const { modelVersion } = payload;
  const resolveAssetUrl = (path: string) => new URL(`/api${path}`, window.location.origin).href;
  const viewerAsset = modelVersion.viewerAsset && {
    ...modelVersion.viewerAsset,
    manifestUrl: resolveAssetUrl(modelVersion.viewerAsset.manifestUrl),
  };
  const scene = {
    ...payload,
    modelVersion: {
      ...modelVersion,
      modelUrl: resolveAssetUrl(modelVersion.modelUrl),
      viewerAsset,
    },
  };
  const unsupported = !hasWebGpu() || !viewerAsset;
  const key = `${payload.shareId ?? 'preview'}:${modelVersion.id}:${initialCommentId ?? ''}:${initialIssueId ?? ''}`;

  function switchRenderer() {
    const nextEngine = engine === 'webgpu' ? 'babylon' : 'webgpu';
    const url = new URL(window.location.href);
    if (nextEngine === 'babylon') url.searchParams.set('engine', nextEngine);
    else url.searchParams.delete('engine');
    window.history.replaceState(window.history.state, '', url);
    setEngine(nextEngine);
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-ink-700 bg-ink-950 px-3 py-1 text-sm">
        {shareSettingsHref ? (
          <span className="mr-auto text-xs text-ink-200/80">
            To add a pin, open a review link with Allow comments enabled.{' '}
            <Link href={shareSettingsHref} className="underline">
              Share settings
            </Link>
          </span>
        ) : (
          <span className="mr-auto text-xs text-ink-200/80">
            {payload.allowComments
              ? engine === 'webgpu'
                ? 'Choose Use compatible renderer, then Add pin to comment on a model surface.'
                : 'Choose Add pin and select a point on the model.'
              : 'Comments are disabled for this review link.'}
          </span>
        )}
        {engine === 'webgpu' || !unsupported ? (
          <button type="button" className="vm-btn-secondary min-h-11" onClick={switchRenderer}>
            {engine === 'webgpu' ? 'Use compatible renderer' : 'Use WebGPU renderer'}
          </button>
        ) : null}
      </div>
      <div className="relative min-h-0 flex-1">
        {engine === 'babylon' ? (
          <ViewerCanvas
            key={key}
            payload={scene}
            initialCommentId={initialCommentId}
            initialIssueId={initialIssueId}
          />
        ) : unsupported ? (
          <UnsupportedWebGpuScreen
            title={viewerAsset ? 'WebGPU unavailable' : 'Scene package unavailable'}
            body="Use the compatible renderer to open the processed model."
          />
        ) : (
          <WebGpuCanvas
            key={key}
            payload={scene}
            initialCommentId={initialCommentId}
            initialIssueId={initialIssueId}
          />
        )}
      </div>
    </div>
  );
}

function hasWebGpu(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator && !!navigator.gpu;
}

function LoadingShell({ label }: { label: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center text-white/80">{label}</div>
  );
}

function UnsupportedWebGpuScreen({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center bg-ink-950 p-6">
      <div className="max-w-md rounded-card border border-accent-500/30 bg-ink-900/70 p-6 text-center shadow-elevated">
        <div className="mx-auto mb-3 inline-flex h-9 w-9 items-center justify-center rounded-md bg-accent-500/20 text-accent-100 ring-1 ring-accent-400/30">
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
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
