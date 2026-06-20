import { basename } from 'node:path';

/**
 * Parse + sanitize the `report.json` produced by `export-to-glb.ms`.
 *
 * The MAXScript writes absolute Windows paths into `missingTextures` and
 * embedding-attempt records. Anything that lands on `ModelVersion.metadata`
 * can eventually surface in the conversion-report DTO, which the
 * dashboard fetches over plain HTTP. Two safety rules:
 *
 *   1. **Never persist full host paths.** Bitmap paths collapse to
 *      basenames (`C:\textures\oak.jpg` → `oak.jpg`). Operators who
 *      need the full picture can read `stdout.log` / `stderr.log` in the
 *      kept temp dir.
 *   2. **Cap every array.** A pathological scene with thousands of
 *      missing bitmaps should not bloat the DB row or the JSON payload.
 *
 * Everything here is pure + sync so it's trivially unit-testable.
 */

/**
 * One MAXScript attempt to flip an embedding-related glTF exporter
 * option. `label` carries the property name the script tried;
 * `ok=true` means MAXScript didn't throw on the assignment (the value
 * stuck); `detail` is either "set" on success or a short MAXScript
 * exception string on failure.
 *
 * This is the only signal we have for "which property name the
 * installed Autodesk glTF Exporter actually understands on this
 * version of 3ds Max" — surface it on the dashboard or we forever
 * guess in the dark.
 */
export type EmbeddingAttempt = {
  label: string;
  ok: boolean;
  /** Trimmed to {@link MAX_EMBEDDING_DETAIL} chars. */
  detail?: string;
};

export type TextureRelink = {
  missingTextureCountBeforeRelink: number;
  relinkedTextureCount: number;
  missingTextureCountAfterRelink: number;
  /** Basenames the MAXScript successfully relinked. Capped + deduped. */
  relinkedTextureBasenames: string[];
  /** How many directories MAXScript walked. Useful as a sanity hint. */
  assetSearchRootCount: number;
};

export type MaterialNormalization = {
  /** How many materials were replaced with a Standard/Physical proxy. */
  normalizedMaterialCount: number;
  /** Source classes touched, e.g. `['VRayMtl', 'CoronaMtl']`. Capped. */
  normalizedMaterialClasses: string[];
  /** Qualitative risk tag: `low | medium | high | unknown`. */
  fallbackMaterialRisk: string;
};

export type TextureDiagnostics = {
  /** Total bitmap nodes found across `sceneMaterials`. */
  bitmapTextureCount: number;
  /** Bitmap files that resolved on the 3ds Max host's disk. */
  existingBitmapCount: number;
  /** Bitmap files that did NOT resolve — likely missing or unreachable. */
  missingTextureCount: number;
  /** Up to N basenames of missing files, deduped. */
  missingTextureBasenames: string[];
  /** Materials whose class isn't in the supported set (V-Ray, Corona, etc.). */
  unsupportedMaterialClasses: string[];
  /**
   * MAXScript always tries; this flag exists so the dashboard can
   * distinguish "old report from before texture diagnostics shipped"
   * (false / missing) from "we tried".
   */
  textureEmbeddingAttempted: boolean;
  /** Best-effort label: 'attempted-embed' | 'exporter-default' | 'unknown'. */
  textureEmbeddingMode: string;
  /** Per-attempt log of glTF Export option pokes. */
  embeddingAttempts: EmbeddingAttempt[];
  /**
   * Asset-relink results. `null` for legacy reports (pre-relink MAXScript)
   * and for any conversion the worker didn't supply asset roots to.
   */
  relink: TextureRelink | null;
};

export type SanitizedReport = {
  success: boolean;
  outputFileSize: number | null;
  objectCount: number | null;
  materialCount: number | null;
  warnings: string[];
  textureDiagnostics: TextureDiagnostics;
  /** Split strategy the MAXScript ran: 'off' | 'selected' | 'merge'. */
  splitStrategy: string;
  /**
   * Basenames of the .glb parts produced (sanitized to basenames). Empty or a
   * single entry means a non-split export; >1 means the scene was split and the
   * worker uploads each part for the optimizer to merge.
   */
  parts: string[];
  /** Per-part size in bytes, indexed by `parts`. May be empty for legacy reports. */
  partOutputSizes: number[];
  /** Per-part `exportFile` duration in ms, indexed by `parts`. */
  partDurations: number[];
  strategyDiagnostics: {
    requestedStrategy: string;
    effectiveStrategy: string;
    reason: string;
    batchSize: number;
    sourceObjectCount: number;
    failedBatchIndices: number[];
    exporterErrorSignature: string | null;
  };
  /** Material proxy normalization. `null` if MAXScript didn't run the stage. */
  materialNormalization: MaterialNormalization | null;
  /** Original payload, with paths still present. Kept in-memory only —
   * never persisted into a Prisma column nor sent to the API. */
  rawReport: Record<string, unknown>;
};

export const MAX_PARTS = 10_000;
export const MAX_MISSING_BASENAMES = 50;
export const MAX_RELINKED_BASENAMES = 200;
export const MAX_UNSUPPORTED_CLASSES = 20;
export const MAX_NORMALIZED_CLASSES = 20;
export const MAX_WARNINGS = 20;
export const MAX_EMBEDDING_ATTEMPTS = 20;
export const MAX_EMBEDDING_DETAIL = 300;
export const MAX_WARNING_LENGTH = 500;

/**
 * Parse MAXScript JSON reports while accepting its long-integer suffix.
 *
 * MAXScript formats some integer values as `3128L`, which is not valid
 * JSON. Keep strict parsing as the normal path, then strip `L` only from
 * integer tokens immediately followed by JSON punctuation.
 */
export function parseMaxReportJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return JSON.parse(text.replace(/(-?\d+)L(?=\s*[,}\]])/g, '$1')) as unknown;
  }
}

/** Strict-ish: accepts whatever the MAXScript produced, never throws. */
export function sanitizeMaxReport(raw: unknown): SanitizedReport {
  const obj = isPlainObject(raw) ? raw : {};
  const successField = obj.success;
  const success = typeof successField === 'boolean' ? successField : false;

  const outputFileSize = pickFiniteNumber(obj.outputFileSize);
  const objectCount = pickFiniteNumber(obj.objectCount);
  const materialCount = pickFiniteNumber(obj.materialCount);

  const warnings = pickStringArray(obj.warnings, MAX_WARNINGS, MAX_WARNING_LENGTH);

  // Texture diagnostics ----------------------------------------------------
  const bitmapTextureCount = pickFiniteNumber(obj.bitmapTextureCount) ?? 0;
  const existingBitmapCount = pickFiniteNumber(obj.existingBitmapCount) ?? 0;
  const missingTextureCount =
    pickFiniteNumber(obj.missingTextureCount) ??
    (Array.isArray(obj.missingTextures) ? obj.missingTextures.length : 0);

  const missingTextureBasenames = uniqueBasenames(obj.missingTextures, MAX_MISSING_BASENAMES);

  const unsupportedMaterialClasses = pickStringArray(
    obj.unsupportedMaterialClasses,
    MAX_UNSUPPORTED_CLASSES,
    120,
  );

  const textureEmbeddingAttempted =
    typeof obj.textureEmbeddingAttempted === 'boolean' ? obj.textureEmbeddingAttempted : false;

  const textureEmbeddingMode =
    typeof obj.textureEmbeddingMode === 'string' && obj.textureEmbeddingMode.length > 0
      ? obj.textureEmbeddingMode
      : 'unknown';

  const embeddingAttempts = pickEmbeddingAttempts(obj.embeddingAttempts);

  // Relink stage — only present in reports produced by the relink-aware
  // MAXScript. `null` means "stage didn't run" rather than "found nothing".
  const relink = pickRelink(obj);

  // Material proxy normalization — opt-in; absent in default reports.
  const materialNormalization = pickMaterialNormalization(obj);

  const splitStrategy =
    typeof obj.splitStrategy === 'string' && obj.splitStrategy.length > 0
      ? obj.splitStrategy.slice(0, 16)
      : 'off';
  // Parts come from the MAXScript as basenames; re-run through toBasename as a
  // defensive measure so a path can never reach the worker's upload key.
  const parts = uniqueBasenames(obj.parts, MAX_PARTS).filter((p) => /\.glb$/i.test(p));
  const partOutputSizes = pickNumberArrayAligned(obj.partOutputSizes, parts.length);
  const partDurations = pickNumberArrayAligned(obj.partDurations, parts.length);
  const strategyDiagnostics = {
    requestedStrategy: pickBoundedString(obj.requestedSplitStrategy, 'unknown', 16),
    effectiveStrategy: splitStrategy,
    reason: pickBoundedString(obj.strategyReason, 'unspecified', 80),
    batchSize: pickFiniteNumber(obj.splitBatchNodes) ?? 0,
    sourceObjectCount: pickFiniteNumber(obj.sourceObjectCount) ?? objectCount ?? 0,
    failedBatchIndices: pickNonNegativeIntegerArray(obj.failedBatchIndices, 500),
    exporterErrorSignature:
      typeof obj.exporterErrorSignature === 'string' && obj.exporterErrorSignature.length > 0
        ? obj.exporterErrorSignature.slice(0, 80)
        : null,
  };

  return {
    success,
    outputFileSize,
    objectCount,
    materialCount,
    warnings,
    splitStrategy,
    parts,
    partOutputSizes,
    partDurations,
    strategyDiagnostics,
    materialNormalization,
    textureDiagnostics: {
      bitmapTextureCount,
      existingBitmapCount,
      missingTextureCount,
      missingTextureBasenames,
      unsupportedMaterialClasses,
      textureEmbeddingAttempted,
      textureEmbeddingMode,
      embeddingAttempts,
      relink,
    },
    rawReport: obj as Record<string, unknown>,
  };
}

function pickBoundedString(value: unknown, fallback: string, maxLength: number): string {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, maxLength) : fallback;
}

function pickNonNegativeIntegerArray(value: unknown, cap: number): number[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is number => Number.isInteger(item) && (item as number) >= 0)
    .slice(0, cap);
}

/** Pull the texture-relink block out of a raw report, returning null
 *  when the MAXScript predates relink (no `relink` key, no per-field hits). */
export function pickRelink(obj: Record<string, unknown>): TextureRelink | null {
  // Two shapes we'll accept: an explicit `relink` sub-object, or sibling
  // fields at the top level. Either way we re-cap basenames.
  const root = isPlainObject(obj.relink) ? (obj.relink as Record<string, unknown>) : obj;
  const hasAnyField =
    typeof root.relinkedTextureCount === 'number' ||
    typeof root.missingTextureCountBeforeRelink === 'number' ||
    Array.isArray(root.relinkedTextureBasenames) ||
    typeof root.assetSearchRootCount === 'number';
  if (!hasAnyField) return null;

  const before = pickFiniteNumber(root.missingTextureCountBeforeRelink) ?? 0;
  const relinkedCount = pickFiniteNumber(root.relinkedTextureCount) ?? 0;
  const afterRaw = pickFiniteNumber(root.missingTextureCountAfterRelink);
  // Derive `after` defensively if MAXScript didn't write it explicitly.
  const after = afterRaw ?? Math.max(before - relinkedCount, 0);
  const relinkedTextureBasenames = uniqueBasenames(
    root.relinkedTextureBasenames,
    MAX_RELINKED_BASENAMES,
  );
  const assetSearchRootCount = pickFiniteNumber(root.assetSearchRootCount) ?? 0;
  return {
    missingTextureCountBeforeRelink: before,
    relinkedTextureCount: relinkedCount,
    missingTextureCountAfterRelink: after,
    relinkedTextureBasenames,
    assetSearchRootCount,
  };
}

export function pickMaterialNormalization(
  obj: Record<string, unknown>,
): MaterialNormalization | null {
  const root = isPlainObject(obj.materialNormalization)
    ? (obj.materialNormalization as Record<string, unknown>)
    : obj;
  const hasAnyField =
    typeof root.normalizedMaterialCount === 'number' ||
    Array.isArray(root.normalizedMaterialClasses) ||
    typeof root.fallbackMaterialRisk === 'string';
  if (!hasAnyField) return null;
  return {
    normalizedMaterialCount: pickFiniteNumber(root.normalizedMaterialCount) ?? 0,
    normalizedMaterialClasses: pickStringArray(
      root.normalizedMaterialClasses,
      MAX_NORMALIZED_CLASSES,
      120,
    ),
    fallbackMaterialRisk:
      typeof root.fallbackMaterialRisk === 'string' && root.fallbackMaterialRisk.length > 0
        ? root.fallbackMaterialRisk.slice(0, 32)
        : 'unknown',
  };
}

/**
 * For per-part arrays (sizes, durations) align against `expected` length:
 * truncate if too long, zero-pad if too short, drop non-numerics.
 * This keeps the dashboard's columns lined up even if the MAXScript hiccups.
 */
function pickNumberArrayAligned(input: unknown, expected: number): number[] {
  if (!Array.isArray(input) || expected === 0) return [];
  const out: number[] = [];
  for (let i = 0; i < expected; i++) {
    const v = input[i];
    out.push(typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Helpers (exported for tests)
// ---------------------------------------------------------------------------

/**
 * Collapse a path to its basename. Handles Windows and POSIX separators
 * regardless of host platform — `path.basename` on macOS leaves `\` in,
 * so we normalise first. Empty / invalid entries return `null`.
 */
export function toBasename(input: unknown): string | null {
  if (typeof input !== 'string' || input.length === 0) return null;
  const normalized = input.replace(/\\/g, '/');
  const base = basename(normalized);
  if (!base || base === '.' || base === '/' || base === '\\') return null;
  return base;
}

/** Dedupe + cap a list of paths to basenames. Stable order: first-seen. */
export function uniqueBasenames(input: unknown, cap: number): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const b = toBasename(raw);
    if (!b) continue;
    if (seen.has(b)) continue;
    seen.add(b);
    out.push(b);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Pick at most `cap` valid attempt records out of whatever the MAXScript
 * wrote. Tolerates `key` (current MAXScript) and `label` (future-proof).
 * `detail` is truncated and only included when non-empty.
 *
 * The MAXScript writes paths into `label` (e.g.
 * `"ini.copyImageFiles=true (C:\\Program Files\\…\\GLTFExporter.ini)"`).
 * We strip the parenthesised path tail when present so the dashboard
 * surfaces only `"ini.copyImageFiles=true"` — never the exporter's
 * install directory.
 */
export function pickEmbeddingAttempts(input: unknown): EmbeddingAttempt[] {
  if (!Array.isArray(input)) return [];
  const out: EmbeddingAttempt[] = [];
  for (const raw of input) {
    if (!isPlainObject(raw)) continue;
    const labelRaw =
      typeof raw.label === 'string'
        ? raw.label
        : typeof raw.key === 'string'
          ? raw.key
          : null;
    if (!labelRaw) continue;
    const label = stripPathSuffix(labelRaw).slice(0, 120);
    const ok = typeof raw.ok === 'boolean' ? raw.ok : false;
    const detailRaw = typeof raw.detail === 'string' ? raw.detail : '';
    const detail =
      detailRaw.length > 0 ? detailRaw.slice(0, MAX_EMBEDDING_DETAIL) : undefined;
    out.push(detail !== undefined ? { label, ok, detail } : { label, ok });
    if (out.length >= MAX_EMBEDDING_ATTEMPTS) break;
  }
  return out;
}

function stripPathSuffix(label: string): string {
  // Common shape: "ini.copyImageFiles=true (C:\foo\bar\GLTFExporter.ini)".
  // Strip the parenthesised suffix that contains a path separator.
  const open = label.indexOf(' (');
  if (open < 0) return label;
  const tail = label.slice(open + 2);
  if (!/[\\\/:]/.test(tail)) return label; // not a path; keep the parens
  return label.slice(0, open);
}

function pickStringArray(input: unknown, cap: number, maxLen: number): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const v of input) {
    if (typeof v === 'string' && v.length > 0) {
      out.push(v.slice(0, maxLen));
      if (out.length >= cap) break;
    }
  }
  return out;
}

function pickFiniteNumber(input: unknown): number | null {
  return typeof input === 'number' && Number.isFinite(input) ? input : null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
