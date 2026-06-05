'use client';

import type {
  ArchiveDiagnosticsDto,
  ConversionReportDto,
  MaterialNormalizationDto,
  SceneAnalysisResponseDto,
  SceneIssueSummaryDto,
  ScenePerformanceTier,
  SplitExportDto,
  TextureDiagnosticsDto,
} from '@viewmark/contracts';
import { useEffect, useState } from 'react';

import { api } from '@/lib/api';

import { CollapsibleSection } from './collapsible-section';

type Props = {
  modelVersionId: string | null;
  /** Re-fetch when the active version flips. */
  refreshKey: unknown;
};

/**
 * Conversion Report panel rendered on the project detail page (dashboard).
 *
 * Reads dashboard-only fields like `attempt.tempDir` / `attempt.command` —
 * these are never embedded in the public viewer payload. Designed to read
 * out gracefully when fields are missing (e.g. NATIVE_GLB_PASSTHROUGH has
 * no `attempt.command`).
 */
export function ConversionReport({ modelVersionId, refreshKey }: Props) {
  const [report, setReport] = useState<ConversionReportDto | null>(null);
  const [issuesSummary, setIssuesSummary] = useState<SceneIssueSummaryDto | null>(null);
  const [sceneAnalysis, setSceneAnalysis] = useState<SceneAnalysisResponseDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!modelVersionId) {
      setReport(null);
      setIssuesSummary(null);
      setSceneAnalysis(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      api.getConversionReport(modelVersionId),
      api.getSceneIssueSummary(modelVersionId).catch(() => null),
      api.getSceneAnalysis(modelVersionId).catch(() => null),
    ])
      .then(([r, s, a]) => {
        if (cancelled) return;
        setReport(r);
        setIssuesSummary(s);
        setSceneAnalysis(a);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load report');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modelVersionId, refreshKey]);

  const hint = !modelVersionId
    ? 'Upload a model to see its conversion details here.'
    : 'Conversion provider, duration, file sizes, and logs.';

  return (
    <CollapsibleSection
      title="Conversion Report"
      hint={hint}
      trailing={
        loading ? <span className="text-xs text-ink-200/50">refreshing…</span> : null
      }
    >
      {!modelVersionId ? (
        <p className="text-sm text-ink-200/60">
          Upload a model to see its conversion details here.
        </p>
      ) : (
        <>
          {error ? <p className="text-sm text-red-300">{error}</p> : null}
          {report ? (
            <ReportBody
              report={report}
              issuesSummary={issuesSummary}
              sceneAnalysis={sceneAnalysis}
            />
          ) : null}
        </>
      )}
    </CollapsibleSection>
  );
}

function ReportBody({
  report,
  issuesSummary,
  sceneAnalysis,
}: {
  report: ConversionReportDto;
  issuesSummary: SceneIssueSummaryDto | null;
  sceneAnalysis: SceneAnalysisResponseDto | null;
}) {
  const provider = report.conversionProvider;
  const isMax = report.sourceFormat === 'MAX';
  const isMock = provider === 'MOCK';
  const isBatch = provider === 'MAXSCRIPT_3DSMAXBATCH' || provider === 'MAXSCRIPT_3DSMAX';
  const isNative = provider === 'NATIVE_GLB_PASSTHROUGH';

  const providerLabel = (() => {
    if (isMock) return 'Mock conversion';
    if (provider === 'MAXSCRIPT_3DSMAXBATCH') return 'Converted with local 3ds Max batch';
    if (provider === 'MAXSCRIPT_3DSMAX') return 'Converted with local 3ds Max (UI)';
    if (isNative) return 'Native GLB passthrough';
    return null;
  })();

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip status={report.status} />
        <span className="rounded bg-ink-700 px-2 py-0.5 text-[10px] uppercase text-ink-200/80">
          {report.sourceFormat}
        </span>
        {isMax ? (
          <span className="rounded bg-purple-500/15 px-2 py-0.5 text-[10px] uppercase tracking-wide text-purple-200">
            Converted from 3ds Max scene
          </span>
        ) : null}
        {providerLabel ? (
          <span className="rounded bg-blue-500/10 px-2 py-0.5 text-[10px] text-blue-200">
            {providerLabel}
          </span>
        ) : null}
      </div>

      {isMock ? (
        <p className="rounded bg-purple-500/10 px-3 py-2 text-xs text-purple-200">
          Mock conversion result is used in local development.
        </p>
      ) : null}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
        <Row k="File" v={report.originalFileName} />
        <Row k="Original size" v={formatBytes(report.originalSize)} />
        {report.attempt?.outputFileSize != null ? (
          <Row k="Output size" v={formatBytes(report.attempt.outputFileSize)} />
        ) : null}
        <Row k="Started" v={formatTime(report.conversionStartedAt)} />
        <Row k="Finished" v={formatTime(report.conversionFinishedAt)} />
        <Row k="Duration" v={formatDuration(report.durationMs)} />
        {report.attempt?.mode ? <Row k="Mode" v={report.attempt.mode} /> : null}
        {report.attempt?.platform ? <Row k="Platform" v={report.attempt.platform} /> : null}
        {report.job?.attempts != null ? (
          <Row k="Attempts" v={String(report.job.attempts)} />
        ) : null}
      </dl>

      {report.errorMessage ? (
        <div className="rounded bg-red-500/10 px-3 py-2 text-xs text-red-200">
          <div className="font-medium">Error</div>
          <p className="mt-1 leading-snug">{report.errorMessage}</p>
        </div>
      ) : null}

      {/* Operator-only details (script path, temp dir, command) — never sent to the public viewer. */}
      {(report.attempt?.scriptPath || report.attempt?.tempDir || report.attempt?.command) && (
        <details className="rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-xs text-ink-200/75">
          <summary className="cursor-pointer select-none text-ink-200/85">
            Operator details
          </summary>
          <dl className="mt-2 grid grid-cols-[100px_1fr] gap-y-1">
            {report.attempt?.scriptPath ? (
              <Row k="Script" v={report.attempt.scriptPath} mono />
            ) : null}
            {report.attempt?.tempDir ? (
              <Row k="Temp dir" v={report.attempt.tempDir} mono />
            ) : null}
            {report.attempt?.command ? (
              <Row k="Command" v={report.attempt.command} mono />
            ) : null}
            {report.hasLogs && report.logsKey ? (
              <Row k="Logs" v={report.logsKey} mono />
            ) : null}
          </dl>
        </details>
      )}

      {report.attempt?.archive ? (
        <ArchiveBlock archive={report.attempt.archive} sourceFormat={report.sourceFormat} />
      ) : null}

      {report.attempt?.textureDiagnostics ? (
        <TextureDiagnosticsBlock
          diagnostics={report.attempt.textureDiagnostics}
          scenePackage={sceneAnalysis?.scenePackage ?? null}
        />
      ) : (
        <TextureDiagnosticsMissingBlock sourceFormat={report.sourceFormat} />
      )}

      {report.attempt?.splitExport && report.attempt.splitExport.partsCount > 0 ? (
        <SplitExportBlock splitExport={report.attempt.splitExport} />
      ) : null}

      {report.attempt?.materialNormalization &&
      report.attempt.materialNormalization.normalizedMaterialCount > 0 ? (
        <MaterialNormalizationBlock normalization={report.attempt.materialNormalization} />
      ) : null}

      {issuesSummary ? (
        <div className="rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-xs">
          <div className="font-medium text-ink-200/85">Scene checks</div>
          {issuesSummary.total === 0 ? (
            <p className="mt-1 text-ink-200/55">No scene issues detected.</p>
          ) : (
            <div className="mt-1 flex flex-wrap gap-3 text-ink-200/75">
              <span className="text-red-300">
                <strong>{issuesSummary.bySeverity.CRITICAL}</strong> critical
              </span>
              <span className="text-amber-200">
                <strong>{issuesSummary.bySeverity.WARNING}</strong> warning
              </span>
              <span className="text-blue-200">
                <strong>{issuesSummary.bySeverity.INFO}</strong> info
              </span>
              <span className="text-ink-200/55">
                ({issuesSummary.open} open · {issuesSummary.ignored} ignored ·{' '}
                {issuesSummary.resolved} resolved)
              </span>
            </div>
          )}
        </div>
      ) : null}

      {sceneAnalysis?.available && sceneAnalysis.sceneAnalysis ? (
        <SceneAnalysisCompactRow analysis={sceneAnalysis.sceneAnalysis} />
      ) : null}
    </div>
  );
}

const PERF_BADGE_STYLES: Record<ScenePerformanceTier, string> = {
  good: 'bg-emerald-500/15 text-emerald-200',
  medium: 'bg-amber-500/15 text-amber-200',
  heavy: 'bg-red-500/20 text-red-200',
};

type TextureInterpretation = {
  tone: 'info' | 'warn';
  text: string;
};

/**
 * Pure helper extracted so the dashboard's "why is my model untextured?"
 * messaging is unit-testable without mounting React. Returns an ordered
 * list of plain-English messages derived from the diagnostics + scene
 * package; the dashboard renders them as a stack.
 *
 * The 4 canonical cases (per the task spec):
 *   - `bitmapTextureCount = 0`              → "no bitmap textures in scene"
 *   - `missingTextureCount > 0`             → "external bitmaps unavailable"
 *   - embedding attempted but extracted = 0 → "GLB came back with no embeddable textures"
 *   - `unsupportedMaterialClasses[]`        → "consider Standard / Physical Material"
 */
export function interpretTextureDiagnostics(
  d: TextureDiagnosticsDto,
  scenePackage: SceneAnalysisResponseDto['scenePackage'],
): TextureInterpretation[] {
  const out: TextureInterpretation[] = [];
  if (d.bitmapTextureCount === 0) {
    out.push({
      tone: 'info',
      text: '3ds Max did not detect bitmap textures in this scene.',
    });
  }
  if (d.missingTextureCount > 0) {
    out.push({
      tone: 'warn',
      text: 'The .max file references bitmap files that are unavailable on this machine.',
    });
  }
  if (
    d.textureEmbeddingAttempted &&
    scenePackage != null &&
    scenePackage.extractedTextures === 0 &&
    d.bitmapTextureCount > 0
  ) {
    out.push({
      tone: 'warn',
      text: 'Embedding was attempted, but the exported GLB did not contain extractable textures.',
    });
  }
  if (d.unsupportedMaterialClasses.length > 0) {
    out.push({
      tone: 'warn',
      text: 'Some materials may need conversion to Standard or Physical Material.',
    });
  }
  return out;
}

/**
 * Texture pipeline block — surfaces the diagnostics the MAXScript
 * collected before export plus the scene-package outcome. Designed
 * specifically to answer "why is my model untextured?" without exposing
 * any host filesystem paths (basenames only).
 */
function TextureDiagnosticsBlock({
  diagnostics,
  scenePackage,
}: {
  diagnostics: TextureDiagnosticsDto;
  scenePackage: SceneAnalysisResponseDto['scenePackage'];
}) {
  const {
    bitmapTextureCount,
    existingBitmapCount,
    missingTextureCount,
    missingTextureBasenames,
    unsupportedMaterialClasses,
    textureEmbeddingMode,
    textureEmbeddingAttempted,
    embeddingAttempts,
    relink,
  } = diagnostics;

  const hasMissing = missingTextureCount > 0;
  const hasUnsupported = unsupportedMaterialClasses.length > 0;
  const interpretations = interpretTextureDiagnostics(diagnostics, scenePackage);
  const tone =
    hasMissing || hasUnsupported
      ? 'border-amber-500/30 bg-amber-500/[0.04]'
      : 'border-ink-700 bg-ink-900/40';

  return (
    <div className={`rounded border ${tone} px-3 py-2 text-xs`}>
      <div className="flex items-baseline justify-between">
        <div className="font-medium text-ink-200/85">Texture pipeline</div>
        <span className="text-[10px] uppercase tracking-wide text-ink-200/45">
          3ds Max → GLB → Scene Package → Viewer
        </span>
      </div>

      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        <Row k="Bitmaps detected" v={String(bitmapTextureCount)} />
        <Row k="Found on disk" v={String(existingBitmapCount)} />
        <Row
          k="Missing"
          v={
            hasMissing
              ? `${missingTextureCount} (${missingTextureBasenames.length} listed)`
              : '0'
          }
        />
        <Row k="Embedding attempted" v={textureEmbeddingAttempted ? 'yes' : 'no'} />
        <Row k="Embedding mode" v={textureEmbeddingMode} />
        {relink ? (
          <>
            <Row
              k="Relinked by basename"
              v={`${relink.relinkedTextureCount} of ${relink.missingTextureCountBeforeRelink}`}
            />
            <Row k="Missing after relink" v={String(relink.missingTextureCountAfterRelink)} />
          </>
        ) : null}
        {scenePackage ? (
          <>
            <Row k="Packaged" v={String(scenePackage.extractedTextures)} />
            <Row
              k="Optimizer skipped"
              v={scenePackage.skippedTextures === 0 ? '0' : String(scenePackage.skippedTextures)}
            />
          </>
        ) : null}
      </dl>

      {relink && relink.relinkedTextureBasenames.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer select-none text-emerald-200/85">
            Relinked textures ({relink.relinkedTextureBasenames.length})
            <span className="ml-2 text-[10px] uppercase tracking-wide text-ink-200/45">
              from archive
            </span>
          </summary>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto font-mono text-[10px] text-ink-200/75">
            {relink.relinkedTextureBasenames.map((name) => (
              <li key={name} className="truncate">
                {name}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {interpretations.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {interpretations.map((m, i) => (
            <li
              key={i}
              className={`rounded px-2 py-1.5 text-[11px] leading-snug ${
                m.tone === 'warn'
                  ? 'bg-amber-500/10 text-amber-200/95'
                  : 'bg-ink-950/40 text-ink-200/80'
              }`}
            >
              {m.text}
            </li>
          ))}
        </ul>
      ) : null}

      {hasMissing ? (
        <details className="mt-2">
          <summary className="cursor-pointer select-none text-amber-200/85">
            Missing bitmap files ({missingTextureBasenames.length} shown)
          </summary>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto font-mono text-[10px] text-ink-200/75">
            {missingTextureBasenames.map((name) => (
              <li key={name} className="truncate">
                {name}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {hasUnsupported ? (
        <div className="mt-2">
          <div className="text-amber-200/85">Unsupported material classes</div>
          <p className="mt-1 text-[11px] text-ink-200/75">
            {unsupportedMaterialClasses.join(', ')}
          </p>
        </div>
      ) : null}

      {embeddingAttempts.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer select-none text-ink-200/85">
            Embedding attempts ({embeddingAttempts.length})
            <span className="ml-2 text-[10px] uppercase tracking-wide text-ink-200/45">
              operator
            </span>
          </summary>
          <ul className="mt-1.5 max-h-48 space-y-0.5 overflow-y-auto text-[10px]">
            {embeddingAttempts.map((a, i) => (
              <li
                key={i}
                className="flex items-baseline gap-2 rounded bg-ink-950/40 px-2 py-1"
              >
                <span
                  aria-hidden
                  className={`shrink-0 font-mono ${
                    a.ok ? 'text-emerald-300' : 'text-ink-200/45'
                  }`}
                >
                  {a.ok ? '✓' : '·'}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-ink-200/85">
                  {a.label}
                </span>
                {a.detail ? (
                  <span className="shrink-0 text-ink-200/55">{a.detail}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {hasMissing || hasUnsupported ? (
        <p className="mt-2 rounded bg-ink-950/40 px-2 py-1.5 text-[11px] leading-snug text-ink-200/75">
          If a .max scene references external bitmap files that are not
          available to 3ds Max during batch export, textures may be
          missing. For best results, keep texture files available next to
          the .max — or use the future ZIP upload flow.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Rendered when conversion ran through the MAX path but no
 * `textureDiagnostics` made it into the DTO. Common cause: the
 * MAXScript crashed before writing `report.json` (the previous
 * regression on Max 2027.1), so the worker fell back to
 * `sanitizedReport = null` and never patched the field.
 */
function TextureDiagnosticsMissingBlock({
  sourceFormat,
}: {
  sourceFormat: ConversionReportDto['sourceFormat'];
}) {
  if (sourceFormat !== 'MAX') return null;
  return (
    <div className="rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-xs">
      <div className="flex items-baseline justify-between">
        <div className="font-medium text-ink-200/85">Texture pipeline</div>
        <span className="text-[10px] uppercase tracking-wide text-ink-200/45">
          3ds Max → GLB → Scene Package → Viewer
        </span>
      </div>
      <p className="mt-2 rounded bg-ink-950/40 px-2 py-1.5 text-[11px] leading-snug text-ink-200/75">
        Texture diagnostics are not available for this conversion. Either
        the .max ran through a converter that doesn't emit{' '}
        <code className="font-mono">report.json</code> (e.g. the dev mock),
        or the MAXScript crashed before writing it. Re-run the conversion
        with the latest worker to populate this section.
      </p>
    </div>
  );
}

/**
 * MAX archive extraction summary. Surfaced only for `sourceFormat ===
 * MAX_ARCHIVE` conversions — the `archive` field is null for plain
 * `.max` uploads, in which case the parent component just doesn't render
 * us. Basenames only — never the worker temp dir.
 */
function ArchiveBlock({
  archive,
  sourceFormat,
}: {
  archive: ArchiveDiagnosticsDto;
  sourceFormat: ConversionReportDto['sourceFormat'];
}) {
  return (
    <div className="rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-xs">
      <div className="flex items-baseline justify-between">
        <div className="font-medium text-ink-200/85">Archive</div>
        <span className="text-[10px] uppercase tracking-wide text-ink-200/45">
          {sourceFormat === 'MAX_ARCHIVE' ? 'ZIP → 3ds Max' : sourceFormat}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        <Row k="Files" v={archive.archiveFileCount.toLocaleString('en-US')} />
        <Row k="Compressed" v={formatBytes(archive.archiveCompressedBytes)} />
        <Row k="Uncompressed" v={formatBytes(archive.archiveUncompressedBytes)} />
        <Row k="Max file" v={archive.maxFileBasename || '—'} mono />
        <Row k="Texture candidates" v={String(archive.textureCandidateCount)} />
        <Row k="Asset roots" v={String(archive.assetSearchRootCount)} />
      </dl>
      {archive.rejectedEntries > 0 ? (
        <p className="mt-2 rounded bg-amber-500/10 px-2 py-1.5 text-[11px] leading-snug text-amber-200/95">
          {archive.rejectedEntries} entries were rejected by the safety
          filter (path traversal, symlinks, or unsafe extensions). Conversion
          continued; the archive may be hand-packed.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Split-export summary — strategy + per-part stats. Only rendered when
 * the strategy actually produced parts (`splitExport.partsCount > 0`),
 * so the report stays quiet for single-export runs.
 */
function SplitExportBlock({ splitExport }: { splitExport: SplitExportDto }) {
  const total =
    splitExport.totalOutputSize ||
    splitExport.partOutputSizes.reduce((a, b) => a + b, 0);
  return (
    <div className="rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-xs">
      <div className="flex items-baseline justify-between">
        <div className="font-medium text-ink-200/85">Split export</div>
        <span className="text-[10px] uppercase tracking-wide text-ink-200/45">
          {splitExport.splitStrategy}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        <Row k="Parts" v={String(splitExport.partsCount)} />
        <Row k="Batch size" v={`${splitExport.splitBatchNodes} nodes`} />
        <Row k="Total output" v={formatBytes(total)} />
        <Row k="Merge" v={splitExport.mergeStatus} />
      </dl>
      {splitExport.partsCount > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer select-none text-ink-200/85">
            Per-part stats ({splitExport.partsCount})
          </summary>
          <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto text-[10px]">
            {splitExport.partBasenames.map((name, i) => (
              <li
                key={name}
                className="flex items-baseline gap-3 rounded bg-ink-950/40 px-2 py-1"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-ink-200/85">
                  {name}
                </span>
                <span className="shrink-0 text-ink-200/55">
                  {formatBytes(splitExport.partOutputSizes[i] ?? 0)}
                </span>
                <span className="shrink-0 text-ink-200/55">
                  {(splitExport.partDurations[i] ?? 0).toLocaleString('en-US')} ms
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** Material proxy normalization summary (opt-in stage). */
function MaterialNormalizationBlock({
  normalization,
}: {
  normalization: MaterialNormalizationDto;
}) {
  return (
    <div className="rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-xs">
      <div className="flex items-baseline justify-between">
        <div className="font-medium text-ink-200/85">Material normalization</div>
        <span className="text-[10px] uppercase tracking-wide text-ink-200/45">
          risk: {normalization.fallbackMaterialRisk}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        <Row
          k="Normalized"
          v={`${normalization.normalizedMaterialCount} material${
            normalization.normalizedMaterialCount === 1 ? '' : 's'
          }`}
        />
        <Row
          k="Source classes"
          v={
            normalization.normalizedMaterialClasses.length > 0
              ? normalization.normalizedMaterialClasses.join(', ')
              : '—'
          }
        />
      </dl>
      <p className="mt-2 rounded bg-ink-950/40 px-2 py-1.5 text-[11px] leading-snug text-ink-200/75">
        V-Ray/Corona-style materials were proxied with Standard/Physical
        equivalents before export. Only diffuse + base color textures are
        copied — surface quality may differ from the original render.
      </p>
    </div>
  );
}

function SceneAnalysisCompactRow({
  analysis,
}: {
  analysis: NonNullable<SceneAnalysisResponseDto['sceneAnalysis']>;
}) {
  const { summary } = analysis;
  return (
    <div className="rounded border border-ink-700 bg-ink-900/40 px-3 py-2 text-xs">
      <div className="font-medium text-ink-200/85">Scene metadata</div>
      <div className="mt-1 flex flex-wrap gap-3 text-ink-200/75">
        <span>
          ~ <strong>{summary.triangleCount.toLocaleString('en-US')}</strong> triangles
        </span>
        <span>
          <strong>{summary.renderableMeshCount.toLocaleString('en-US')}</strong> meshes
        </span>
        <span
          className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ${PERF_BADGE_STYLES[summary.performance]}`}
        >
          {summary.performance}
        </span>
        <span className="text-ink-200/55">
          analyzed {new Date(analysis.analyzedAt).toLocaleString()}
        </span>
        <span className="text-ink-200/55">See "Scene metadata" below for details.</span>
      </div>
    </div>
  );
}

function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-ink-200/55">{k}</dt>
      <dd className={`${mono ? 'break-all font-mono text-[11px]' : ''} text-right text-ink-200/90`}>
        {v}
      </dd>
    </>
  );
}

function StatusChip({ status }: { status: ConversionReportDto['status'] }) {
  const styles: Record<ConversionReportDto['status'], string> = {
    UPLOADING: 'bg-amber-500/10 text-amber-300',
    QUEUED: 'bg-amber-500/10 text-amber-300',
    CONVERTING: 'bg-purple-500/10 text-purple-300',
    OPTIMIZING: 'bg-amber-500/10 text-amber-300',
    READY: 'bg-emerald-500/10 text-emerald-300',
    FAILED: 'bg-red-500/10 text-red-300',
  };
  return (
    <span className={`rounded px-2 py-0.5 text-[10px] uppercase tracking-wide ${styles[status]}`}>
      {status.toLowerCase()}
    </span>
  );
}

function formatBytes(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString();
}

function formatDuration(ms: number | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}
