import { NodeIO, type Document, type Primitive } from '@gltf-transform/core';

import type { SceneAnalysisResult, SceneBoundsApprox } from './types';

export type AnalyzeOptions = {
  /** Logical file size (bytes). Reported as-is on the result. */
  fileSize: number;
  /**
   * `'GLB'` (binary) or `'GLTF'` (json). For `'GLTF'` we read what's
   * embedded; external `.bin`/textures are not resolved.
   */
  format: 'GLB' | 'GLTF';
};

/**
 * Read a processed asset buffer and produce a typed analysis result.
 *
 * Throws on completely unreadable buffers; bounds extraction can quietly
 * yield `null` so the rule engine can still run on the other counts.
 */
export async function analyzeBuffer(
  buffer: Uint8Array,
  opts: AnalyzeOptions,
): Promise<SceneAnalysisResult> {
  const io = new NodeIO();
  let doc: Document;

  if (opts.format === 'GLTF') {
    const json = JSON.parse(new TextDecoder().decode(buffer));
    doc = await io.readJSON({ json, resources: {} });
  } else {
    doc = await io.readBinary(buffer);
  }

  const root = doc.getRoot();
  const meshes = root.listMeshes();
  const materials = root.listMaterials();
  const textures = root.listTextures();
  const scenes = root.listScenes();
  const nodes = root.listNodes();

  let vertexCount = 0;
  let triangleCount = 0;
  let renderableMeshCount = 0;

  for (const mesh of meshes) {
    let meshHasGeometry = false;
    for (const prim of mesh.listPrimitives()) {
      const v = countPrimitiveVertices(prim);
      const t = countPrimitiveTriangles(prim);
      if (v > 0) meshHasGeometry = true;
      vertexCount += v;
      triangleCount += t;
    }
    if (meshHasGeometry) renderableMeshCount += 1;
  }

  return {
    meshCount: meshes.length,
    renderableMeshCount,
    materialCount: materials.length,
    textureCount: textures.length,
    vertexCount,
    triangleCount,
    rootNodeCount: nodes.length,
    sceneCount: scenes.length,
    fileSize: opts.fileSize,
    bounds: computeBoundsApprox(doc),
  };
}

function countPrimitiveVertices(prim: Primitive): number {
  const position = prim.getAttribute('POSITION');
  return position ? position.getCount() : 0;
}

function countPrimitiveTriangles(prim: Primitive): number {
  const indices = prim.getIndices();
  if (indices) return Math.floor(indices.getCount() / 3);
  // Non-indexed: tris = vertices / 3 (assumes TRIANGLES, the glTF default).
  return Math.floor(countPrimitiveVertices(prim) / 3);
}

/**
 * Compute a quick world-space bounding box by walking the node graph and
 * combining each primitive's accessor min/max with its accumulated matrix.
 *
 * This is best-effort: skinned/morphed meshes still report rest-pose bounds.
 * Returns `null` when no positional data was found at all.
 */
function computeBoundsApprox(doc: Document): SceneBoundsApprox | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let touched = false;

  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  if (!scene) return null;

  for (const node of scene.listChildren()) {
    visit(node, identityMatrix(), (x, y, z) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
      touched = true;
    });
  }

  if (!touched) return null;

  const size = { x: maxX - minX, y: maxY - minY, z: maxZ - minZ };
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    size,
    diagonal: Math.sqrt(size.x ** 2 + size.y ** 2 + size.z ** 2),
  };
}

type Mat4 = number[]; // column-major 4x4
function identityMatrix(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
function multiply(a: Mat4, b: Mat4): Mat4 {
  const m: Mat4 = new Array(16).fill(0);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[i * 4 + k]! * b[k * 4 + j]!;
      m[i * 4 + j] = s;
    }
  }
  return m;
}
function transformPoint(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}
function nodeLocalMatrix(node: ReturnType<Document['getRoot']>['listNodes'] extends () => infer R ? (R extends Array<infer N> ? N : never) : never): Mat4 {
  // gltf-transform Node has either an explicit matrix or T/R/S.
  const raw = node.getMatrix();
  if (raw && raw.length === 16) return Array.from(raw);
  // T/R/S — build a TRS matrix.
  const t = node.getTranslation();
  const s = node.getScale();
  const r = node.getRotation(); // quaternion x,y,z,w
  return composeTRS(t, r, s);
}
function composeTRS(
  t: number[] | Float32Array,
  q: number[] | Float32Array,
  s: number[] | Float32Array,
): Mat4 {
  const [qx, qy, qz, qw] = [q[0]!, q[1]!, q[2]!, q[3]!];
  const [sx, sy, sz] = [s[0]!, s[1]!, s[2]!];
  const xx = qx * qx;
  const yy = qy * qy;
  const zz = qz * qz;
  const xy = qx * qy;
  const xz = qx * qz;
  const yz = qy * qz;
  const wx = qw * qx;
  const wy = qw * qy;
  const wz = qw * qz;
  return [
    (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0,
    2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0,
    2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    t[0]!, t[1]!, t[2]!, 1,
  ];
}

function visit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  node: any,
  parentMat: Mat4,
  visit3: (x: number, y: number, z: number) => void,
): void {
  const local = nodeLocalMatrix(node);
  const world = multiply(parentMat, local);

  const mesh = node.getMesh?.();
  if (mesh) {
    for (const prim of mesh.listPrimitives() as Primitive[]) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const min = pos.getMin([0, 0, 0]);
      const max = pos.getMax([0, 0, 0]);
      const lo: [number, number, number] = [min[0]!, min[1]!, min[2]!];
      const hi: [number, number, number] = [max[0]!, max[1]!, max[2]!];
      // Project the 8 corners of the local AABB through the world matrix.
      const corners: Array<[number, number, number]> = [
        [lo[0], lo[1], lo[2]],
        [hi[0], lo[1], lo[2]],
        [lo[0], hi[1], lo[2]],
        [lo[0], lo[1], hi[2]],
        [hi[0], hi[1], lo[2]],
        [hi[0], lo[1], hi[2]],
        [lo[0], hi[1], hi[2]],
        [hi[0], hi[1], hi[2]],
      ];
      for (const c of corners) {
        const [wx, wy, wz] = transformPoint(world, c[0], c[1], c[2]);
        visit3(wx, wy, wz);
      }
    }
  }

  for (const child of (node.listChildren?.() ?? []) as unknown[]) {
    visit(child, world, visit3);
  }
}
