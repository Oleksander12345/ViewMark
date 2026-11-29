/**
 * One-off PROFILER (read-only): decompose the optimizer's peak RAM **by stage**
 * so we can see whether a streaming (mesh-by-mesh) collector is justified and
 * which stage dominates. For each stage it samples process.memoryUsage() on a
 * timer and reports the RSS / arrayBuffers delta + in-stage peak:
 *
 *   1. read file -> Uint8Array   — the base GLB copy. Fixed by *temp-file ingest*
 *                                  (stream straight to disk, never Buffer.concat).
 *   2. readBinary -> Document    — gltf-transform's in-memory expansion. Fixed by
 *                                  a *streaming parse* (read accessor slices from fd).
 *   3. optimizeDocument          — collection + decimation + chunk build. Fixed by
 *                                  flushing chunks mesh-by-mesh instead of holding all.
 *
 * `arrayBuffers` is the number that matters (external geometry typed arrays,
 * NOT bounded by --max-old-space-size).
 *
 * Usage:
 *   ts-node --transpile-only src/scripts/profile-stages.ts <glbPath> [instance|plain]
 */
import { readFileSync, statSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import v8 from 'node:v8';
import { gzipSync } from 'node:zlib';

import {
  createGlbReadIO,
  optimizeDocument,
  optimizeGlbFile,
  type OptimizeResult,
} from '@viewmark/scene-optimizer';

const mb = (b: number): string => `${(b / 1_048_576).toFixed(1)} MB`;

type Mem = { rss: number; heapUsed: number; external: number; arrayBuffers: number };

function snapshot(): Mem {
  const m = process.memoryUsage();
  return {
    rss: m.rss,
    heapUsed: m.heapUsed,
    external: m.external,
    arrayBuffers: m.arrayBuffers ?? 0,
  };
}

function sampler(): { stop: () => Mem } {
  const peak: Mem = { rss: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };
  const tick = () => {
    const m = snapshot();
    peak.rss = Math.max(peak.rss, m.rss);
    peak.heapUsed = Math.max(peak.heapUsed, m.heapUsed);
    peak.external = Math.max(peak.external, m.external);
    peak.arrayBuffers = Math.max(peak.arrayBuffers, m.arrayBuffers);
  };
  tick();
  const handle = setInterval(tick, 25);
  return {
    stop: () => {
      clearInterval(handle);
      tick();
      return peak;
    },
  };
}

let globalPeakRss = 0;

async function stage<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
  if (global.gc) global.gc();
  const before = snapshot();
  const s = sampler();
  const started = performance.now();
  const cpuStart = process.cpuUsage();
  const out = await fn();
  const peak = s.stop();
  const after = snapshot();
  const ms = performance.now() - started;
  const cpu = process.cpuUsage(cpuStart);
  globalPeakRss = Math.max(globalPeakRss, peak.rss);
  console.log(`\n── stage: ${name}  (${(ms / 1000).toFixed(1)} s)`);
  console.log(
    `     rss          ${mb(before.rss)} → ${mb(after.rss)}   (Δ ${mb(after.rss - before.rss)}, peak ${mb(peak.rss)})`,
  );
  console.log(
    `     arrayBuffers ${mb(before.arrayBuffers)} → ${mb(after.arrayBuffers)}   (Δ ${mb(after.arrayBuffers - before.arrayBuffers)}, peak ${mb(peak.arrayBuffers)})`,
  );
  console.log(
    `     heapUsed     ${mb(before.heapUsed)} → ${mb(after.heapUsed)}   (peak ${mb(peak.heapUsed)})`,
  );
  console.log(
    '[profile-stage] ' +
      JSON.stringify({
        name,
        wallMs: ms,
        cpuUserMs: cpu.user / 1000,
        cpuSystemMs: cpu.system / 1000,
        sampledPeakRssBytes: peak.rss,
      }),
  );
  return out;
}

async function main(): Promise<void> {
  const started = performance.now();
  const cpuStart = process.cpuUsage();
  const glbPath = process.argv[2];
  const mode = process.argv[3] === 'plain' ? 'plain' : 'instance';
  // 'buffer' (default): decompose the buffered path (holds the GLB in RAM).
  // 'file':   optimizeGlbFile (temp-file ingest) — A/B the base-buffer term.
  // 'stream': optimizeGlbFile streaming path — accumulates chunks in RAM.
  // 'sink':   streaming + onChunk sink (gzip + discard) — drops the accumulated
  //           output term, so peak should stay flat with scene size.
  const ARG4 = process.argv[4];
  const ingest =
    ARG4 === 'file' ? 'file' : ARG4 === 'stream' ? 'stream' : ARG4 === 'sink' ? 'sink' : 'buffer';
  if (!glbPath)
    throw new Error('usage: profile-stages <glbPath> [instance|plain] [buffer|file|stream|sink]');
  console.log(
    `[stages] ${glbPath} · mode=${mode} · ingest=${ingest} · heapLimit=${mb(v8.getHeapStatistics().heap_size_limit)}`,
  );
  if (!global.gc) console.log('[stages] (run with --expose-gc for cleaner per-stage deltas)');

  const opts = mode === 'instance' ? { instance: true, lod: true } : {};
  let result: OptimizeResult;
  let inputMb: number;

  if (ingest === 'file' || ingest === 'stream' || ingest === 'sink') {
    inputMb = statSync(glbPath).size / 1_048_576;
    let sunkChunks = 0;
    let sunkBytes = 0;
    const callOpts =
      ingest === 'sink'
        ? {
            ...opts,
            streaming: true as const,
            // Mirror the runner's sink (gzip) without a storage backend: gzip and
            // discard, so nothing is retained — this is what flattens peak RAM.
            onChunk: (_id: string, bytes: Uint8Array): void => {
              const z = gzipSync(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
                level: 9,
              });
              sunkChunks += 1;
              sunkBytes += z.byteLength;
            },
          }
        : ingest === 'stream'
          ? { ...opts, streaming: true as const }
          : opts;
    const label =
      ingest === 'sink'
        ? 'optimizeGlbFile (streaming + chunk sink)'
        : ingest === 'stream'
          ? 'optimizeGlbFile (streaming)'
          : 'optimizeGlbFile (temp-file ingest)';
    result = await stage(label, () => optimizeGlbFile(glbPath, callOpts));
    if (ingest === 'sink')
      console.log(
        `  (sink received ${sunkChunks} chunks, ${(sunkBytes / 1_048_576).toFixed(1)} MB gzipped — not retained)`,
      );
  } else {
    // Stage 1 — read the whole GLB into a buffer (what the old runner did).
    const glb = await stage(
      '1. read file → Uint8Array',
      () => new Uint8Array(readFileSync(glbPath)),
    );
    inputMb = glb.byteLength / 1_048_576;

    // Stage 2 — parse into a gltf-transform Document.
    const io = await createGlbReadIO();
    const doc = await stage('2. readBinary → Document', () => io.readBinary(glb));

    // Stage 3 — full optimize (collection + decimation + chunk build).
    result = await stage('3. optimizeDocument', () => optimizeDocument(doc, opts));
  }

  let chunkBytes = 0;
  for (const b of result.chunks.values()) chunkBytes += b.byteLength;

  console.log(`\n=== summary (input ${inputMb.toFixed(1)} MB) ===`);
  console.log(
    `  GLOBAL peak rss : ${mb(globalPeakRss)}   (${(globalPeakRss / 1_048_576 / inputMb).toFixed(1)}× input)`,
  );
  console.log(
    `  output          : ${result.chunks.size} chunks (${mb(chunkBytes)}), ${result.objects.length} objects`,
  );
  console.log('\n  Read the per-stage Δ arrayBuffers: it attributes the external-memory');
  console.log('  ceiling to (1) base GLB copy, (2) Document expansion, (3) collection —');
  console.log('  i.e. how much each streaming fix would buy.');
  const cpu = process.cpuUsage(cpuStart);
  console.log(
    '[profile-run] ' +
      JSON.stringify({
        node: process.version,
        mode,
        ingest,
        inputBytes: inputMb * 1_048_576,
        wallMs: performance.now() - started,
        cpuUserMs: cpu.user / 1000,
        cpuSystemMs: cpu.system / 1000,
        processPeakRssKiB: process.resourceUsage().maxRSS,
        chunks: result.chunks.size,
        objects: result.objects.length,
      }),
  );
}

main().catch((err) => {
  console.error('[stages] FAILED', err);
  process.exit(1);
});
