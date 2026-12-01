import { detectFloor } from './floor';
import { aabbVolume, intersectAabb, nameMatchesAny } from './spatial';
import type { AnalysisContext, RuleIssueCandidate, SceneAnalysisResult } from './types';

/**
 * Tunable thresholds — kept in one place so adjusting performance gates
 * never requires touching the rule bodies.
 *
 * When you change a value here, also update `docs/scene-issue-rules.md`.
 */
export const RULE_THRESHOLDS = {
  triangles: {
    /** Mobile-friendly headroom. */
    mobile: 400_000,
    /** Browser still smooth on desktop dGPU. */
    heavy: 1_500_000,
    /** Spins fans even on a workstation. */
    critical: 3_000_000,
  },
  meshes: {
    /** Above this we start to see draw-call cost on integrated GPUs. */
    mobile: 400,
    heavy: 1200,
  },
  bounds: {
    /** Sanity guards. Below this the model is likely scaled in millimeters. */
    minDiagonalMeters: 0.05,
    /** Above this the model is likely scaled in feet/centimeters. */
    maxDiagonalMeters: 500,
  },
  meshTris: {
    /** Single mesh that's too heavy to render smoothly anywhere. */
    warning: 300_000,
    /** Single mesh that grinds workstations to a halt. */
    critical: 750_000,
  },
  scaleAnomaly: {
    /** Don't trigger on tiny scenes — the median is too noisy. */
    minBoundedMeshes: 5,
    /** Warn at this much above median. */
    ratioWarning: 20,
    /** Critical at this much above median. */
    ratioCritical: 50,
    /** Don't flag huge ratios on tiny meshes (a 1mm mesh next to a 2cm one). */
    minOutlierDiagonalMeters: 10,
  },
  tinyObject: {
    /** Diagonal under this is "tiny". */
    diagonalMeters: 0.05,
    /** Need at least this many tiny meshes to flag. */
    minCount: 20,
    /** Tiny meshes must also be this share of the scene to flag. */
    minShare: 0.25,
  },
  // -----------------------------------------------------------------------
  // Spatial rules (require perMesh bounds).
  // -----------------------------------------------------------------------
  belowFloor: {
    /**
     * The object's **centre** must be below the floor by more than this
     * to fire. Using the centre (not min.y) prevents false positives for
     * objects that sit ON the floor: e.g. a sphere centred at floor-level
     * has min.y = −radius, which is below the floor, but its centre is at
     * or above it — it is not "buried below the floor".
     *
     * Legacy behaviour (min.y-based) was firing ~12 000 times for spheres
     * resting on a flat surface. The new check is intentionally forgiving.
     */
    centreTolerance: 0.05,
  },
  floating: {
    /** Trigger when mesh.min.y - floorY > this. */
    minHeight: 0.5,
    /** Allow for minor contact imprecision when testing support surfaces. */
    supportTolerance: 0.02,
    /** Escalate furniture-named objects to WARNING above this height. */
    warningHeight: 1.0,
    /** Generic non-named objects must be at least this big. */
    diagonalMin: 0.2,
    /** Generic non-named objects must be at most this big. */
    diagonalMax: 5,
    /**
     * Substrings (lower-cased) that mark an object as "should sit on the
     * floor". Used to expand coverage beyond the medium-size heuristic
     * and to escalate INFO → WARNING when the height looks egregious.
     */
    furnitureKeywords: [
      'chair',
      'armchair',
      'table',
      'desk',
      'sofa',
      'couch',
      'bed',
      'cabinet',
      'stool',
      'shelf',
      'wardrobe',
      'dresser',
      'nightstand',
      'bookcase',
      'bench',
    ],
    /**
     * Substrings (lower-cased) that suppress the rule completely — these
     * are *expected* to be above the floor.
     */
    excludeKeywords: [
      'ceiling',
      'light',
      'lamp',
      'pendant',
      'chandelier',
      'curtain',
      'drape',
      'window',
      'wall',
      'door',
      'handle',
      'decor',
      'painting',
      'picture',
      'mirror',
      'plant',
      'vase',
      'shelf-wall',
      'sconce',
      'sky',
    ],
  },
  intersection: {
    /** Skip pairs whose overlap's largest dimension is smaller than this. */
    minOverlapMeters: 0.05,
    /** Hard cap on emitted issues — avoid flooding the dashboard. */
    maxIssues: 50,
    /**
     * If more meshes qualify than this, keep the top-N by volume. Keeps
     * the O(N²) inner loop bounded.
     */
    maxMeshes: 2_000,
    /** Below this diagonal a mesh is considered too small to participate. */
    diagonalMin: 0.1,
    /**
     * Room-envelope names that must never participate — walls, floors,
     * ceilings always "intersect" everything inside the room.
     */
    excludeKeywords: ['wall', 'floor', 'ceiling', 'room', 'baseboard', 'molding', 'envelope'],
  },
} as const;

/**
 * Run all deterministic rules against an analysis result.
 *
 * Pure function — same inputs give the same outputs. Persistence and
 * deduplication live in `persist.ts`.
 *
 * `ctx` carries side-channel data (today: `missingTextures` from the
 * `.max` MAXScript report) so the engine itself stays decoupled from
 * the DB and the worker.
 */
export function runRules(
  analysis: SceneAnalysisResult,
  ctx: AnalysisContext = {},
): RuleIssueCandidate[] {
  const out: RuleIssueCandidate[] = [];

  // 1. No renderable geometry. Highest priority — short-circuit everything else.
  if (analysis.meshCount === 0 || analysis.renderableMeshCount === 0) {
    out.push({
      type: 'scene.geometry.no-renderable-meshes',
      severity: 'CRITICAL',
      title: 'No renderable geometry found',
      description:
        'The processed scene contains no meshes with vertex data. The viewer will appear empty. ' +
        'If this scene was converted from .max, check the MAXScript export logs for missing plugins or unsupported renderer-specific materials.',
      metadata: {
        meshCount: analysis.meshCount,
        renderableMeshCount: analysis.renderableMeshCount,
      },
    });
    return out;
  }

  // 2. Heavy total triangle count.
  if (analysis.triangleCount >= RULE_THRESHOLDS.triangles.critical) {
    out.push({
      type: 'scene.geometry.tri-count-heavy',
      severity: 'CRITICAL',
      title: 'Extreme triangle count',
      description: `The model has ~${formatNumber(analysis.triangleCount)} triangles. Most laptops will lag or crash. Consider decimating high-density meshes before sharing.`,
      metadata: { triangleCount: analysis.triangleCount },
    });
  } else if (analysis.triangleCount >= RULE_THRESHOLDS.triangles.heavy) {
    out.push({
      type: 'scene.geometry.tri-count-heavy',
      severity: 'WARNING',
      title: 'Heavy geometry',
      description: `The model has ~${formatNumber(analysis.triangleCount)} triangles and may be slow on mobile devices.`,
      metadata: { triangleCount: analysis.triangleCount },
    });
  }

  // 3. High mesh count.
  if (analysis.renderableMeshCount >= RULE_THRESHOLDS.meshes.heavy) {
    out.push({
      type: 'scene.geometry.mesh-count-high',
      severity: 'WARNING',
      title: 'Many mesh objects',
      description: `The scene has ${analysis.renderableMeshCount} renderable meshes. The browser issues one draw call per mesh — consider merging the obvious duplicates.`,
      metadata: { renderableMeshCount: analysis.renderableMeshCount },
    });
  }

  // 4. Mobile performance warning, only when no heavier rule already covered it.
  const alreadyHeavy = out.some(
    (i) =>
      i.type === 'scene.geometry.tri-count-heavy' || i.type === 'scene.geometry.mesh-count-high',
  );
  if (
    !alreadyHeavy &&
    (analysis.triangleCount >= RULE_THRESHOLDS.triangles.mobile ||
      analysis.renderableMeshCount >= RULE_THRESHOLDS.meshes.mobile)
  ) {
    out.push({
      type: 'scene.performance.mobile-warning',
      severity: 'INFO',
      title: 'Mobile performance warning',
      description: `~${formatNumber(analysis.triangleCount)} triangles across ${analysis.renderableMeshCount} meshes. May be sluggish on phones and entry-level laptops.`,
      metadata: {
        triangleCount: analysis.triangleCount,
        renderableMeshCount: analysis.renderableMeshCount,
      },
    });
  }

  // 5. No materials.
  if (analysis.materialCount === 0) {
    out.push({
      type: 'scene.materials.none',
      severity: 'INFO',
      title: 'No materials detected',
      description:
        'The scene has no material definitions. Surfaces will appear as a default flat colour in the viewer.',
      metadata: { materialCount: 0 },
    });
  }

  // 6. Bounds sanity.
  if (analysis.bounds) {
    if (analysis.bounds.diagonal < RULE_THRESHOLDS.bounds.minDiagonalMeters) {
      out.push({
        type: 'scene.bounds.too-small',
        severity: 'INFO',
        title: 'Model is unusually small',
        description: `Bounding box diagonal is ${analysis.bounds.diagonal.toFixed(3)} m. The scene may have been exported in millimeters or centimeters — check the unit setup in 3ds Max.`,
        metadata: { diagonal: analysis.bounds.diagonal },
      });
    } else if (analysis.bounds.diagonal > RULE_THRESHOLDS.bounds.maxDiagonalMeters) {
      out.push({
        type: 'scene.bounds.too-large',
        severity: 'INFO',
        title: 'Model is unusually large',
        description: `Bounding box diagonal is ${formatNumber(Math.round(analysis.bounds.diagonal))} m. Likely a unit-scale mismatch (feet/centimeters exported as meters).`,
        metadata: { diagonal: analysis.bounds.diagonal },
      });
    }
  }

  // 7. Per-mesh: heavy single mesh. Dedupe by mesh name so an instanced
  // chair doesn't fire 50× with the same triangleCount.
  const seenHeavyMesh = new Set<string>();
  for (const m of analysis.perMesh) {
    const tris = m.triangleCount ?? 0;
    if (tris < RULE_THRESHOLDS.meshTris.warning) continue;
    if (seenHeavyMesh.has(m.name)) continue;
    seenHeavyMesh.add(m.name);
    const severity = tris >= RULE_THRESHOLDS.meshTris.critical ? 'CRITICAL' : 'WARNING';
    out.push({
      type: 'scene.geometry.mesh-tri-count-heavy',
      severity,
      title:
        severity === 'CRITICAL'
          ? `Single mesh "${m.name}" is extremely heavy`
          : `Single mesh "${m.name}" is heavy`,
      description:
        `"${m.name}" alone has ~${formatNumber(tris)} triangles. ` +
        (severity === 'CRITICAL'
          ? 'Decimate or LOD this object before sharing — most laptops will struggle.'
          : 'Consider decimating or LODing this object for mobile clients.'),
      meshName: m.name,
      position: m.bounds ? { ...m.bounds.center } : null,
      metadata: { triangleCount: tris, materialName: m.materialName },
    });
  }

  // 8. Per-mesh: scale anomaly. One mesh much bigger than its siblings.
  const boundedMeshes = analysis.perMesh.filter((m) => m.bounds);
  if (boundedMeshes.length >= RULE_THRESHOLDS.scaleAnomaly.minBoundedMeshes) {
    const diagonals = boundedMeshes
      .map((m) => m.bounds!.diagonal)
      .slice()
      .sort((a, b) => a - b);
    const median = diagonals[Math.floor(diagonals.length / 2)] ?? 0;
    const seenAnomaly = new Set<string>();
    if (median > 0) {
      for (const m of boundedMeshes) {
        if (seenAnomaly.has(m.name)) continue;
        const d = m.bounds!.diagonal;
        const ratio = d / median;
        const passesSize = d > RULE_THRESHOLDS.scaleAnomaly.minOutlierDiagonalMeters;
        const isCritical = ratio >= RULE_THRESHOLDS.scaleAnomaly.ratioCritical;
        const isWarning =
          !isCritical && ratio >= RULE_THRESHOLDS.scaleAnomaly.ratioWarning && passesSize;
        if (!isCritical && !isWarning) continue;
        seenAnomaly.add(m.name);
        out.push({
          type: 'scene.geometry.scale-anomaly',
          severity: isCritical ? 'CRITICAL' : 'WARNING',
          title: `Mesh "${m.name}" is dramatically larger than the rest`,
          description:
            `"${m.name}" measures ${d.toFixed(2)} m across — ${ratio.toFixed(1)}× the median ` +
            `mesh size in this scene (${median.toFixed(2)} m). Often indicates a unit-scale mistake on a single object.`,
          meshName: m.name,
          position: { ...m.bounds!.center },
          metadata: { meshDiagonal: d, medianDiagonal: median, ratio },
        });
      }
    }
  }

  // 9. Per-mesh: tiny-object anomaly. A scene-level INFO when many meshes
  // share an unusually small footprint — usually a unit-scale slip in 3ds Max.
  const totalBounded = boundedMeshes.length;
  const tinyMeshes = boundedMeshes.filter(
    (m) => m.bounds!.diagonal < RULE_THRESHOLDS.tinyObject.diagonalMeters,
  );
  const tinyShare = totalBounded > 0 ? tinyMeshes.length / totalBounded : 0;
  if (
    tinyMeshes.length >= RULE_THRESHOLDS.tinyObject.minCount &&
    tinyShare >= RULE_THRESHOLDS.tinyObject.minShare
  ) {
    out.push({
      type: 'scene.geometry.tiny-object-anomaly',
      severity: 'INFO',
      title: 'Many very small objects detected',
      description:
        `${tinyMeshes.length} of ${totalBounded} meshes are smaller than ` +
        `${RULE_THRESHOLDS.tinyObject.diagonalMeters} m across. Often points at a unit-scale mismatch (mm/cm exported as meters).`,
      metadata: {
        tinyMeshCount: tinyMeshes.length,
        totalBoundedMeshes: totalBounded,
        share: tinyShare,
      },
    });
  }

  // 10. Missing textures (from the .max conversion report when available).
  const missing = ctx.missingTextures ?? null;
  if (missing && missing.length > 0) {
    // We deliberately keep paths out of `description` — that field flows
    // into the public viewer payload. Paths live in `metadata` and stay
    // dashboard-only.
    out.push({
      type: 'scene.texture.missing',
      severity: 'WARNING',
      title: 'Missing textures detected',
      description: `${missing.length} texture${missing.length === 1 ? '' : 's'} referenced by the scene could not be located during conversion. Surfaces relying on them will appear untextured.`,
      metadata: { count: missing.length, paths: missing },
    });
  }

  // 11-13. Spatial rules. All three share a single floor-detection pass.
  out.push(...runSpatialRules(analysis));

  return out;
}

/**
 * Spatial-relation rules driven by `perMesh.bounds`.
 *
 *  - `scene.geometry.below-floor` — mesh extends below the detected floor.
 *  - `scene.geometry.floating-object` — mesh sits well above the floor
 *    when it probably should not.
 *  - `scene.geometry.intersections` — two bounding boxes overlap by more
 *    than the threshold (coarse — full BVH later).
 *
 * Floor detection runs once and is shared across all three rules.
 */
function runSpatialRules(analysis: SceneAnalysisResult): RuleIssueCandidate[] {
  const out: RuleIssueCandidate[] = [];
  const bounded = analysis.perMesh.filter(
    (m): m is typeof m & { bounds: NonNullable<typeof m.bounds> } => Boolean(m.bounds),
  );
  if (bounded.length === 0) return out;

  const floor = detectFloor(analysis);
  out.push(...runBelowFloorRule(bounded, floor));
  out.push(...runFloatingObjectRule(bounded, floor));
  out.push(...runIntersectionsRule(bounded, floor));
  return out;
}

type BoundedEntry = {
  name: string;
  vertexCount?: number;
  triangleCount?: number;
  materialName?: string;
  bounds: NonNullable<SceneAnalysisResult['perMesh'][number]['bounds']>;
};

function runBelowFloorRule(
  bounded: BoundedEntry[],
  floor: ReturnType<typeof detectFloor>,
): RuleIssueCandidate[] {
  const out: RuleIssueCandidate[] = [];
  const cfg = RULE_THRESHOLDS.belowFloor;
  const seen = new Set<string>();

  for (const m of bounded) {
    if (m.name === floor.floorMeshName) continue;
    if (seen.has(m.name)) continue;

    // Use the object's CENTRE to decide "below floor". An object resting on
    // the floor has min.y < floorY but centre.y ≥ floorY — that's expected
    // and must not fire. Only flag objects whose centre is genuinely sunk
    // below the floor surface (buried geometry / import error).
    const centreDelta = floor.floorY - m.bounds.center.y;
    if (centreDelta <= cfg.centreTolerance) continue;

    seen.add(m.name);
    out.push({
      type: 'scene.geometry.below-floor',
      severity: 'WARNING',
      title: 'Object below floor',
      description: `"${m.name}" is centred ${centreDelta.toFixed(3)} m below the detected floor level (y = ${floor.floorY.toFixed(3)}). Likely a unit-scale error or a stray import.`,
      meshName: m.name,
      position: { ...m.bounds.center },
      metadata: {
        floorY: floor.floorY,
        centreY: m.bounds.center.y,
        minY: m.bounds.min.y,
        centreDelta,
        floorDetectionConfidence: floor.confidence,
        floorMeshName: floor.floorMeshName ?? null,
      },
    });
  }
  return out;
}

function runFloatingObjectRule(
  bounded: BoundedEntry[],
  floor: ReturnType<typeof detectFloor>,
): RuleIssueCandidate[] {
  const out: RuleIssueCandidate[] = [];
  const cfg = RULE_THRESHOLDS.floating;
  const seen = new Set<string>();
  const floorSurface =
    bounded.find((mesh) => mesh.name === floor.floorMeshName)?.bounds.max.y ?? floor.floorY;
  const groundedSupports = bounded.filter(
    ({ name, bounds }) =>
      name !== floor.floorMeshName &&
      !nameMatchesAny(name, RULE_THRESHOLDS.intersection.excludeKeywords) &&
      bounds.min.y <= floorSurface + cfg.supportTolerance &&
      bounds.max.y >= floor.floorY + cfg.minHeight - cfg.supportTolerance,
  );

  for (const m of bounded) {
    if (m.name === floor.floorMeshName) continue;
    if (seen.has(m.name)) continue;
    if (nameMatchesAny(m.name, cfg.excludeKeywords)) continue;

    const heightAboveFloor = m.bounds.min.y - floor.floorY;
    if (heightAboveFloor < cfg.minHeight) continue;

    const isFurniture = nameMatchesAny(m.name, cfg.furnitureKeywords);
    const isMediumSize =
      m.bounds.diagonal >= cfg.diagonalMin && m.bounds.diagonal <= cfg.diagonalMax;
    // Furniture-named objects always trigger (overrides size). Generic
    // objects must be medium-sized to avoid flagging tiny dust or huge
    // wall envelopes that slipped past the name filter.
    if (!isFurniture && !isMediumSize) continue;
    // A leg can support a slab even when their boxes partially intersect.
    // The independent intersection rule still reports that overlap.
    const hasSupport = groundedSupports.some(
      ({ bounds }) =>
        bounds.center.y < m.bounds.min.y &&
        bounds.max.y >= m.bounds.min.y - cfg.supportTolerance &&
        bounds.max.y <= m.bounds.center.y + cfg.supportTolerance &&
        Math.min(bounds.max.x, m.bounds.max.x) > Math.max(bounds.min.x, m.bounds.min.x) &&
        Math.min(bounds.max.z, m.bounds.max.z) > Math.max(bounds.min.z, m.bounds.min.z),
    );
    if (hasSupport) continue;

    const severity = isFurniture && heightAboveFloor > cfg.warningHeight ? 'WARNING' : 'INFO';
    out.push({
      type: 'scene.geometry.floating-object',
      severity,
      title: 'Object may be floating',
      description: `"${m.name}" sits ${heightAboveFloor.toFixed(2)} m above the detected floor — verify whether it should be anchored to the ground.`,
      meshName: m.name,
      position: { ...m.bounds.center },
      metadata: {
        floorY: floor.floorY,
        minY: m.bounds.min.y,
        heightAboveFloor,
        floorDetectionConfidence: floor.confidence,
      },
    });
    seen.add(m.name);
  }
  return out;
}

function runIntersectionsRule(
  bounded: BoundedEntry[],
  floor: ReturnType<typeof detectFloor>,
): RuleIssueCandidate[] {
  const out: RuleIssueCandidate[] = [];
  const cfg = RULE_THRESHOLDS.intersection;

  let candidates = bounded.filter((m) => {
    if (m.name === floor.floorMeshName) return false;
    if (m.bounds.diagonal < cfg.diagonalMin) return false;
    if (nameMatchesAny(m.name, cfg.excludeKeywords)) return false;
    return true;
  });

  if (candidates.length > cfg.maxMeshes) {
    // Keep the largest meshes — they're the ones designers most often
    // mis-place, and they're also the ones whose overlaps matter visually.
    candidates = candidates
      .slice()
      .sort((a, b) => aabbVolume(b.bounds) - aabbVolume(a.bounds))
      .slice(0, cfg.maxMeshes);
  }

  // Dedupe by name pair (handles instanced meshes with the same name).
  const seenPair = new Set<string>();
  outer: for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      if (out.length >= cfg.maxIssues) break outer;
      const a = candidates[i]!;
      const b = candidates[j]!;
      if (a.name === b.name) continue;

      const overlap = intersectAabb(a.bounds, b.bounds);
      if (!overlap) continue;
      const maxDim = Math.max(overlap.size.x, overlap.size.y, overlap.size.z);
      if (maxDim < cfg.minOverlapMeters) continue;

      // Stable order by name so "A-B" and "B-A" never produce two issues.
      const [first, second] = a.name <= b.name ? [a, b] : [b, a];
      const key = `${first.name}|${second.name}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);

      out.push({
        type: 'scene.geometry.intersections',
        severity: 'WARNING',
        title: 'Possible object intersection',
        description: `"${first.name}" and "${second.name}" share an overlapping bounding box (${overlap.size.x.toFixed(2)} × ${overlap.size.y.toFixed(2)} × ${overlap.size.z.toFixed(2)} m). Often a placement mistake.`,
        meshName: first.name,
        position: { ...overlap.center },
        metadata: {
          meshA: first.name,
          meshB: second.name,
          overlapSize: overlap.size,
          overlapVolume: overlap.volume,
          threshold: cfg.minOverlapMeters,
        },
      });
    }
  }
  return out;
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}
