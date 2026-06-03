/**
 * Diagnostics for the GPU-instancing decision (see VIEWMARK_PHASE5_HANDOFF §4).
 * Lives here, not in apps/worker, because it leans on @gltf-transform +
 * meshoptimizer, which are this package's dependencies.
 *
 *  - {@link probeInstancing}: how many primitives share byte-identical LOCAL
 *    geometry, measured BEFORE and AFTER decimation — answers "is dedup real,
 *    and does decimation break identity?".
 *  - {@link measureInstancing}: byte totals of the baked-merge vs instanced
 *    package, so the VRAM/transfer win is a number, not a guess.
 *
 * Read-only: neither function writes storage.
 */
import { createHash } from 'node:crypto';

import { NodeIO, type Document, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';

import { DEFAULT_DECIMATION_TARGET, INSTANCE_GROUP_MIN, optimizeGlb } from './optimize';

const MIN_DECIMATION_RATIO = 0.05;
const DECIMATION_ERROR = 0.05;

export type GeometryProbeReport = {
  label: string;
  primitives: number;
  distinctGeometries: number;
  distinctMeshObjects: number;
  /** Primitives in a geometry group of size >= INSTANCE_GROUP_MIN. */
  instanceablePrimitives: number;
  topGroups: Array<{ count: number; materials: string[]; vertexCount: number; triangleCount: number }>;
};

export type InstancingProbeResult = {
  before: GeometryProbeReport;
  after: GeometryProbeReport;
  decimated: boolean;
};

type PrimStat = {
  geometryHash: string;
  materialKey: string;
  vertexCount: number;
  triangleCount: number;
};

/** Walk scene nodes like optimize.ts, but hash LOCAL (pre-transform) geometry. */
function collectLocalPrimStats(doc: Document): PrimStat[] {
  const root = doc.getRoot();
  const out: PrimStat[] = [];
  const matIndex = new Map<ReturnType<typeof root.listMaterials>[number], number>();
  root.listMaterials().forEach((m, i) => matIndex.set(m, i));

  const walk = (node: Node): void => {
    const mesh = node.getMesh();
    if (mesh) {
      for (const prim of mesh.listPrimitives()) {
        const posAttr = prim.getAttribute('POSITION');
        if (!posAttr) continue;
        const pos = posAttr.getArray();
        if (!pos || pos.length === 0) continue;

        const idx = prim.getIndices()?.getArray() ?? null;
        const h = createHash('sha1');
        h.update(Buffer.from(pos.buffer, pos.byteOffset, pos.byteLength));
        if (idx) {
          h.update(Buffer.from([idx.BYTES_PER_ELEMENT]));
          h.update(Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength));
        } else {
          h.update(Buffer.from('noindex'));
        }

        const mat = prim.getMaterial();
        out.push({
          geometryHash: h.digest('hex'),
          materialKey: mat ? `mat_${matIndex.get(mat) ?? '?'}` : 'mat_default',
          vertexCount: pos.length / 3,
          triangleCount: Math.floor((idx ? idx.length : pos.length / 3) / 3),
        });
      }
    }
    for (const child of node.listChildren()) walk(child);
  };

  for (const scene of root.listScenes()) {
    for (const node of scene.listChildren()) walk(node);
  }
  return out;
}

function countTriangles(doc: Document): number {
  let total = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const count = idx ? idx.getCount() : (prim.getAttribute('POSITION')?.getCount() ?? 0);
      total += Math.floor(count / 3);
    }
  }
  return total;
}

function analyse(label: string, doc: Document): GeometryProbeReport {
  const stats = collectLocalPrimStats(doc);
  const byHash = new Map<string, PrimStat[]>();
  for (const s of stats) {
    const g = byHash.get(s.geometryHash);
    if (g) g.push(s);
    else byHash.set(s.geometryHash, [s]);
  }

  let instanceablePrimitives = 0;
  for (const group of byHash.values()) {
    if (group.length >= INSTANCE_GROUP_MIN) instanceablePrimitives += group.length;
  }

  const topGroups = [...byHash.values()]
    .sort((a, b) => b.length - a.length)
    .slice(0, 10)
    .map((g) => ({
      count: g.length,
      materials: [...new Set(g.map((s) => s.materialKey))],
      vertexCount: g[0]!.vertexCount,
      triangleCount: g[0]!.triangleCount,
    }));

  return {
    label,
    primitives: stats.length,
    distinctGeometries: byHash.size,
    distinctMeshObjects: doc.getRoot().listMeshes().length,
    instanceablePrimitives,
    topGroups,
  };
}

/**
 * Hash local geometry of every node-primitive on the raw GLB and again after
 * replicating optimize.ts's decimation, so the caller can see whether identical
 * geometry survives simplification (the §4 blocking risk).
 */
export async function probeInstancing(glb: Uint8Array): Promise<InstancingProbeResult> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

  const docRaw = await io.readBinary(glb);
  const before = analyse('BEFORE decimation (raw GLB)', docRaw);

  const docDec = await io.readBinary(glb);
  const totalTris = countTriangles(docDec);
  let decimated = false;
  if (totalTris > DEFAULT_DECIMATION_TARGET) {
    const ratio = Math.max(MIN_DECIMATION_RATIO, DEFAULT_DECIMATION_TARGET / totalTris);
    await MeshoptSimplifier.ready;
    await docDec.transform(
      weld(),
      simplify({ simplifier: MeshoptSimplifier, ratio, error: DECIMATION_ERROR }),
    );
    decimated = true;
  }
  const after = analyse(
    decimated ? 'AFTER decimation (weld + simplify)' : 'AFTER (no decimation needed)',
    docDec,
  );

  return { before, after, decimated };
}

export type PackageSize = {
  chunkCount: number;
  chunkBytes: number;
  instancedChunks: number;
};

export type InstancingMeasurement = {
  merged: PackageSize;
  instanced: PackageSize;
  /** chunkBytes saved by instancing, and that as a fraction of merged bytes. */
  bytesSaved: number;
  fractionSaved: number;
};

function sizePackage(chunks: Map<string, Uint8Array>, refs: { instanceCount?: number }[]): PackageSize {
  let chunkBytes = 0;
  for (const b of chunks.values()) chunkBytes += b.byteLength;
  return {
    chunkCount: chunks.size,
    chunkBytes,
    instancedChunks: refs.filter((r) => (r.instanceCount ?? 0) > 0).length,
  };
}

/**
 * Build the package twice — baked merge vs instanced — and report total chunk
 * bytes for each. Quantifies the VRAM/transfer win without uploading anything.
 */
export async function measureInstancing(glb: Uint8Array): Promise<InstancingMeasurement> {
  const baked = await optimizeGlb(glb);
  const inst = await optimizeGlb(glb, { instance: true });

  const merged = sizePackage(baked.chunks, baked.manifest.chunks);
  const instanced = sizePackage(inst.chunks, inst.manifest.chunks);
  const bytesSaved = merged.chunkBytes - instanced.chunkBytes;
  return {
    merged,
    instanced,
    bytesSaved,
    fractionSaved: merged.chunkBytes > 0 ? bytesSaved / merged.chunkBytes : 0,
  };
}
