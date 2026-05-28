/**
 * Cross-app types for the scene-issue pipeline.
 *
 * Persistence: mirrored 1:1 by Prisma's `SceneIssue` model and the
 * `SceneIssueSeverity` / `SceneIssueSource` / `SceneIssueStatus` enums.
 * When a new value is added here, add it to the schema + migrate.
 *
 * Producers:
 *   - source='RULE'   — `packages/scene-analyzer` runs deterministic checks
 *                       after each `READY` transition.
 *   - source='AI'     — reserved for the upcoming LLM summarizer (Level 5).
 *   - source='MANUAL' — designers flag things directly from the dashboard.
 */

export const SCENE_ISSUE_SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'] as const;
export type SceneIssueSeverity = (typeof SCENE_ISSUE_SEVERITIES)[number];

export const SCENE_ISSUE_SOURCES = ['RULE', 'AI', 'MANUAL'] as const;
export type SceneIssueSource = (typeof SCENE_ISSUE_SOURCES)[number];

export const SCENE_ISSUE_STATUSES = ['OPEN', 'IGNORED', 'RESOLVED'] as const;
export type SceneIssueStatus = (typeof SCENE_ISSUE_STATUSES)[number];

/**
 * Stable, machine-readable identifiers for known rules. Treat these like a
 * public API: dashboards may filter by them, designers build muscle memory
 * around them. Add new codes freely; never repurpose existing ones.
 */
export const SCENE_ISSUE_TYPES = [
  'scene.geometry.tri-count-heavy',
  'scene.geometry.mesh-count-high',
  'scene.geometry.no-renderable-meshes',
  // Object-level rules — emitted per renderable node-instance.
  'scene.geometry.mesh-tri-count-heavy',
  'scene.geometry.scale-anomaly',
  'scene.geometry.tiny-object-anomaly',
  'scene.bounds.too-large',
  'scene.bounds.too-small',
  'scene.performance.mobile-warning',
  'scene.materials.none',
  'scene.texture.missing',
  'scene.analysis.failed',
  'ai.summary',
  'manual.comment',
] as const;
export type SceneIssueType = (typeof SCENE_ISSUE_TYPES)[number] | (string & {});

export type SceneIssue = {
  id: string;
  modelVersionId: string;
  type: SceneIssueType;
  severity: SceneIssueSeverity;
  title: string;
  description: string;
  meshName?: string | null;
  position?: { x: number; y: number; z: number } | null;
  source: SceneIssueSource;
  status: SceneIssueStatus;
};
