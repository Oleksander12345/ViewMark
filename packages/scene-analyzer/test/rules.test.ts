import { describe, expect, it } from 'vitest';

import { RULE_THRESHOLDS, runRules } from '../src/rules';
import type { SceneAnalysisResult } from '../src/types';

function baseline(overrides: Partial<SceneAnalysisResult> = {}): SceneAnalysisResult {
  return {
    meshCount: 5,
    renderableMeshCount: 5,
    materialCount: 3,
    textureCount: 2,
    vertexCount: 10_000,
    triangleCount: 3_000,
    rootNodeCount: 1,
    sceneCount: 1,
    fileSize: 1_024,
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 2, z: 2 }, size: { x: 2, y: 2, z: 2 }, diagonal: Math.sqrt(12) },
    ...overrides,
  };
}

describe('runRules', () => {
  it('returns nothing for a healthy scene', () => {
    const issues = runRules(baseline());
    expect(issues).toEqual([]);
  });

  it('flags no renderable meshes as a single CRITICAL and bails out', () => {
    const issues = runRules(baseline({ renderableMeshCount: 0 }));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('CRITICAL');
    expect(issues[0]!.type).toBe('scene.geometry.no-renderable-meshes');
  });

  it('emits a WARNING above heavy triangles, CRITICAL above the extreme threshold', () => {
    const warn = runRules(baseline({ triangleCount: RULE_THRESHOLDS.triangles.heavy + 1 }));
    expect(warn.find((i) => i.type === 'scene.geometry.tri-count-heavy')?.severity).toBe(
      'WARNING',
    );

    const crit = runRules(baseline({ triangleCount: RULE_THRESHOLDS.triangles.critical + 1 }));
    expect(crit.find((i) => i.type === 'scene.geometry.tri-count-heavy')?.severity).toBe(
      'CRITICAL',
    );
  });

  it('flags high mesh count even when triangle count is modest', () => {
    const issues = runRules(baseline({ renderableMeshCount: RULE_THRESHOLDS.meshes.heavy + 1 }));
    expect(issues.some((i) => i.type === 'scene.geometry.mesh-count-high')).toBe(true);
  });

  it('does NOT emit the mobile warning when a heavier rule already fired', () => {
    const issues = runRules(baseline({ triangleCount: RULE_THRESHOLDS.triangles.heavy + 1 }));
    expect(issues.some((i) => i.type === 'scene.performance.mobile-warning')).toBe(false);
  });

  it('emits the mobile warning at the mobile threshold without any heavier rule', () => {
    const issues = runRules(baseline({ triangleCount: RULE_THRESHOLDS.triangles.mobile + 1 }));
    expect(issues.some((i) => i.type === 'scene.performance.mobile-warning')).toBe(true);
  });

  it('flags zero materials as INFO', () => {
    const issues = runRules(baseline({ materialCount: 0 }));
    expect(issues.find((i) => i.type === 'scene.materials.none')?.severity).toBe('INFO');
  });

  it('flags bounds-too-small / bounds-too-large only when bounds are present', () => {
    const small = runRules(
      baseline({
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0.01, y: 0.01, z: 0.01 }, size: { x: 0.01, y: 0.01, z: 0.01 }, diagonal: 0.02 },
      }),
    );
    expect(small.some((i) => i.type === 'scene.bounds.too-small')).toBe(true);

    const big = runRules(
      baseline({
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1000, y: 1000, z: 1000 }, size: { x: 1000, y: 1000, z: 1000 }, diagonal: 1732 },
      }),
    );
    expect(big.some((i) => i.type === 'scene.bounds.too-large')).toBe(true);

    const nobounds = runRules(baseline({ bounds: null }));
    expect(nobounds.some((i) => i.type.startsWith('scene.bounds.'))).toBe(false);
  });
});
