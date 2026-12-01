/**
 * One-off PROFILER (read-only): measure the optimizer's peak memory on a real
 * GLB so we know where the RAM ceiling actually is (and whether 1 GB is
 * reachable) instead of guessing. Samples process.memoryUsage() on a timer
 * across optimizeGlb and reports the peak of each field.
 *
 * `arrayBuffers` is the key number: geometry typed arrays live there (external,
 * NOT bounded by --max-old-space-size), so it's the likely 1 GB ceiling.
 *
 * Usage (env must carry S3_*):
 *   ts-node --transpile-only src/scripts/profile-optimize.ts <processedKey> [instance|plain]
 */
import { existsSync, readFileSync } from 'node:fs';

import { optimizeGlb } from '@viewmark/scene-optimizer';
import { createStorageFromEnv } from '@viewmark/storage';

const mb = (b: number): string => `${(b / 1_048_576).toFixed(1)} MB`;

type Peak = { rss: number; heapUsed: number; external: number; arrayBuffers: number };

function sampler(): { stop: () => Peak } {
  const peak: Peak = { rss: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };
  const tick = () => {
    const m = process.memoryUsage();
    if (m.rss > peak.rss) peak.rss = m.rss;
    if (m.heapUsed > peak.heapUsed) peak.heapUsed = m.heapUsed;
    if (m.external > peak.external) peak.external = m.external;
    if ((m.arrayBuffers ?? 0) > peak.arrayBuffers) peak.arrayBuffers = m.arrayBuffers ?? 0;
  };
  tick();
  const handle = setInterval(tick, 50);
  return {
    stop: () => {
      clearInterval(handle);
      tick();
      return peak;
    },
  };
}

async function main(): Promise<void> {
  const processedKey = process.argv[2];
  const mode = process.argv[3] === 'plain' ? 'plain' : 'instance';
  if (!processedKey) throw new Error('usage: profile-optimize <processedKey> [instance|plain]');

  // Accept a local .glb path directly, or a storage key.
  let glb: Uint8Array;
  if (existsSync(processedKey)) {
    console.log(`[profile] reading local file ${processedKey} ...`);
    glb = new Uint8Array(readFileSync(processedKey));
  } else {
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
    console.log(`[profile] fetching ${processedKey} ...`);
    const obj = await storage.get(processedKey);
    const bufs: Buffer[] = [];
    for await (const c of obj.body)
      bufs.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
    glb = new Uint8Array(Buffer.concat(bufs));
  }
  const inputMb = glb.byteLength / 1_048_576;
  console.log(
    `[profile] GLB ${mb(glb.byteLength)} · mode=${mode} · heapLimit=${mb(require('v8').getHeapStatistics().heap_size_limit)}`,
  );

  const baseline = process.memoryUsage();
  const s = sampler();
  const t0 = Date.now();
  const result = await optimizeGlb(glb, mode === 'instance' ? { instance: true, lod: true } : {});
  const ms = Date.now() - t0;
  const peak = s.stop();

  let chunkBytes = 0;
  for (const b of result.chunks.values()) chunkBytes += b.byteLength;

  console.log(`\n=== optimize peak memory (input ${mb(glb.byteLength)}) ===`);
  console.log(`  baseline rss      : ${mb(baseline.rss)}`);
  console.log(
    `  PEAK rss          : ${mb(peak.rss)}   (${(peak.rss / 1_048_576 / inputMb).toFixed(1)}× input)`,
  );
  console.log(`  PEAK heapUsed     : ${mb(peak.heapUsed)}`);
  console.log(`  PEAK external     : ${mb(peak.external)}`);
  console.log(
    `  PEAK arrayBuffers : ${mb(peak.arrayBuffers)}   <- geometry typed arrays (not bounded by heap flag)`,
  );
  console.log(`  duration          : ${(ms / 1000).toFixed(1)} s`);
  console.log(
    `  output chunks     : ${result.chunks.size} (${mb(chunkBytes)}), objects ${result.objects.length}`,
  );

  // Linear projection to 1 GB input.
  const factor = 1024 / inputMb;
  console.log(`\n=== linear projection to 1 GB input (×${factor.toFixed(2)}) ===`);
  console.log(
    `  projected PEAK rss: ${mb(peak.rss * factor)}  (machine has ~16 GB; other procs + OS reduce headroom)`,
  );
  console.log(
    '  NOTE: projection is optimistic — gltf-transform + decimation peaks are not strictly linear.',
  );
}

main().catch((err) => {
  console.error('[profile] FAILED', err);
  process.exit(1);
});
