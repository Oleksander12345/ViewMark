import { performance } from 'node:perf_hooks';
import { WritableStream } from 'node:stream/web';

const [baseUrl, route = '/readiness', count = '100', parallel = '4', acceptEncoding] =
  process.argv.slice(2);
if (!baseUrl) {
  throw new Error(
    'Usage: node scripts/load-http.mjs <loopback API URL> [/route] [requests] [concurrency] [identity|gzip]',
  );
}
if (acceptEncoding !== undefined && !['identity', 'gzip'].includes(acceptEncoding)) {
  throw new Error('Use identity or gzip for the optional Accept-Encoding override');
}
const base = new URL(baseUrl);
if (
  !['http:', 'https:'].includes(base.protocol) ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) ||
  base.username ||
  base.password ||
  base.search ||
  base.hash
) {
  throw new Error('Use a loopback HTTP endpoint for the isolated load run');
}
const root = new URL(base.pathname.replace(/\/?$/, '/'), base.origin);
const endpoint = new URL(route.replace(/^\//, ''), root);
if (
  endpoint.origin !== root.origin ||
  !endpoint.pathname.startsWith(root.pathname) ||
  endpoint.username ||
  endpoint.password ||
  endpoint.search ||
  endpoint.hash
) {
  throw new Error('Use a relative API route without credentials or query data');
}

const requests = Number(count);
const concurrency = Number(parallel);
if (
  !Number.isInteger(requests) ||
  requests < 1 ||
  requests > 10_000 ||
  !Number.isInteger(concurrency) ||
  concurrency < 1 ||
  concurrency > Math.min(requests, 32)
) {
  throw new Error('Use 1–10,000 requests and concurrency 1–32');
}

async function get(url) {
  return fetch(url, {
    ...(acceptEncoding ? { headers: { 'Accept-Encoding': acceptEncoding } } : {}),
    redirect: 'error',
    signal: globalThis.AbortSignal.timeout(5_000),
  });
}
async function version() {
  const response = await get(new URL('version', root));
  if (!response.ok) throw new Error('Version endpoint returned HTTP ' + response.status);
  const { sha } = await response.json();
  if (sha !== null && (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha))) {
    throw new Error('Invalid response from the version endpoint');
  }
  return sha;
}

const sha = await version();
const durations = [];
const failures = {};
let next = 0;
const started = performance.now();
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next++ < requests) {
      const begin = performance.now();
      let failure;
      try {
        const response = await get(endpoint);
        await response.body?.pipeTo(new WritableStream());
        if (response.ok) durations.push(performance.now() - begin);
        else failure = 'HTTP ' + response.status;
      } catch {
        failure = 'network or timeout';
      }
      if (failure) failures[failure] = (failures[failure] ?? 0) + 1;
    }
  }),
);
const elapsedMs = performance.now() - started;
if ((await version()) !== sha) throw new Error('API version changed during the load run');
durations.sort((a, b) => a - b);
const percentile = (p) => durations[Math.ceil(durations.length * p) - 1] ?? null;
console.log(
  JSON.stringify(
    {
      sha,
      node: process.version,
      endpoint: endpoint.href,
      requests,
      concurrency,
      elapsedMs,
      successes: durations.length,
      failures,
      latencyMs: {
        min: durations[0] ?? null,
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
        max: percentile(1),
      },
    },
    null,
    2,
  ),
);
if (durations.length !== requests) process.exitCode = 1;
