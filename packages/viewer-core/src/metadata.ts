import type { AbstractMesh, Scene } from '@babylonjs/core';

import { computeSceneBounds, isRenderableMesh, type SceneBounds } from './framing';

export type SceneMetadata = {
  meshCount: number;
  /** Counts only meshes with geometry. Useful for performance heuristics. */
  renderableMeshCount: number;
  materialCount: number;
  textureCount: number;
  /** Approximate (sum across renderable meshes). */
  vertexCount: number;
  /** Approximate triangle count derived from index buffers. */
  triangleCount: number;
  /** Top-level scene nodes (children of the scene root). */
  rootNodeCount: number;
  bounds: SceneBounds;
};

/**
 * Pull a typed snapshot of "what's in the scene" after a model finishes
 * loading. This is the foundation the upcoming Scene Health panel + later
 * ViewMark Intelligence rules will read from.
 *
 * Intentionally avoids deep stats (draw calls, GPU memory) — those vary by
 * renderer and we don't want false precision in the UI.
 */
export function extractSceneMetadata(scene: Scene): SceneMetadata {
  let vertexCount = 0;
  let triangleCount = 0;
  let renderableMeshCount = 0;

  for (const mesh of scene.meshes) {
    if (!isRenderableMesh(mesh)) continue;
    renderableMeshCount += 1;
    vertexCount += safeVertices(mesh);
    triangleCount += safeTriangles(mesh);
  }

  return {
    meshCount: scene.meshes.length,
    renderableMeshCount,
    materialCount: scene.materials.length,
    textureCount: scene.textures.length,
    vertexCount,
    triangleCount,
    rootNodeCount: scene.rootNodes.length,
    bounds: computeSceneBounds(scene),
  };
}

function safeVertices(mesh: AbstractMesh): number {
  try {
    return typeof mesh.getTotalVertices === 'function' ? mesh.getTotalVertices() : 0;
  } catch {
    return 0;
  }
}

function safeTriangles(mesh: AbstractMesh): number {
  try {
    const indices = typeof mesh.getTotalIndices === 'function' ? mesh.getTotalIndices() : 0;
    return Math.floor(indices / 3);
  } catch {
    return 0;
  }
}

export type PerformanceTier = 'good' | 'medium' | 'heavy';

export type PerformanceVerdict = {
  tier: PerformanceTier;
  /** Plain-English reason behind the tier; safe to show in UI. */
  reason: string;
};

/**
 * Simple, transparent thresholds. The viewer can render a lot more than this,
 * but client laptops on integrated GPUs start chugging past ~1M triangles.
 *
 * Tweak `HEAVY_*` / `MEDIUM_*` here when we have real-world data — the rest
 * of the app reads through this function.
 */
export function scorePerformance(meta: SceneMetadata): PerformanceVerdict {
  const HEAVY_TRIS = 1_500_000;
  const HEAVY_MESHES = 1200;
  const MEDIUM_TRIS = 400_000;
  const MEDIUM_MESHES = 400;

  if (meta.triangleCount >= HEAVY_TRIS || meta.renderableMeshCount >= HEAVY_MESHES) {
    return {
      tier: 'heavy',
      reason: `${formatNumber(meta.triangleCount)} triangles across ${meta.renderableMeshCount} meshes — expect slow rotation on integrated GPUs.`,
    };
  }
  if (meta.triangleCount >= MEDIUM_TRIS || meta.renderableMeshCount >= MEDIUM_MESHES) {
    return {
      tier: 'medium',
      reason: `${formatNumber(meta.triangleCount)} triangles across ${meta.renderableMeshCount} meshes.`,
    };
  }
  return {
    tier: 'good',
    reason: `${formatNumber(meta.triangleCount)} triangles · ${meta.renderableMeshCount} meshes.`,
  };
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}
