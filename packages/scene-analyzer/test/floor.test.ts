import { describe, expect, it } from 'vitest';

import { detectFloor } from '../src/floor';
import type { PerMeshEntry, SceneAnalysisResult } from '../src/types';

function makeBounds(opts: {
  minX?: number;
  maxX?: number;
  minY?: number;
  maxY?: number;
  minZ?: number;
  maxZ?: number;
}): PerMeshEntry['bounds'] {
  const minX = opts.minX ?? 0;
  const maxX = opts.maxX ?? 1;
  const minY = opts.minY ?? 0;
  const maxY = opts.maxY ?? 1;
  const minZ = opts.minZ ?? 0;
  const maxZ = opts.maxZ ?? 1;
  const sx = maxX - minX;
  const sy = maxY - minY;
  const sz = maxZ - minZ;
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    size: { x: sx, y: sy, z: sz },
    diagonal: Math.sqrt(sx * sx + sy * sy + sz * sz),
  };
}

function makeAnalysis(perMesh: PerMeshEntry[], sceneMinY = 0): SceneAnalysisResult {
  return {
    meshCount: perMesh.length,
    renderableMeshCount: perMesh.length,
    materialCount: 0,
    textureCount: 0,
    vertexCount: 0,
    triangleCount: 0,
    rootNodeCount: 1,
    sceneCount: 1,
    fileSize: 0,
    bounds: {
      min: { x: 0, y: sceneMinY, z: 0 },
      max: { x: 10, y: 3, z: 10 },
      size: { x: 10, y: 3 - sceneMinY, z: 10 },
      diagonal: 14,
    },
    perMesh,
  };
}

describe('detectFloor', () => {
  it('returns high confidence when a flat low mesh has a floor-like name', () => {
    const analysis = makeAnalysis([
      { name: 'Floor_Main', bounds: makeBounds({ maxX: 6, maxY: 0.05, maxZ: 6, minY: 0 }) },
      { name: 'Chair_01', bounds: makeBounds({ minY: 0, maxY: 0.9 }) },
    ]);
    const floor = detectFloor(analysis);
    expect(floor.source).toBe('flat-mesh');
    expect(floor.confidence).toBe('high');
    expect(floor.floorMeshName).toBe('Floor_Main');
    expect(floor.floorY).toBeCloseTo(0, 5);
  });

  it('returns medium confidence when the flat mesh has no floor-like name', () => {
    const analysis = makeAnalysis([
      { name: 'Polygon_223', bounds: makeBounds({ maxX: 6, maxY: 0.1, maxZ: 6, minY: 0 }) },
    ]);
    const floor = detectFloor(analysis);
    expect(floor.source).toBe('flat-mesh');
    expect(floor.confidence).toBe('medium');
    expect(floor.floorMeshName).toBe('Polygon_223');
  });

  it('falls back to scene min Y with low confidence when no flat candidate exists', () => {
    const analysis = makeAnalysis(
      [{ name: 'Chair_01', bounds: makeBounds({ minY: 0.5, maxY: 1.2 }) }],
      0.1,
    );
    const floor = detectFloor(analysis);
    expect(floor.source).toBe('scene-min-y');
    expect(floor.confidence).toBe('low');
    expect(floor.floorY).toBeCloseTo(0.1, 5);
    expect(floor.floorMeshName).toBeUndefined();
  });

  it('prefers the largest of equally-low candidates', () => {
    const analysis = makeAnalysis([
      // Both at y=0 but the second one has a much bigger footprint.
      { name: 'Plate_A', bounds: makeBounds({ maxX: 3, maxY: 0.05, maxZ: 3, minY: 0 }) },
      { name: 'Plate_B', bounds: makeBounds({ maxX: 9, maxY: 0.05, maxZ: 9, minY: 0 }) },
    ]);
    const floor = detectFloor(analysis);
    expect(floor.floorMeshName).toBe('Plate_B');
  });

  it('ignores tall meshes even if XZ area is huge', () => {
    const analysis = makeAnalysis([
      // 10x10 floor footprint but 1m tall — that's a slab, not a floor.
      { name: 'Floor?', bounds: makeBounds({ maxX: 10, maxY: 1.0, maxZ: 10, minY: 0 }) },
    ]);
    const floor = detectFloor(analysis);
    expect(floor.source).toBe('scene-min-y');
  });
});
