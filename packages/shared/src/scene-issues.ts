/**
 * SceneIssue — the unified shape rule-based checks, AI explanations, and
 * manual flags will all surface through. **Not** yet persisted: there is no
 * `SceneIssue` Prisma model. When we add one, the schema should mirror this
 * type 1:1 plus the standard `createdAt`/`updatedAt` columns; see
 * `docs/viewmark-intelligence-roadmap.md` for the migration plan.
 *
 * Producers (planned, in order of arrival):
 *   - source='rule'   — `apps/worker` runs deterministic checks after import
 *                       (high triangle counts, missing textures, etc.).
 *   - source='ai'     — a separate analysis step calls an LLM with the
 *                       scene metadata and converts the response into
 *                       SceneIssue rows.
 *   - source='manual' — designers flag things directly from the dashboard.
 */

export const SCENE_ISSUE_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type SceneIssueSeverity = (typeof SCENE_ISSUE_SEVERITIES)[number];

export const SCENE_ISSUE_SOURCES = ['rule', 'ai', 'manual'] as const;
export type SceneIssueSource = (typeof SCENE_ISSUE_SOURCES)[number];

export const SCENE_ISSUE_STATUSES = ['open', 'ignored', 'resolved'] as const;
export type SceneIssueStatus = (typeof SCENE_ISSUE_STATUSES)[number];

/**
 * Stable, machine-readable identifiers for known checks. We hand these out
 * carefully because a new code is essentially a public API: dashboards may
 * filter by it, designers may build muscle memory around it. Add new codes;
 * never repurpose existing ones.
 */
export const SCENE_ISSUE_TYPES = [
  'rule.geometry.tri-count-heavy',
  'rule.geometry.mesh-count-high',
  'rule.geometry.bounds-empty',
  'rule.texture.missing',
  'rule.materials.renderer-specific',
  'ai.summary',
  'manual.comment',
] as const;
export type SceneIssueType = (typeof SCENE_ISSUE_TYPES)[number];

export type SceneIssue = {
  id: string;
  modelVersionId: string;
  type: SceneIssueType | (string & {});
  severity: SceneIssueSeverity;
  title: string;
  description: string;
  /** Optional 3D anchor so the dashboard can deep-link to the offending mesh. */
  position?: { x: number; y: number; z: number } | null;
  meshName?: string | null;
  source: SceneIssueSource;
  status: SceneIssueStatus;
};
