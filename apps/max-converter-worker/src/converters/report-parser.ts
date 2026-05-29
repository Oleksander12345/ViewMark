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
};

export type SanitizedReport = {
  success: boolean;
  outputFileSize: number | null;
  objectCount: number | null;
  materialCount: number | null;
  warnings: string[];
  textureDiagnostics: TextureDiagnostics;
  /** Original payload, with paths still present. ONLY for `notes.rawReport`
   * which is operator-only — never spliced into the conversion-report DTO
   * by `pickTextureDiagnostics`. */
  rawReport: Record<string, unknown>;
};

const MAX_MISSING_BASENAMES = 50;
const MAX_UNSUPPORTED_CLASSES = 20;
const MAX_WARNINGS = 20;

/** Strict-ish: accepts whatever the MAXScript produced, never throws. */
export function sanitizeMaxReport(raw: unknown): SanitizedReport {
  const obj = isPlainObject(raw) ? raw : {};
  const successField = obj.success;
  const success = typeof successField === 'boolean' ? successField : false;

  const outputFileSize = pickFiniteNumber(obj.outputFileSize);
  const objectCount = pickFiniteNumber(obj.objectCount);
  const materialCount = pickFiniteNumber(obj.materialCount);

  const warnings = pickStringArray(obj.warnings, MAX_WARNINGS);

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
  );

  const textureEmbeddingAttempted =
    typeof obj.textureEmbeddingAttempted === 'boolean' ? obj.textureEmbeddingAttempted : false;

  const textureEmbeddingMode =
    typeof obj.textureEmbeddingMode === 'string' && obj.textureEmbeddingMode.length > 0
      ? obj.textureEmbeddingMode
      : 'unknown';

  return {
    success,
    outputFileSize,
    objectCount,
    materialCount,
    warnings,
    textureDiagnostics: {
      bitmapTextureCount,
      existingBitmapCount,
      missingTextureCount,
      missingTextureBasenames,
      unsupportedMaterialClasses,
      textureEmbeddingAttempted,
      textureEmbeddingMode,
    },
    rawReport: obj as Record<string, unknown>,
  };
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

function pickStringArray(input: unknown, cap: number): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const v of input) {
    if (typeof v === 'string' && v.length > 0) {
      out.push(v.slice(0, 500));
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
