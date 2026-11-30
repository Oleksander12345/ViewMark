import { describe, expect, it } from 'vitest';

import { RULE_THRESHOLDS, runRules } from '../src/rules';
import type { PerMeshEntry, SceneAnalysisResult } from '../src/types';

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
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 2, y: 2, z: 2 },
      size: { x: 2, y: 2, z: 2 },
      diagonal: Math.sqrt(12),
    },
    perMesh: [],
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
    expect(warn.find((i) => i.type === 'scene.geometry.tri-count-heavy')?.severity).toBe('WARNING');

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
        bounds: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 0.01, y: 0.01, z: 0.01 },
          size: { x: 0.01, y: 0.01, z: 0.01 },
          diagonal: 0.02,
        },
      }),
    );
    expect(small.some((i) => i.type === 'scene.bounds.too-small')).toBe(true);

    const big = runRules(
      baseline({
        bounds: {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 1000, y: 1000, z: 1000 },
          size: { x: 1000, y: 1000, z: 1000 },
          diagonal: 1732,
        },
      }),
    );
    expect(big.some((i) => i.type === 'scene.bounds.too-large')).toBe(true);

    const nobounds = runRules(baseline({ bounds: null }));
    expect(nobounds.some((i) => i.type.startsWith('scene.bounds.'))).toBe(false);
  });
});

function meshOfDiagonal(name: string, diagonal: number, triangleCount = 100): PerMeshEntry {
  // Cube whose space-diagonal == `diagonal`. The center is at (0,0,0); the
  // size is along all three axes (diagonal / √3).
  const side = diagonal / Math.sqrt(3);
  const half = side / 2;
  return {
    name,
    triangleCount,
    bounds: {
      min: { x: -half, y: -half, z: -half },
      max: { x: half, y: half, z: half },
      center: { x: 0, y: 0, z: 0 },
      size: { x: side, y: side, z: side },
      diagonal,
    },
  };
}

describe('runRules — object-level rules', () => {
  it('flags a single heavy mesh as WARNING then CRITICAL', () => {
    const warn = runRules(
      baseline({
        perMesh: [
          {
            name: 'Heavy',
            triangleCount: RULE_THRESHOLDS.meshTris.warning + 1,
            bounds: meshOfDiagonal('Heavy', 1).bounds,
          },
        ],
      }),
    );
    const wIssue = warn.find((i) => i.type === 'scene.geometry.mesh-tri-count-heavy');
    expect(wIssue?.severity).toBe('WARNING');
    expect(wIssue?.meshName).toBe('Heavy');
    expect(wIssue?.position).not.toBeNull();

    const crit = runRules(
      baseline({
        perMesh: [{ name: 'Extreme', triangleCount: RULE_THRESHOLDS.meshTris.critical + 1 }],
      }),
    );
    expect(crit.find((i) => i.type === 'scene.geometry.mesh-tri-count-heavy')?.severity).toBe(
      'CRITICAL',
    );
  });

  it('dedupes mesh-tri-count-heavy by mesh name across instances', () => {
    const issues = runRules(
      baseline({
        perMesh: [
          { name: 'Chair', triangleCount: RULE_THRESHOLDS.meshTris.warning + 1 },
          { name: 'Chair', triangleCount: RULE_THRESHOLDS.meshTris.warning + 1 },
          { name: 'Chair', triangleCount: RULE_THRESHOLDS.meshTris.warning + 1 },
        ],
      }),
    );
    expect(issues.filter((i) => i.type === 'scene.geometry.mesh-tri-count-heavy')).toHaveLength(1);
  });

  it('flags scale anomaly when one mesh is 20× the median', () => {
    const peers = Array.from({ length: 6 }, (_, i) => meshOfDiagonal(`peer-${i}`, 1));
    const giant = meshOfDiagonal('Giant', 30); // > 20× the median (1), > 10 m
    const issues = runRules(baseline({ perMesh: [...peers, giant] }));
    const anomaly = issues.find((i) => i.type === 'scene.geometry.scale-anomaly');
    expect(anomaly?.severity).toBe('WARNING');
    expect(anomaly?.meshName).toBe('Giant');
    expect(anomaly?.metadata?.ratio).toBeGreaterThanOrEqual(
      RULE_THRESHOLDS.scaleAnomaly.ratioWarning,
    );
  });

  it('escalates scale anomaly to CRITICAL beyond ratioCritical', () => {
    const peers = Array.from({ length: 6 }, (_, i) => meshOfDiagonal(`peer-${i}`, 1));
    const giant = meshOfDiagonal('Mega', 80); // > 50× median
    const issues = runRules(baseline({ perMesh: [...peers, giant] }));
    expect(issues.find((i) => i.type === 'scene.geometry.scale-anomaly')?.severity).toBe(
      'CRITICAL',
    );
  });

  it('does NOT flag scale anomaly on small scenes (< 5 bounded meshes)', () => {
    const issues = runRules(
      baseline({
        perMesh: [meshOfDiagonal('A', 1), meshOfDiagonal('B', 50)],
      }),
    );
    expect(issues.some((i) => i.type === 'scene.geometry.scale-anomaly')).toBe(false);
  });

  it('flags tiny-object-anomaly when many small meshes dominate', () => {
    const tiny = Array.from({ length: 25 }, (_, i) => meshOfDiagonal(`tiny-${i}`, 0.01));
    const normal = Array.from({ length: 5 }, (_, i) => meshOfDiagonal(`normal-${i}`, 1));
    const issues = runRules(baseline({ perMesh: [...tiny, ...normal] }));
    expect(issues.some((i) => i.type === 'scene.geometry.tiny-object-anomaly')).toBe(true);
  });
});

describe('runRules — missing textures', () => {
  it('emits scene.texture.missing WARNING when the side-channel reports paths', () => {
    const issues = runRules(baseline(), {
      missingTextures: ['C:/textures/foo.png', 'C:/textures/bar.png'],
    });
    const t = issues.find((i) => i.type === 'scene.texture.missing');
    expect(t?.severity).toBe('WARNING');
    expect(t?.metadata?.count).toBe(2);
    expect(t?.metadata?.paths).toEqual(['C:/textures/foo.png', 'C:/textures/bar.png']);
    // Paths must NOT leak into the public-facing description.
    expect(t?.description).not.toContain('C:/textures/foo.png');
  });

  it('does NOT emit when no textures are missing', () => {
    expect(
      runRules(baseline(), { missingTextures: [] }).some((i) => i.type === 'scene.texture.missing'),
    ).toBe(false);
    expect(
      runRules(baseline(), { missingTextures: null }).some(
        (i) => i.type === 'scene.texture.missing',
      ),
    ).toBe(false);
    expect(runRules(baseline()).some((i) => i.type === 'scene.texture.missing')).toBe(false);
  });
});
