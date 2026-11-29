import { describe, expect, it } from 'vitest';

import {
  buildPersistableAnalysis,
  SCENE_ANALYSIS_PERMESH_LIMIT,
  SCENE_ANALYSIS_VERSION,
  scorePerformance,
} from '../src/persistable';
import type { PerMeshEntry, SceneAnalysisResult } from '../src/types';

function baseAnalysis(overrides: Partial<SceneAnalysisResult> = {}): SceneAnalysisResult {
  return {
    meshCount: 3,
    renderableMeshCount: 3,
    materialCount: 2,
    textureCount: 1,
    vertexCount: 1000,
    triangleCount: 500,
    rootNodeCount: 1,
    sceneCount: 1,
    fileSize: 4_096,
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

function entry(name: string, triangleCount: number, diagonal = 1): PerMeshEntry {
  return {
    name,
    triangleCount,
    vertexCount: triangleCount * 3,
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: diagonal, y: 0, z: 0 },
      center: { x: diagonal / 2, y: 0, z: 0 },
      size: { x: diagonal, y: 0, z: 0 },
      diagonal,
    },
  };
}

describe('buildPersistableAnalysis — shape and basics', () => {
  it('emits the versioned shape with summary, source, and limit echo', () => {
    const p = buildPersistableAnalysis(baseAnalysis(), {
      analyzedAt: new Date('2026-05-27T12:00:00Z'),
    });
    expect(p.version).toBe(SCENE_ANALYSIS_VERSION);
    expect(p.source).toBe('scene-analyzer');
    expect(p.analyzedAt).toBe('2026-05-27T12:00:00.000Z');
    expect(p.limit).toBe(SCENE_ANALYSIS_PERMESH_LIMIT);
    expect(p.perMeshTruncated).toBe(false);
    expect(p.originalPerMeshCount).toBe(0);
    expect(p.summary.meshCount).toBe(3);
    expect(p.summary.triangleCount).toBe(500);
    expect(p.summary.performance).toBe('good');
  });

  it('drops undefined per-entry fields without dropping required ones', () => {
    const e: PerMeshEntry = { name: 'Bare' };
    const p = buildPersistableAnalysis(baseAnalysis({ perMesh: [e] }));
    expect(p.perMesh[0]).toEqual({ name: 'Bare' });
  });

  it('keeps per-entry materialName, vertexCount, triangleCount, bounds when present', () => {
    const p = buildPersistableAnalysis(
      baseAnalysis({ perMesh: [{ ...entry('Chair', 100, 1.2), materialName: 'Wood' }] }),
    );
    expect(p.perMesh[0]).toEqual({
      name: 'Chair',
      triangleCount: 100,
      vertexCount: 300,
      materialName: 'Wood',
      bounds: expect.objectContaining({ diagonal: 1.2 }),
    });
  });
});

describe('buildPersistableAnalysis — truncation', () => {
  it('does not truncate at or under the limit', () => {
    const perMesh = Array.from({ length: 50 }, (_, i) => entry(`m-${i}`, 100));
    const p = buildPersistableAnalysis(baseAnalysis({ perMesh }), { limit: 50 });
    expect(p.perMeshTruncated).toBe(false);
    expect(p.perMesh).toHaveLength(50);
    expect(p.originalPerMeshCount).toBe(50);
  });

  it('keeps the top N by triangleCount when over the limit', () => {
    const perMesh: PerMeshEntry[] = Array.from({ length: 60 }, (_, i) =>
      // Heavier meshes have a higher index — they must survive the cap.
      entry(`mesh-${i}`, (i + 1) * 1_000),
    );
    const p = buildPersistableAnalysis(baseAnalysis({ perMesh }), { limit: 10 });

    expect(p.perMeshTruncated).toBe(true);
    expect(p.perMesh).toHaveLength(10);
    expect(p.originalPerMeshCount).toBe(60);
    expect(p.limit).toBe(10);

    // Top-10 must be the heaviest 10 (indices 50..59 → triangleCount 51_000..60_000).
    const names = p.perMesh.map((m) => m.name);
    expect(names).toContain('mesh-59');
    expect(names).toContain('mesh-50');
    expect(names).not.toContain('mesh-0');
    // Sorted descending by triangleCount.
    const tris = p.perMesh.map((m) => m.triangleCount ?? 0);
    expect([...tris].sort((a, b) => b - a)).toEqual(tris);
  });

  it('falls back to bounds.diagonal when triangleCount is missing', () => {
    const perMesh: PerMeshEntry[] = [
      { name: 'tiny', bounds: entry('tiny', 0, 0.1).bounds },
      { name: 'large', bounds: entry('large', 0, 10).bounds },
      { name: 'medium', bounds: entry('medium', 0, 5).bounds },
    ];
    const p = buildPersistableAnalysis(baseAnalysis({ perMesh }), { limit: 2 });
    expect(p.perMesh.map((m) => m.name)).toEqual(['large', 'medium']);
  });
});

describe('scorePerformance', () => {
  it('returns "good" by default', () => {
    expect(scorePerformance(baseAnalysis())).toBe('good');
  });
  it('returns "medium" at 400k triangles', () => {
    expect(scorePerformance(baseAnalysis({ triangleCount: 500_000 }))).toBe('medium');
  });
  it('returns "heavy" at 1.5M triangles', () => {
    expect(scorePerformance(baseAnalysis({ triangleCount: 1_600_000 }))).toBe('heavy');
  });
  it('returns "heavy" on 1200+ meshes regardless of triangles', () => {
    expect(scorePerformance(baseAnalysis({ renderableMeshCount: 1200 }))).toBe('heavy');
  });
});
