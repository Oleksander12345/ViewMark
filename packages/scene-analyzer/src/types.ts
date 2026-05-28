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

export type PerMeshBounds = {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
  center: { x: number; y: number; z: number };
  size: { x: number; y: number; z: number };
  diagonal: number;
};

/**
 * Per-node-instance entry. A glTF mesh can be referenced by many nodes
 * (instancing), so when a chair is placed 50× the analyzer records 50
 * entries with identical `triangleCount` but different `bounds`. That's
 * what enables `scene.geometry.scale-anomaly` to spot a single instance
 * that ended up the wrong size.
 */
export type PerMeshEntry = {
  name: string;
  vertexCount?: number;
  triangleCount?: number;
  materialName?: string;
  bounds?: PerMeshBounds;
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
  /**
   * One entry per renderable node-instance in the scene. Fields are all
   * optional so partial extraction never blocks analysis — for example
   * skinned meshes can still contribute counts even when bounds are
   * unavailable.
   */
  perMesh: PerMeshEntry[];
};

/**
 * External context fed into the rule engine alongside the analysis.
 * Today this carries missing-texture lists extracted from the MAXScript
 * report; tomorrow it can also carry compliance-pack inputs.
 */
export type AnalysisContext = {
  missingTextures?: string[] | null;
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
