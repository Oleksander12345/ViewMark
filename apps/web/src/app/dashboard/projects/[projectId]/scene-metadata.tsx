'use client';

import type {
  PersistedPerMeshEntryDto,
  PersistedSceneAnalysisDto,
  SceneAnalysisResponseDto,
  ScenePerformanceTier,
} from '@viewmark/contracts';
import { useEffect, useMemo, useState } from 'react';

import { api } from '@/lib/api';

import { CollapsibleSection } from './collapsible-section';

type Props = {
  modelVersionId: string | null;
  refreshKey: unknown;
};

const TIER_STYLES: Record<ScenePerformanceTier, string> = {
  good: 'bg-emerald-500/20 text-emerald-200 ring-emerald-400/40',
  medium: 'bg-amber-500/20 text-amber-100 ring-amber-400/40',
  heavy: 'bg-red-500/25 text-red-100 ring-red-400/40',
};

const TOP_MESHES_PREVIEW = 50;

export function SceneMetadataSection({ modelVersionId, refreshKey }: Props) {
  const [data, setData] = useState<SceneAnalysisResponseDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!modelVersionId) {
      setData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getSceneAnalysis(modelVersionId)
      .then((r) => {
        if (!cancelled) setData(r);
      })
      .catch((err) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : 'Failed to load scene analysis');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modelVersionId, refreshKey]);

  return (
    <CollapsibleSection
      title="Scene Metadata"
      hint="Mesh / triangle / material counts, bounds, and the heaviest meshes."
      trailing={loading ? <span className="text-xs text-ink-200/50">refreshing…</span> : null}
    >
      {error ? <p className="mb-3 text-sm text-red-300">{error}</p> : null}

      {!modelVersionId ? (
        <p className="text-sm text-ink-200/60">
          Computed automatically after a model becomes ready.
        </p>
      ) : !data ? null : !data.available ? (
        <p className="text-sm text-ink-200/60">
          {data.error
            ? 'Scene analysis is not available yet. The latest run failed — see details below.'
            : 'Scene analysis has not run for this version yet.'}
          {data.error ? (
            <span className="mt-2 block rounded bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {data.error.message}
              <span className="ml-1 text-red-200/60">
                · {new Date(data.error.analyzedAt).toLocaleString()}
              </span>
            </span>
          ) : null}
        </p>
      ) : data.sceneAnalysis ? (
        <SceneMetadataBody
          analysis={data.sceneAnalysis}
          error={data.error}
          scenePackage={data.scenePackage}
        />
      ) : null}
    </CollapsibleSection>
  );
}

function SceneMetadataBody({
  analysis,
  error,
  scenePackage,
}: {
  analysis: PersistedSceneAnalysisDto;
  error: SceneAnalysisResponseDto['error'];
  scenePackage: SceneAnalysisResponseDto['scenePackage'];
}) {
  const { summary, perMesh, perMeshTruncated, originalPerMeshCount, limit } = analysis;

  const topMeshes = useMemo(
    () =>
      [...perMesh]
        .sort((a, b) => (b.triangleCount ?? 0) - (a.triangleCount ?? 0))
        .slice(0, TOP_MESHES_PREVIEW),
    [perMesh],
  );

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ring-1 ${TIER_STYLES[summary.performance]}`}
        >
          {summary.performance}
        </span>
        <span className="text-xs text-ink-200/55">
          analyzed {new Date(analysis.analyzedAt).toLocaleString()}
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
        <Row k="Meshes" v={fmt(summary.meshCount)} />
        <Row k="Renderable" v={fmt(summary.renderableMeshCount)} />
        <Row k="Materials" v={fmt(summary.materialCount)} />
        <Row k="Textures" v={fmt(summary.textureCount)} />
        <Row k="Vertices" v={fmt(summary.vertexCount)} />
        <Row k="Triangles" v={`~ ${fmt(summary.triangleCount)}`} />
        <Row k="File size" v={fmtBytes(summary.fileSize)} />
        <Row
          k="Bounds"
          v={
            summary.bounds
              ? `${summary.bounds.size.x.toFixed(2)} × ${summary.bounds.size.y.toFixed(2)} × ${summary.bounds.size.z.toFixed(2)} m`
              : '—'
          }
        />
        <Row
          k="perMesh"
          v={
            perMeshTruncated
              ? `${fmt(perMesh.length)} stored of ${fmt(originalPerMeshCount)} (cap ${fmt(limit)})`
              : fmt(perMesh.length)
          }
        />
      </dl>

      {scenePackage ? (
        <div className="rounded-md border border-accent-500/20 bg-accent-500/5 px-3 py-2 text-xs">
          <div className="flex items-baseline justify-between">
            <span className="font-medium text-accent-100">Scene package</span>
            <span className="text-[10px] uppercase tracking-wide text-accent-200/60">WebGPU</span>
          </div>
          <dl className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
            <Row k="Textures in GLB" v={fmt(summary.textureCount)} />
            <Row k="Packaged" v={fmt(scenePackage.extractedTextures)} />
            <Row
              k="Skipped"
              v={
                scenePackage.skippedTextures === 0
                  ? '0'
                  : `${fmt(scenePackage.skippedTextures)} (see warnings)`
              }
            />
          </dl>
          {scenePackage.warnings.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer select-none text-[11px] text-ink-200/80">
                {scenePackage.warnings.length} optimizer warning
                {scenePackage.warnings.length === 1 ? '' : 's'}
              </summary>
              <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto text-[11px] text-ink-200/85">
                {scenePackage.warnings.map((w, i) => (
                  <li key={i} className="rounded bg-ink-950/40 px-2 py-1">
                    <span className="font-mono text-[10px] text-ink-200/55">{w.code}</span>{' '}
                    <span>{w.message}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="rounded bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          The most recent re-run failed: {error.message}
          <span className="ml-1 text-amber-200/60">
            · {new Date(error.analyzedAt).toLocaleString()}
          </span>
        </p>
      ) : null}

      {topMeshes.length > 0 ? (
        <details className="rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-xs">
          <summary className="cursor-pointer select-none text-ink-200/85">
            Top heavy meshes ({Math.min(topMeshes.length, TOP_MESHES_PREVIEW)})
            {perMeshTruncated ? (
              <span className="ml-2 text-[10px] text-amber-200">
                ranked from {fmt(originalPerMeshCount)} entries, only the top {fmt(limit)} are
                stored
              </span>
            ) : null}
          </summary>
          <TopMeshesTable rows={topMeshes} />
        </details>
      ) : null}
    </div>
  );
}

function TopMeshesTable({ rows }: { rows: PersistedPerMeshEntryDto[] }) {
  return (
    <div className="mt-2 max-h-80 overflow-auto">
      <table className="w-full table-fixed text-[11px]">
        <thead className="sticky top-0 bg-ink-900/95 text-ink-200/55">
          <tr>
            <th className="px-2 py-1 text-left">Mesh</th>
            <th className="px-2 py-1 text-right">Tris</th>
            <th className="px-2 py-1 text-right">Verts</th>
            <th className="px-2 py-1 text-left">Material</th>
            <th className="px-2 py-1 text-right">Diagonal</th>
            <th className="px-2 py-1 text-right">Center</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m, i) => (
            <tr key={`${m.name}-${i}`} className="border-t border-ink-700/60">
              <td className="truncate px-2 py-1 font-mono text-ink-200/90" title={m.name}>
                {m.name}
              </td>
              <td className="px-2 py-1 text-right">
                {m.triangleCount != null ? fmt(m.triangleCount) : '—'}
              </td>
              <td className="px-2 py-1 text-right">
                {m.vertexCount != null ? fmt(m.vertexCount) : '—'}
              </td>
              <td
                className="truncate px-2 py-1 font-mono text-ink-200/75"
                title={m.materialName ?? ''}
              >
                {m.materialName ?? '—'}
              </td>
              <td className="px-2 py-1 text-right">
                {m.bounds ? `${m.bounds.diagonal.toFixed(2)} m` : '—'}
              </td>
              <td className="px-2 py-1 text-right font-mono text-[10px] text-ink-200/70">
                {m.bounds
                  ? `${m.bounds.center.x.toFixed(1)}, ${m.bounds.center.y.toFixed(1)}, ${m.bounds.center.z.toFixed(1)}`
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt className="text-ink-200/55">{k}</dt>
      <dd className="text-right text-ink-200/90">{v}</dd>
    </>
  );
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
