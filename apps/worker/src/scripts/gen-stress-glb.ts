/**
 * One-off GENERATOR (test fixture, no storage): build a synthetic "stress" GLB
 * of a target size from repeated sphere primitives — distinct accessors,
 * distinct node transforms — mirroring the heavy, largely-instanceable interior
 * scenes the optimizer must handle. We use this to measure optimizer RAM since
 * the original 262 MB / 916 MB fixtures were deleted.
 *
 * Usage:
 *   ts-node --transpile-only src/scripts/gen-stress-glb.ts <outPath.glb> <targetMB> [distinctRatio]
 *
 *   distinctRatio (0..1, default 0.1): fraction of primitives given a unique
 *   (uniformly scaled) shape so their geometry hash differs; the rest reuse the
 *   base shape and are instanceable. 0 = fully instanceable, 1 = all distinct.
 */
import { writeFileSync } from 'node:fs';

import { Document, NodeIO } from '@gltf-transform/core';

const mb = (b: number): string => `${(b / 1_048_576).toFixed(1)} MB`;

type Geo = { pos: Float32Array; idx: Uint32Array };

/** UV-sphere of radius `r`. stacks×slices grid. */
function sphere(stacks: number, slices: number, r: number): Geo {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= stacks; i++) {
    const phi = (i / stacks) * Math.PI;
    for (let j = 0; j <= slices; j++) {
      const th = (j / slices) * 2 * Math.PI;
      pos.push(
        r * Math.sin(phi) * Math.cos(th),
        r * Math.cos(phi),
        r * Math.sin(phi) * Math.sin(th),
      );
    }
  }
  for (let i = 0; i < stacks; i++) {
    for (let j = 0; j < slices; j++) {
      const a = i * (slices + 1) + j;
      const b = a + slices + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}

async function main(): Promise<void> {
  const outPath = process.argv[2];
  const targetMb = Number(process.argv[3]);
  const distinctRatio = process.argv[4] != null ? Number(process.argv[4]) : 0.1;
  if (!outPath || !Number.isFinite(targetMb)) {
    throw new Error('usage: gen-stress-glb <outPath.glb> <targetMB> [distinctRatio]');
  }

  const STACKS = 16;
  const SLICES = 16;
  const base = sphere(STACKS, SLICES, 1);
  const perPrimBytes = base.pos.byteLength + base.idx.byteLength;
  const count = Math.max(1, Math.round((targetMb * 1_048_576) / perPrimBytes));
  console.log(
    `[gen] ${count} spheres × ${perPrimBytes} B ≈ ${mb(count * perPrimBytes)} geometry · distinctRatio=${distinctRatio}`,
  );

  const doc = new Document();
  const buffer = doc.createBuffer();
  const material = doc.createMaterial('stress').setBaseColorFactor([0.7, 0.7, 0.75, 1]);
  const scene = doc.createScene('stress');

  // Grid layout so nodes occupy distinct world positions (real spatial extent).
  const side = Math.ceil(Math.cbrt(count));
  for (let n = 0; n < count; n++) {
    const distinct = (n % 1000) / 1000 < distinctRatio;
    const geo = distinct ? sphere(STACKS, SLICES, 1 + (n % 97) * 0.01) : base;
    // Fresh typed arrays per accessor so each primitive owns distinct bytes in
    // the GLB buffer (mirrors a non-instanced export) and the BIN grows linearly.
    const position = doc
      .createAccessor(`p${n}`)
      .setBuffer(buffer)
      .setType('VEC3')
      .setArray(new Float32Array(geo.pos));
    const indices = doc
      .createAccessor(`i${n}`)
      .setBuffer(buffer)
      .setType('SCALAR')
      .setArray(new Uint32Array(geo.idx));
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', position)
      .setIndices(indices)
      .setMaterial(material);
    const mesh = doc.createMesh(`m${n}`).addPrimitive(prim);
    const x = (n % side) * 3;
    const y = (Math.floor(n / side) % side) * 3;
    const z = Math.floor(n / (side * side)) * 3;
    scene.addChild(doc.createNode(`n${n}`).setMesh(mesh).setTranslation([x, y, z]));
    if (n % 5000 === 0 && n > 0) console.log(`[gen]   built ${n}/${count} ...`);
  }

  console.log('[gen] writing binary ...');
  const glb = await new NodeIO().writeBinary(doc);
  writeFileSync(outPath, glb);
  console.log(`[gen] wrote ${outPath} · ${mb(glb.byteLength)}`);
}

main().catch((err) => {
  console.error('[gen] FAILED', err);
  process.exit(1);
});
