import type { RuleIssueCandidate, SceneAnalysisResult } from './types';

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
} as const;

/**
 * Run all deterministic rules against an analysis result.
 *
 * Each rule decides its own severity given the inputs; the result is a
 * flat list of issue candidates. Persistence and deduplication live in
 * `persist.ts` so the rule engine itself stays a pure function (great for
 * tests).
 */
export function runRules(analysis: SceneAnalysisResult): RuleIssueCandidate[] {
  const out: RuleIssueCandidate[] = [];

  // 1. No renderable geometry. Highest priority — shortcut everything else.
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

  // 2. Heavy triangle count.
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

  // 3. High mesh count (independent of triangle count — many small meshes
  // cost just as much in draw calls).
  if (analysis.renderableMeshCount >= RULE_THRESHOLDS.meshes.heavy) {
    out.push({
      type: 'scene.geometry.mesh-count-high',
      severity: 'WARNING',
      title: 'Many mesh objects',
      description: `The scene has ${analysis.renderableMeshCount} renderable meshes. The browser issues one draw call per mesh — consider merging the obvious duplicates.`,
      metadata: { renderableMeshCount: analysis.renderableMeshCount },
    });
  }

  // 4. Mobile performance warning. Emitted only when no heavier rule
  // already covers the same ground.
  const alreadyHeavy = out.some(
    (i) =>
      i.type === 'scene.geometry.tri-count-heavy' ||
      i.type === 'scene.geometry.mesh-count-high',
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

  // 5. No materials at all — the scene will render as a uniform default.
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

  // 6. Bounds sanity checks. Skipped when bounds are missing (e.g. skinned
  // meshes only) — better than guessing.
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

  return out;
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}
