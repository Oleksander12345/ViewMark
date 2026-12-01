import { describe, expect, it } from 'vitest';

import { runRules } from '../src/rules';
import type { PerMeshEntry, SceneAnalysisResult } from '../src/types';

function box(
  name: string,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): PerMeshEntry {
  const sx = maxX - minX;
  const sy = maxY - minY;
  const sz = maxZ - minZ;
  return {
    name,
    bounds: {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
      center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
      size: { x: sx, y: sy, z: sz },
      diagonal: Math.sqrt(sx * sx + sy * sy + sz * sz),
    },
  };
}

function makeAnalysis(perMesh: PerMeshEntry[]): SceneAnalysisResult {
  // Compute scene bounds from perMesh so the rules don't trip on a tiny
  // overall scene size + scale anomaly etc.
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const m of perMesh) {
    if (!m.bounds) continue;
    if (m.bounds.min.x < minX) minX = m.bounds.min.x;
    if (m.bounds.min.y < minY) minY = m.bounds.min.y;
    if (m.bounds.min.z < minZ) minZ = m.bounds.min.z;
    if (m.bounds.max.x > maxX) maxX = m.bounds.max.x;
    if (m.bounds.max.y > maxY) maxY = m.bounds.max.y;
    if (m.bounds.max.z > maxZ) maxZ = m.bounds.max.z;
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    minZ = 0;
    maxX = 1;
    maxY = 1;
    maxZ = 1;
  }
  const sx = maxX - minX;
  const sy = maxY - minY;
  const sz = maxZ - minZ;
  return {
    meshCount: perMesh.length,
    renderableMeshCount: perMesh.length,
    materialCount: 3,
    textureCount: 1,
    vertexCount: 1000,
    triangleCount: 500,
    rootNodeCount: 1,
    sceneCount: 1,
    fileSize: 1024,
    bounds: {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
      size: { x: sx, y: sy, z: sz },
      diagonal: Math.sqrt(sx * sx + sy * sy + sz * sz),
    },
    perMesh,
  };
}

// Standard "room with floor" prelude — used by most spatial tests.
function floor(name = 'Floor_01'): PerMeshEntry {
  return box(name, -5, 0, -5, 5, 0.05, 5);
}

describe('scene.geometry.below-floor', () => {
  it('flags a mesh whose CENTRE sits below the detected floor', () => {
    // Stray_Cube: entirely below the floor (centre.y = -0.25).
    // min.y = -0.5, max.y = 0.0 → centre.y = -0.25.
    // Floor is at y=0 (detected from Floor_01). sceneMinY = -0.5 and
    // floor(min.y=0) is within nearSceneMinYWithin=0.5 of that → still found.
    const analysis = makeAnalysis([floor(), box('Stray_Cube', 1, -0.5, 1, 2, 0.0, 2)]);
    const issues = runRules(analysis);
    const i = issues.find((x) => x.type === 'scene.geometry.below-floor');
    expect(i).toBeDefined();
    expect(i?.meshName).toBe('Stray_Cube');
    expect(i?.severity).toBe('WARNING');
    expect(i?.position).not.toBeNull();
    expect(i?.metadata?.floorY).toBeCloseTo(0, 5);
    expect(i?.metadata?.centreY).toBeCloseTo(-0.25, 3);
    expect(i?.metadata?.centreDelta).toBeCloseTo(0.25, 3);
    expect(i?.metadata?.floorMeshName).toBe('Floor_01');
  });

  it('does NOT flag an object resting ON the floor (centre ≈ floorY)', () => {
    // Sphere centred at floorY: min.y = −radius, but centre.y = 0 = floor.
    // This was the false-positive that triggered 12 000 issues on the 300 MB
    // stress scene (12 000 spheres centred at Y=0 on a flat floor).
    const analysis = makeAnalysis([
      floor(),
      box('Sphere_01', 1, -0.1, 1, 1.2, 0.1, 1.2), // centre.y = 0
    ]);
    const issues = runRules(analysis);
    expect(issues.some((x) => x.type === 'scene.geometry.below-floor')).toBe(false);
  });

  it('does NOT flag the detected floor mesh itself', () => {
    const analysis = makeAnalysis([floor()]);
    const issues = runRules(analysis);
    expect(issues.some((x) => x.type === 'scene.geometry.below-floor')).toBe(false);
  });

  it('does NOT flag tiny dips within the tolerance', () => {
    const analysis = makeAnalysis([
      floor(),
      // 2 cm below — within the 5 cm tolerance.
      box('Chair', 1, -0.02, 1, 1.5, 0.8, 1.5),
    ]);
    const issues = runRules(analysis);
    expect(issues.some((x) => x.type === 'scene.geometry.below-floor')).toBe(false);
  });
});

describe('scene.geometry.floating-object', () => {
  it('flags a furniture-named object floating above the floor', () => {
    const analysis = makeAnalysis([floor(), box('Chair_03', 1, 1.5, 1, 1.6, 2.4, 1.6)]);
    const issues = runRules(analysis);
    const i = issues.find((x) => x.type === 'scene.geometry.floating-object');
    expect(i?.meshName).toBe('Chair_03');
    expect(i?.severity).toBe('WARNING'); // furniture-named + height > 1m
    expect(i?.metadata?.heightAboveFloor).toBeCloseTo(1.5, 5);
  });

  it('emits INFO when furniture sits only slightly above the floor', () => {
    const analysis = makeAnalysis([
      floor(),
      // 60 cm above — above 50 cm trigger but not over the 1 m WARNING threshold.
      box('Chair_NearGround', 1, 0.6, 1, 1.6, 1.5, 1.6),
    ]);
    const issues = runRules(analysis);
    const i = issues.find((x) => x.type === 'scene.geometry.floating-object');
    expect(i?.severity).toBe('INFO');
  });

  it('ignores ceiling-mounted lights / chandeliers by name', () => {
    const analysis = makeAnalysis([
      floor(),
      box('PendantLight_01', 1, 2.2, 1, 1.5, 2.5, 1.5),
      box('Ceiling_Lamp', 2, 2.2, 2, 2.5, 2.5, 2.5),
      box('Curtain_Tall', 3, 1.0, 3, 3.2, 2.8, 3.2),
      box('Wall_North', -5, 0, 4.9, 5, 2.8, 5),
    ]);
    const issues = runRules(analysis);
    expect(issues.some((x) => x.type === 'scene.geometry.floating-object')).toBe(false);
  });

  it('flags a generic medium-sized object even without a furniture name', () => {
    const analysis = makeAnalysis([
      floor(),
      box('Object_X', 1, 1.5, 1, 2, 2.5, 2), // diagonal ≈ 1.73 m
    ]);
    const issues = runRules(analysis);
    expect(issues.find((x) => x.type === 'scene.geometry.floating-object')?.severity).toBe('INFO');
  });

  it('does NOT flag tiny non-furniture meshes (likely dust / hardware)', () => {
    const analysis = makeAnalysis([
      floor(),
      box('Bolt_01', 1, 1.5, 1, 1.05, 1.55, 1.05), // diagonal ≈ 0.087 m
    ]);
    const issues = runRules(analysis);
    expect(issues.some((x) => x.type === 'scene.geometry.floating-object')).toBe(false);
  });
});

describe('bench support and intersection', () => {
  function benchIssues(legTop: number) {
    return runRules(
      makeAnalysis([
        // The converted GLB has a slightly larger floor extent than the OBJ.
        box('Floor', -4, -0.10000035, -2.5, 4, 0.10000035, 2.5),
        box('BenchTop', -3.3, 0.9, -1.35, -0.7, 1.1, -0.45),
        box('BenchLeft', -3.09, 0, -1.225, -2.91, legTop, -0.575),
        box('BenchRight', -1.09, 0, -1.225, -0.91, legTop, -0.575),
      ]),
    ).filter(
      (issue) =>
        issue.type === 'scene.geometry.floating-object' ||
        issue.type === 'scene.geometry.intersections',
    );
  }

  it('accepts a supported top with touching undersides', () => {
    expect(benchIssues(0.9)).toEqual([]);
  });

  it('reports the workshop leg overlaps without calling the supported top floating', () => {
    const issues = benchIssues(1);
    expect(issues).toHaveLength(2);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'scene.geometry.intersections',
          metadata: expect.objectContaining({ meshA: 'BenchLeft', meshB: 'BenchTop' }),
        }),
        expect.objectContaining({
          type: 'scene.geometry.intersections',
          metadata: expect.objectContaining({ meshA: 'BenchRight', meshB: 'BenchTop' }),
        }),
      ]),
    );
  });

  it('flags the top when both legs stop below it', () => {
    expect(benchIssues(0.8)).toEqual([
      expect.objectContaining({ type: 'scene.geometry.floating-object', meshName: 'BenchTop' }),
    ]);
  });
});

describe('scene.geometry.intersections', () => {
  it('flags a single intersection issue for two overlapping boxes', () => {
    const analysis = makeAnalysis([
      floor(),
      box('Chair_A', 1, 0.05, 1, 2, 1, 2),
      box('Table_B', 1.5, 0.05, 1.5, 2.5, 1, 2.5), // overlaps Chair_A
    ]);
    const issues = runRules(analysis);
    const intersections = issues.filter((x) => x.type === 'scene.geometry.intersections');
    expect(intersections).toHaveLength(1);
    expect(intersections[0]!.metadata?.meshA).toBe('Chair_A');
    expect(intersections[0]!.metadata?.meshB).toBe('Table_B');
    expect(intersections[0]!.position).not.toBeNull();
  });

  it('dedupes A-B vs B-A regardless of iteration order', () => {
    const analysis = makeAnalysis([
      floor(),
      box('Z_Cube', 1, 0.05, 1, 2, 1, 2),
      box('A_Cube', 1.5, 0.05, 1.5, 2.5, 1, 2.5),
    ]);
    const issues = runRules(analysis).filter((x) => x.type === 'scene.geometry.intersections');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.metadata?.meshA).toBe('A_Cube'); // stable alphabetical order
  });

  it('skips walls / floors / ceilings as participants', () => {
    const analysis = makeAnalysis([
      floor(),
      box('Wall_N', -5, 0.05, 4.5, 5, 2.5, 5),
      // Chair overlaps the wall, but the wall is excluded by name.
      box('Chair_A', 4, 0.05, 4.6, 5, 1, 5.1),
    ]);
    const issues = runRules(analysis).filter((x) => x.type === 'scene.geometry.intersections');
    expect(issues).toHaveLength(0);
  });

  it('respects the per-version max issue cap', () => {
    // Build N boxes that all mutually overlap so the pair count exceeds 50.
    // With 12 boxes we get 12*11/2 = 66 pairs.
    const meshes: PerMeshEntry[] = [floor()];
    for (let i = 0; i < 12; i++) {
      meshes.push(box(`Mesh_${i.toString().padStart(2, '0')}`, 1, 0.05, 1, 3, 2, 3));
    }
    const analysis = makeAnalysis(meshes);
    const issues = runRules(analysis).filter((x) => x.type === 'scene.geometry.intersections');
    expect(issues.length).toBeLessThanOrEqual(50);
    expect(issues.length).toBeGreaterThan(0);
  });

  it('skips overlaps below the threshold (touching faces, tiny dips)', () => {
    const analysis = makeAnalysis([
      floor(),
      box('Chair_A', 1, 0.05, 1, 2, 1, 2),
      // Touches Chair_A on the x=2 face with no real overlap.
      box('Chair_B', 2, 0.05, 1, 3, 1, 2),
    ]);
    const issues = runRules(analysis).filter((x) => x.type === 'scene.geometry.intersections');
    expect(issues).toHaveLength(0);
  });
});
