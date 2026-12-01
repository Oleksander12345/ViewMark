/**
 * One-off PROBE (read-only): decide whether GPU instancing is worth building
 * for a scene — see VIEWMARK_PHASE5_HANDOFF §4. Thin wrapper: fetch the GLB
 * from storage, hand it to the scene-optimizer probe helpers (which own the
 * @gltf-transform / meshoptimizer deps), and print.
 *
 * Usage (env must carry S3_* exactly like reoptimize.ts):
 *   ts-node --transpile-only src/scripts/probe-instancing.ts <processedKey>
 */
import {
  measureInstancing,
  probeInstancing,
  type GeometryProbeReport,
} from '@viewmark/scene-optimizer';
import { createStorageFromEnv } from '@viewmark/storage';

function printReport(r: GeometryProbeReport): void {
  const pct = r.primitives > 0 ? Math.round((r.instanceablePrimitives / r.primitives) * 100) : 0;
  console.log(`\n=== ${r.label} ===`);
  console.log(`  node-primitives            : ${r.primitives.toLocaleString('en-US')}`);
  console.log(`  distinct local geometries  : ${r.distinctGeometries.toLocaleString('en-US')}`);
  console.log(`  distinct Mesh objects      : ${r.distinctMeshObjects.toLocaleString('en-US')}`);
  console.log(
    `  instanceable (group>=min)  : ${r.instanceablePrimitives.toLocaleString('en-US')} (${pct}% of primitives)`,
  );
  console.log('  top geometry groups (by instance count):');
  for (const g of r.topGroups) {
    console.log(
      `    x${String(g.count).padStart(6)}  verts=${String(g.vertexCount).padStart(6)} tris=${String(g.triangleCount).padStart(6)}  materials=[${g.materials.join(', ')}]`,
    );
  }
}

const mb = (bytes: number): string => `${(bytes / 1_048_576).toFixed(2)} MB`;

async function main(): Promise<void> {
  const processedKey = process.argv[2];
  if (!processedKey) throw new Error('usage: probe-instancing <processedKey>');

  const storage = createStorageFromEnv({
    STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_REGION: process.env.S3_REGION,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
    S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL,
  });

  console.log(`[probe] fetching ${processedKey} ...`);
  const obj = await storage.get(processedKey);
  const buffers: Buffer[] = [];
  for await (const chunk of obj.body) {
    buffers.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  const glb = new Uint8Array(Buffer.concat(buffers));
  console.log(`[probe] GLB ${mb(glb.byteLength)}`);

  // ── Geometry-identity probe ──────────────────────────────────────────────
  const { before, after, decimated } = await probeInstancing(glb);
  printReport(before);
  printReport(after);

  console.log('\n=== VERDICT (identity) ===');
  const identityLost = after.distinctGeometries > before.distinctGeometries;
  console.log(
    `  distinct geometries before=${before.distinctGeometries} after=${after.distinctGeometries} ` +
      `${identityLost ? '⚠ decimation INCREASED distinct geometries (identity partially lost)' : 'unchanged by decimation'}`,
  );
  const aPct = after.primitives > 0 ? (after.instanceablePrimitives / after.primitives) * 100 : 0;
  if (aPct >= 50)
    console.log(
      `  ✅ ${aPct.toFixed(0)}% instanceable after decimation → instancing worth building.`,
    );
  else if (aPct > 0)
    console.log(
      `  🟡 only ${aPct.toFixed(0)}% instanceable → marginal; LOD likely a safer FPS win.`,
    );
  else console.log('  ❌ no instanceable groups after decimation → descope instancing, do LOD.');

  // ── Byte measurement: baked merge vs instanced package ───────────────────
  console.log('\n[probe] measuring package sizes (building twice; may take a minute) ...');
  const m = await measureInstancing(glb);
  console.log('\n=== MEASUREMENT (chunk bytes) ===');
  console.log(
    `  baked merge  : ${String(m.merged.chunkCount).padStart(5)} chunks, ${mb(m.merged.chunkBytes)}`,
  );
  console.log(
    `  instanced    : ${String(m.instanced.chunkCount).padStart(5)} chunks (${m.instanced.instancedChunks} instanced), ${mb(m.instanced.chunkBytes)}`,
  );
  console.log(
    `  saved        : ${mb(m.bytesSaved)} (${(m.fractionSaved * 100).toFixed(1)}% of chunk bytes)`,
  );
  if (!decimated)
    console.log('  (note: scene under decimation target — measured without decimation)');
}

main().catch((err) => {
  console.error('[probe] FAILED', err);
  process.exit(1);
});
