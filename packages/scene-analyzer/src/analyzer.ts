import { NodeIO, type Document, type Node, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder } from 'meshoptimizer';

import type { PerMeshBounds, PerMeshEntry, SceneAnalysisResult, SceneBoundsApprox } from './types';

/** Lazily-instantiated, process-cached Draco decoder (WASM setup paid once). */
let _dracoDecoder: Promise<unknown> | undefined;
function dracoDecoderModule(): Promise<unknown> {
  if (!_dracoDecoder) _dracoDecoder = draco3d.createDecoderModule();
  return _dracoDecoder;
}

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
 * Read a processed asset buffer into a glTF Document and analyze it.
 *
 * Throws on completely unreadable buffers; per-mesh bounds and scene
 * bounds quietly degrade when min/max accessors are absent, so the rule
 * engine can still run on the remaining counts.
 */
export async function analyzeBuffer(
  buffer: Uint8Array,
  opts: AnalyzeOptions,
): Promise<SceneAnalysisResult> {
  // Register standard KHR/EXT extensions so assets using them (e.g.
  // KHR_texture_transform, KHR_materials_*) parse instead of throwing, plus
  // the meshopt + Draco decoders so EXT_meshopt_compression /
  // KHR_draco_mesh_compression geometry decodes on read (else QA silently
  // skips every compressed scene).
  const [dracoDecoder] = await Promise.all([dracoDecoderModule(), MeshoptDecoder.ready]);
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'draco3d.decoder': dracoDecoder });
  let doc: Document;

  if (opts.format === 'GLTF') {
    const json = JSON.parse(new TextDecoder().decode(buffer));
    doc = await io.readJSON({ json, resources: {} });
  } else {
    doc = await io.readBinary(buffer);
  }

  return analyzeDocument(doc, opts);
}

/**
 * Analyze an already-parsed glTF Document. Exposed so tests can build
 * documents in-memory via `@gltf-transform/core` without round-tripping
 * through binary IO.
 */
export function analyzeDocument(doc: Document, opts: AnalyzeOptions): SceneAnalysisResult {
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

  // Single graph walk that emits both scene-level bounds and per-node-instance
  // entries. Walking nodes once keeps the analyzer linear in scene size.
  const walk = collectFromNodes(doc);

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
    bounds: walk.sceneBounds,
    perMesh: walk.perMesh,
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
 * Walk the first scene's node graph once and collect both aggregate scene
 * bounds and per-node-instance entries.
 *
 * Instancing note: glTF allows one Mesh to be referenced from many Nodes.
 * The visitor records one entry per visited node-with-mesh, so a chair
 * instanced 50× contributes 50 entries with identical `triangleCount`
 * and different `bounds`. That's what later lets the scale-anomaly rule
 * spot a single instance that ended up the wrong size.
 */
function collectFromNodes(doc: Document): {
  sceneBounds: SceneBoundsApprox | null;
  perMesh: PerMeshEntry[];
} {
  const perMesh: PerMeshEntry[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let touchedScene = false;

  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  if (!scene) return { sceneBounds: null, perMesh };

  let synthName = 0;

  const visit = (node: Node, parentMat: Mat4): void => {
    const local = nodeLocalMatrix(node);
    const world = multiply(parentMat, local);

    const mesh = node.getMesh();
    if (mesh) {
      let localMinX = Infinity;
      let localMinY = Infinity;
      let localMinZ = Infinity;
      let localMaxX = -Infinity;
      let localMaxY = -Infinity;
      let localMaxZ = -Infinity;
      let touchedLocal = false;

      let entryVertexCount = 0;
      let entryTriangleCount = 0;
      let materialName: string | undefined;

      for (const prim of mesh.listPrimitives()) {
        entryVertexCount += countPrimitiveVertices(prim);
        entryTriangleCount += countPrimitiveTriangles(prim);
        if (!materialName) {
          const mat = prim.getMaterial();
          if (mat) materialName = mat.getName() || undefined;
        }

        const pos = prim.getAttribute('POSITION');
        if (!pos) continue;
        const min = pos.getMin([0, 0, 0]);
        const max = pos.getMax([0, 0, 0]);
        const lo: [number, number, number] = [min[0]!, min[1]!, min[2]!];
        const hi: [number, number, number] = [max[0]!, max[1]!, max[2]!];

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
          if (wx < minX) minX = wx;
          if (wy < minY) minY = wy;
          if (wz < minZ) minZ = wz;
          if (wx > maxX) maxX = wx;
          if (wy > maxY) maxY = wy;
          if (wz > maxZ) maxZ = wz;
          touchedScene = true;

          if (wx < localMinX) localMinX = wx;
          if (wy < localMinY) localMinY = wy;
          if (wz < localMinZ) localMinZ = wz;
          if (wx > localMaxX) localMaxX = wx;
          if (wy > localMaxY) localMaxY = wy;
          if (wz > localMaxZ) localMaxZ = wz;
          touchedLocal = true;
        }
      }

      const name = node.getName() || mesh.getName() || `mesh-${synthName++}`;

      const bounds: PerMeshBounds | undefined = touchedLocal
        ? boundsFromAABB(localMinX, localMinY, localMinZ, localMaxX, localMaxY, localMaxZ)
        : undefined;

      perMesh.push({
        name,
        vertexCount: entryVertexCount || undefined,
        triangleCount: entryTriangleCount || undefined,
        materialName,
        bounds,
      });
    }

    for (const child of node.listChildren()) visit(child, world);
  };

  for (const node of scene.listChildren()) visit(node, identityMatrix());

  const sceneBounds: SceneBoundsApprox | null = touchedScene
    ? sceneBoundsFromAABB(minX, minY, minZ, maxX, maxY, maxZ)
    : null;

  return { sceneBounds, perMesh };
}

function boundsFromAABB(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): PerMeshBounds {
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

function sceneBoundsFromAABB(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): SceneBoundsApprox {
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
function nodeLocalMatrix(node: Node): Mat4 {
  const raw = node.getMatrix();
  if (raw && raw.length === 16) return Array.from(raw);
  const t = node.getTranslation();
  const s = node.getScale();
  const r = node.getRotation();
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
    (1 - 2 * (yy + zz)) * sx,
    2 * (xy + wz) * sx,
    2 * (xz - wy) * sx,
    0,
    2 * (xy - wz) * sy,
    (1 - 2 * (xx + zz)) * sy,
    2 * (yz + wx) * sy,
    0,
    2 * (xz + wy) * sz,
    2 * (yz - wx) * sz,
    (1 - 2 * (xx + yy)) * sz,
    0,
    t[0]!,
    t[1]!,
    t[2]!,
    1,
  ];
}
