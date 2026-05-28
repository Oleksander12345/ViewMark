import type {
  SceneIssueSeverity,
  SceneIssueType,
} from '@viewmark/shared';

export type SceneBoundsApprox = {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
  size: { x: number; y: number; z: number };
  /** Diagonal of the bounding box — cheap proxy for "model scale". */
  diagonal: number;
};

/**
 * Server-side analysis result. Derived statically from the processed GLB
 * via `@gltf-transform/core`; never opens a browser, never spawns a worker.
 *
 * `bounds` is best-effort: we use accessor min/max from POSITION attributes
 * combined with the node graph, which can miss skinned/rigged meshes. When
 * that happens we return `null` and the bounds-based rules are skipped.
 */
export type SceneAnalysisResult = {
  meshCount: number;
  /** Counts only primitives with a non-zero vertex count. */
  renderableMeshCount: number;
  materialCount: number;
  textureCount: number;
  vertexCount: number;
  triangleCount: number;
  rootNodeCount: number;
  sceneCount: number;
  fileSize: number;
  bounds: SceneBoundsApprox | null;
};

export type RuleIssueCandidate = {
  type: SceneIssueType;
  severity: SceneIssueSeverity;
  title: string;
  description: string;
  meshName?: string | null;
  position?: { x: number; y: number; z: number } | null;
  metadata?: Record<string, unknown> | null;
};
