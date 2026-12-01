import type { PerMeshEntry, SceneAnalysisResult } from './types';

export type FloorDetection = {
  floorY: number;
  confidence: 'high' | 'medium' | 'low';
  source: 'flat-mesh' | 'scene-min-y';
  floorMeshName?: string;
};

export type FloorDetectionThresholds = {
  /** Max mesh Y extent that still counts as "flat". */
  flatHeightMax: number;
  /** Min mesh XZ area to qualify as a floor candidate. */
  flatAreaMin: number;
  /** Candidate must sit within this many meters of the lowest scene point. */
  nearSceneMinYWithin: number;
  /** Substrings (lower-cased) in mesh names that raise confidence to "high". */
  nameMatch: readonly string[];
};

export const DEFAULT_FLOOR_THRESHOLDS: FloorDetectionThresholds = {
  flatHeightMax: 0.2,
  flatAreaMin: 4,
  nearSceneMinYWithin: 0.5,
  nameMatch: ['floor', 'ground', 'base'],
} as const;

/**
 * Heuristic floor detector for spatial rules.
 *
 * Strategy:
 *   1. Pick `perMesh` entries with a small Y extent and a sizable XZ
 *      footprint — these are "flat" candidates.
 *   2. Among them, prefer the one whose `min.y` sits closest to the
 *      scene's global `min.y` (most floors are at the bottom of the scene).
 *   3. Name match: if the chosen candidate's name contains "floor",
 *      "ground", or "base", confidence is `high`; otherwise `medium`.
 *   4. No flat candidate → fall back to scene `min.y` with `low` confidence.
 *
 * This is intentionally simple. False positives are preferred over false
 * negatives for the floor *position* — the spatial rules apply their own
 * tolerance on top.
 */
export function detectFloor(
  analysis: SceneAnalysisResult,
  thresholds: FloorDetectionThresholds = DEFAULT_FLOOR_THRESHOLDS,
): FloorDetection {
  const sceneMinY = analysis.bounds?.min.y ?? 0;

  const bounded = analysis.perMesh.filter(
    (m): m is PerMeshEntry & { bounds: NonNullable<PerMeshEntry['bounds']> } => Boolean(m.bounds),
  );

  const candidates = bounded.filter((m) => {
    // Converted vertex positions can drift by a few micrometers at the cutoff.
    const heightOK = m.bounds.size.y <= thresholds.flatHeightMax + 1e-5;
    const areaOK = m.bounds.size.x * m.bounds.size.z >= thresholds.flatAreaMin;
    const lowEnough = m.bounds.min.y - sceneMinY <= thresholds.nearSceneMinYWithin;
    return heightOK && areaOK && lowEnough;
  });

  if (candidates.length === 0) {
    return {
      floorY: sceneMinY,
      confidence: 'low',
      source: 'scene-min-y',
    };
  }

  // Prefer the largest of the lowest candidates: sort by min.y ascending,
  // then by XZ area descending. This avoids picking a small low ledge over
  // an actual large floor plane that's at the same height.
  const sorted = candidates.slice().sort((a, b) => {
    if (a.bounds.min.y !== b.bounds.min.y) return a.bounds.min.y - b.bounds.min.y;
    const areaA = a.bounds.size.x * a.bounds.size.z;
    const areaB = b.bounds.size.x * b.bounds.size.z;
    return areaB - areaA;
  });
  const best = sorted[0]!;

  const nameLower = best.name.toLowerCase();
  const nameMatched = thresholds.nameMatch.some((k) => nameLower.includes(k));

  return {
    floorY: best.bounds.min.y,
    confidence: nameMatched ? 'high' : 'medium',
    source: 'flat-mesh',
    floorMeshName: best.name,
  };
}
