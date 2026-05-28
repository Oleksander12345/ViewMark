import type {
  PerMeshEntry,
  SceneAnalysisResult,
  SceneBoundsApprox,
} from './types';

/**
 * Versioned shape we write into `ModelVersion.metadata.sceneAnalysis`.
 *
 * **Stability:** consumers (dashboard, future reports, future AI) must
 * tolerate older versions. When we change the shape, bump `version` and
 * keep the old reader working for at least one release.
 */
export const SCENE_ANALYSIS_VERSION = 1;

/**
 * Hard cap on the number of `perMesh` entries persisted to DB. The rule
 * engine always sees the *full* analysis; the cap only protects DB row
 * size and dashboard fetch payload. Tune carefully — moving this is a
 * data-shape change for everything reading `metadata.sceneAnalysis`.
 */
export const SCENE_ANALYSIS_PERMESH_LIMIT = 2_000;

export type PersistedPerMeshEntry = {
  name: string;
  vertexCount?: number;
  triangleCount?: number;
  materialName?: string;
  bounds?: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
    center: { x: number; y: number; z: number };
    size: { x: number; y: number; z: number };
    diagonal: number;
  };
};

export type PerformanceTier = 'good' | 'medium' | 'heavy';

export type PersistedSceneAnalysis = {
  version: number;
  /** ISO timestamp set when the analyzer ran. */
  analyzedAt: string;
  /** Always 'scene-analyzer' for now; reserved so future producers can coexist. */
  source: 'scene-analyzer';
  summary: {
    meshCount: number;
    renderableMeshCount: number;
    materialCount: number;
    textureCount: number;
    vertexCount: number;
    triangleCount: number;
    rootNodeCount: number;
    sceneCount: number;
    fileSize: number;
    bounds: SceneBoundsApprox | null;
    /** Server-side mirror of the viewer's Scene Health verdict. */
    performance: PerformanceTier;
  };
  perMesh: PersistedPerMeshEntry[];
  /** True when `perMesh` was capped below `originalPerMeshCount`. */
  perMeshTruncated: boolean;
  originalPerMeshCount: number;
  /** Cap that was applied. Echoed back so consumers don't have to assume the constant. */
  limit: number;
};

/**
 * Build the persistable snapshot from a fresh `SceneAnalysisResult`.
 *
 * Truncation policy: when `perMesh.length > limit` we sort by
 * (triangleCount desc, bounds.diagonal desc) and keep the top `limit`
 * entries. Heavy meshes are the most useful for both debugging and the
 * "top heavy meshes" table in the dashboard, so they always make the cut.
 *
 * **Important:** this function is intentionally pure. The rule engine
 * runs against the original `analysis` object; only the persisted snapshot
 * is capped.
 */
export function buildPersistableAnalysis(
  analysis: SceneAnalysisResult,
  opts: { limit?: number; analyzedAt?: Date } = {},
): PersistedSceneAnalysis {
  const limit = opts.limit ?? SCENE_ANALYSIS_PERMESH_LIMIT;
  const analyzedAt = (opts.analyzedAt ?? new Date()).toISOString();

  const originalPerMeshCount = analysis.perMesh.length;
  const perMeshTruncated = originalPerMeshCount > limit;

  const ranked = perMeshTruncated
    ? rankPerMesh(analysis.perMesh).slice(0, limit)
    : analysis.perMesh;

  return {
    version: SCENE_ANALYSIS_VERSION,
    analyzedAt,
    source: 'scene-analyzer',
    summary: {
      meshCount: analysis.meshCount,
      renderableMeshCount: analysis.renderableMeshCount,
      materialCount: analysis.materialCount,
      textureCount: analysis.textureCount,
      vertexCount: analysis.vertexCount,
      triangleCount: analysis.triangleCount,
      rootNodeCount: analysis.rootNodeCount,
      sceneCount: analysis.sceneCount,
      fileSize: analysis.fileSize,
      bounds: analysis.bounds,
      performance: scorePerformance(analysis),
    },
    perMesh: ranked.map(sanitizeEntry),
    perMeshTruncated,
    originalPerMeshCount,
    limit,
  };
}

/**
 * Same thresholds as `packages/viewer-core/src/metadata.ts` — kept in sync
 * by hand so we don't pull viewer-core (and Babylon) into the worker.
 */
export function scorePerformance(analysis: SceneAnalysisResult): PerformanceTier {
  const HEAVY_TRIS = 1_500_000;
  const HEAVY_MESHES = 1_200;
  const MEDIUM_TRIS = 400_000;
  const MEDIUM_MESHES = 400;
  if (
    analysis.triangleCount >= HEAVY_TRIS ||
    analysis.renderableMeshCount >= HEAVY_MESHES
  ) {
    return 'heavy';
  }
  if (
    analysis.triangleCount >= MEDIUM_TRIS ||
    analysis.renderableMeshCount >= MEDIUM_MESHES
  ) {
    return 'medium';
  }
  return 'good';
}

function rankPerMesh(entries: readonly PerMeshEntry[]): PerMeshEntry[] {
  // Copy before sorting — never mutate the analyzer's output.
  return entries.slice().sort((a, b) => {
    const at = a.triangleCount ?? 0;
    const bt = b.triangleCount ?? 0;
    if (bt !== at) return bt - at;
    const ad = a.bounds?.diagonal ?? 0;
    const bd = b.bounds?.diagonal ?? 0;
    return bd - ad;
  });
}

function sanitizeEntry(e: PerMeshEntry): PersistedPerMeshEntry {
  const out: PersistedPerMeshEntry = { name: e.name };
  if (typeof e.vertexCount === 'number') out.vertexCount = e.vertexCount;
  if (typeof e.triangleCount === 'number') out.triangleCount = e.triangleCount;
  if (e.materialName) out.materialName = e.materialName;
  if (e.bounds) {
    out.bounds = {
      min: { ...e.bounds.min },
      max: { ...e.bounds.max },
      center: { ...e.bounds.center },
      size: { ...e.bounds.size },
      diagonal: e.bounds.diagonal,
    };
  }
  return out;
}
