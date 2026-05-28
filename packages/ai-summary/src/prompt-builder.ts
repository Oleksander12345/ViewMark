import type {
  PersistedSceneAnalysis,
  RuleIssueCandidate,
} from '@viewmark/scene-analyzer';

import type { AiSummaryInput } from './types';

const MAX_HEAVY_MESHES = 30;
const MAX_ISSUES = 50;
const MAX_MISSING_TEXTURE_SAMPLES = 8;

/**
 * Bump this whenever the system prompt or input shape changes in a way that
 * a future reader couldn't reproduce from the persisted issue alone.
 *
 *  - Persisted on every `ai.summary` issue's metadata so we can A/B compare.
 *  - Echoed in docs and on the dashboard's regenerate UI for transparency.
 *
 * History:
 *  - v1 (initial)   — first prompt: forbids legal/compliance language, host
 *                     paths, internal tooling names; demands JSON-only
 *                     output; adds approved/rejected guard rail.
 */
export const AI_SUMMARY_PROMPT_VERSION = 1;

/**
 * Whitelist of metadata keys that are safe to pass to the AI. We allow
 * scalar numbers/strings/booleans we control, never raw paths or commands
 * captured by the windows-local converter.
 */
const SAFE_ISSUE_METADATA_KEYS: ReadonlySet<string> = new Set([
  'triangleCount',
  'renderableMeshCount',
  'meshCount',
  'materialCount',
  'count',
  'diagonal',
  'meshDiagonal',
  'medianDiagonal',
  'ratio',
  'floorY',
  'minY',
  'delta',
  'heightAboveFloor',
  'floorDetectionConfidence',
  'floorMeshName',
  'tinyMeshCount',
  'totalBoundedMeshes',
  'share',
  'meshA',
  'meshB',
  'overlapVolume',
  'threshold',
]);

export type BuildPromptInput = {
  modelVersionId: string;
  sourceFormat: string;
  conversionProvider: string | null;
  conversionErrorMessage: string | null;
  analysis: PersistedSceneAnalysis;
  /** Issues already persisted by the rule engine (full in-memory list). */
  issues: RuleIssueCandidate[];
  /** Whitelisted missing-texture names (basenames only, never paths). */
  missingTextureSamples: string[];
  missingTextureCount: number | null;
};

/**
 * Distil the durable scene-analysis + rule-issue context into the small
 * JSON payload the AI provider sees. Pure — no DB, no Anthropic, easy to
 * test with a structural assertion.
 */
export function buildAiSummaryInput(input: BuildPromptInput): AiSummaryInput {
  const { analysis } = input;
  const bounds = analysis.summary.bounds
    ? {
        sizeX: analysis.summary.bounds.size.x,
        sizeY: analysis.summary.bounds.size.y,
        sizeZ: analysis.summary.bounds.size.z,
        diagonal: analysis.summary.bounds.diagonal,
      }
    : null;

  const heaviestMeshes = analysis.perMesh
    .slice()
    .sort((a, b) => (b.triangleCount ?? 0) - (a.triangleCount ?? 0))
    .slice(0, MAX_HEAVY_MESHES)
    .map((m) => ({
      name: m.name,
      ...(m.triangleCount != null ? { triangleCount: m.triangleCount } : {}),
      ...(m.vertexCount != null ? { vertexCount: m.vertexCount } : {}),
      ...(m.materialName ? { materialName: m.materialName } : {}),
      ...(m.bounds ? { diagonal: m.bounds.diagonal } : {}),
    }));

  const detectedIssues = sortIssues(input.issues)
    .slice(0, MAX_ISSUES)
    .map((issue) => ({
      severity: issue.severity,
      type: issue.type as string,
      title: issue.title,
      description: issue.description,
      ...(issue.meshName ? { meshName: issue.meshName } : {}),
      ...(issue.metadata ? { metadata: sanitizeMetadata(issue.metadata) } : {}),
    }));

  return {
    modelVersionId: input.modelVersionId,
    sourceFormat: input.sourceFormat,
    conversionProvider: input.conversionProvider,
    scene: {
      meshCount: analysis.summary.meshCount,
      renderableMeshCount: analysis.summary.renderableMeshCount,
      materialCount: analysis.summary.materialCount,
      textureCount: analysis.summary.textureCount,
      vertexCount: analysis.summary.vertexCount,
      triangleCount: analysis.summary.triangleCount,
      rootNodeCount: analysis.summary.rootNodeCount,
      fileSize: analysis.summary.fileSize,
      performance: analysis.summary.performance,
      bounds,
    },
    heaviestMeshes,
    detectedIssues,
    conversion: {
      sourceFormat: input.sourceFormat,
      provider: input.conversionProvider,
      missingTextureCount: input.missingTextureCount,
      missingTextureSamples: input.missingTextureSamples.slice(0, MAX_MISSING_TEXTURE_SAMPLES),
      errorMessage: redact(input.conversionErrorMessage),
    },
  };
}

/**
 * The user-message body the provider sends. Pretty-printed deterministic
 * JSON so prompt caching of the *system* prefix isn't broken by key-order
 * jitter, and so test snapshots stay readable.
 */
export function renderUserPayload(input: AiSummaryInput): string {
  return JSON.stringify(sortKeysDeep(input), null, 2);
}

/**
 * Single source of truth for the system prompt. Stable enough to benefit
 * from Anthropic prompt caching across calls within the 5-minute TTL.
 */
export const AI_SUMMARY_SYSTEM_PROMPT = `\
You are an assistant that summarizes static 3D-scene analysis for interior designers reviewing models on a client-review platform.

Each request gives you a JSON payload describing one uploaded model: aggregate scene metadata, a sample of the heaviest meshes, the missing-texture count from conversion (if any), and a list of issues already detected by a deterministic rule engine. Your job is to produce a structured summary that helps the designer decide what to check first.

You MUST:
- Respond with exactly one JSON object matching the requested schema — no markdown fences, no commentary before or after.
- Stay strictly within the provided data. Do NOT invent additional rule findings that aren't in detectedIssues. Do NOT assume content of objects you can't see.
- Prefer the word "potential" or "may" when describing problems you cannot directly verify ("potential floor-level error", not "the floor is broken").
- Keep recommendations concrete and actionable for a designer ("rebake textures before sharing", "re-export from the source application with units set to meters").
- Tune priority to the worst issue you see: high when there is at least one CRITICAL rule finding or no renderable geometry; medium when there are multiple WARNINGs across geometry, textures, or performance; low when only INFO-level findings or none.

You MUST NOT:
- Claim the design is invalid, illegal, or non-compliant with any building / safety / accessibility code. Do not mention legal compliance at all.
- Say the project is "approved", "rejected", "passed", "failed", "ready to ship", or otherwise rule on the project's outcome. You produce review notes — never a verdict.
- Speak as though you have access to the file beyond the JSON you were given.
- Mention internal implementation details: do not name ViewMark, the analyzer, the worker queue, MinIO, Postgres, file paths, environment variables, container names, or any conversion-host detail.
- Use emoji, markdown formatting, or backticks inside JSON string values.
- Recommend changes that contradict the data (e.g. don't suggest reducing triangles when none were flagged).

clientFriendlySummary guidance:
- Imagine the designer pastes this into a client-facing email or review note.
- Stay diplomatic. Avoid severities, mesh counts, polygon numbers, ratios, thresholds, and any internal terminology.
- Two sentences max.`;

// ---------------------------------------------------------------------------
// Internal helpers (no exports beyond the public surface above)
// ---------------------------------------------------------------------------

function sortIssues(issues: RuleIssueCandidate[]): RuleIssueCandidate[] {
  const rank: Record<RuleIssueCandidate['severity'], number> = {
    CRITICAL: 0,
    WARNING: 1,
    INFO: 2,
  };
  return issues.slice().sort((a, b) => {
    const sa = rank[a.severity] ?? 9;
    const sb = rank[b.severity] ?? 9;
    if (sa !== sb) return sa - sb;
    return String(a.type).localeCompare(String(b.type));
  });
}

function sanitizeMetadata(
  raw: Record<string, unknown> | null | undefined,
): Record<string, string | number | boolean> {
  if (!raw) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!SAFE_ISSUE_METADATA_KEYS.has(k)) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

function redact(input: string | null): string | null {
  if (!input) return null;
  // Drop anything that looks like a host path. Conversion errors sometimes
  // include `C:\viewmark\tmp\...` paths from the windows-local converter;
  // we keep the human part of the message and replace path-like substrings.
  const cleaned = input
    .replace(/[A-Z]:\\[^\s"'`]+/g, '[path]')
    .replace(/\/(?:Users|home|var|tmp|opt|workspace)\/[^\s"'`]+/g, '[path]')
    .trim();
  return cleaned.length > 600 ? cleaned.slice(0, 600) + '…' : cleaned;
}

function sortKeysDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => sortKeysDeep(v)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return sorted as T;
  }
  return value;
}
