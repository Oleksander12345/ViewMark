import { spawn, spawnSync } from 'node:child_process';
import { access, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const apiPort = 24282;
const webPort = 24283;
const redisPort = 24281;
const api = `http://127.0.0.1:${apiPort}`;
const web = `http://localhost:${webPort}`;
const database = new URL(process.env.VIEWMARK_TEST_DATABASE_URL ?? 'about:blank');
if (
  database.protocol !== 'postgresql:' ||
  database.host !== '127.0.0.1:24280' ||
  database.pathname !== '/viewmark_ci' ||
  database.username !== 'viewmark_ci' ||
  database.search ||
  database.hash
) {
  throw new Error(
    'Set VIEWMARK_TEST_DATABASE_URL to the dedicated viewmark_ci database on loopback port 24280.',
  );
}
const chrome = process.env.VIEWMARK_CHROME_PATH;
if (!chrome) throw new Error('Set VIEWMARK_CHROME_PATH to a Chrome or Chromium executable.');
await access(chrome);
const packageManager = process.env.npm_execpath;
if (!packageManager) throw new Error('Use pnpm test:all to start the suite.');

const env = {
  ...process.env,
  CI: 'true',
  DATABASE_URL: database.href,
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: String(redisPort),
  REDIS_DB: '',
  REDIS_SENTINELS: '',
  REDIS_PASSWORD: '',
  REDIS_MODE: 'standalone',
  NEXT_TELEMETRY_DISABLED: '1',
  VITEST_MIN_THREADS: '1',
  VITEST_MAX_THREADS: '1',
  VITEST_MIN_FORKS: '1',
  VITEST_MAX_FORKS: '1',
};

async function run(label, executable, args, processEnv = env) {
  console.log(`\n=== ${label} ===`);
  await new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: root, env: processEnv, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) =>
      code === 0 ? resolve() : reject(new Error(`${label}: exit ${code ?? signal}`)),
    );
  });
}

function start(args, cwd, serviceEnv) {
  const child = spawn(process.execPath, args, { cwd, env: serviceEnv, stdio: 'inherit' });
  children.push(child);
  return child;
}

function assertFreePort(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (children.some((child) => child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(`A browser-test service exited before ${url} became ready`);
    }
    const response = await fetch(url, { signal: globalThis.AbortSignal.timeout(3000) }).catch(
      () => null,
    );
    if (response?.ok) return;
    await setTimeout(1000);
  }
  throw new Error(`Service did not become ready at ${url}`);
}

const children = [];
const browserOnly = process.argv.includes('--browser-only');
const storage = await mkdtemp(join(tmpdir(), 'viewmark-lab3-storage-'));
const serviceEnv = {
  Path: process.env.Path ?? process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  TMP: process.env.TMP,
  TEMP: process.env.TEMP,
  DATABASE_URL: env.DATABASE_URL,
  REDIS_HOST: env.REDIS_HOST,
  REDIS_PORT: env.REDIS_PORT,
  REDIS_DB: '13',
  STORAGE_PROVIDER: 'local',
  LOCAL_STORAGE_DIR: storage,
  LOCAL_STORAGE_PUBLIC_URL: web + '/files',
  LOCAL_STORAGE_UPLOAD_URL: web + '/api/local-upload',
  VIEWMARK_API_URL: api,
  CORS_ORIGIN: web,
  NEXT_TELEMETRY_DISABLED: '1',
};

try {
  await Promise.all([assertFreePort(apiPort), assertFreePort(webPort)]);
  start(
    [
      '-r',
      'ts-node/register/transpile-only',
      '-e',
      `require('reflect-metadata');
     const { NestFactory } = require('@nestjs/core');
     const { AppModule } = require('./src/app.module');
     const { useApiBodyParsers } = require('./src/common/body-parsers');
     (async () => {
       const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
       app.use(require('cookie-parser')());
       useApiBodyParsers(app);
       await app.listen(${apiPort}, '127.0.0.1');
     })().catch(error => { console.error(error); process.exit(1); });`,
    ],
    join(root, 'apps/api'),
    serviceEnv,
  );
  start(
    ['-r', 'ts-node/register/transpile-only', 'src/main.ts'],
    join(root, 'apps/worker'),
    serviceEnv,
  );
  await waitFor(api + '/readiness');
  start(
    [
      'node_modules/next/dist/bin/next',
      'dev',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(webPort),
    ],
    join(root, 'apps/web'),
    serviceEnv,
  );
  await waitFor(web + '/login');
  await run('Browser GLB review', 'python', [
    'scripts/lab3-browser.py',
    'docs/labs/02-prototype-db/process-id-fixture.glb',
  ]);
} finally {
  for (const child of children.reverse()) {
    if (!child.pid || child.exitCode !== null) continue;
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill();
    }
  }
}

if (!browserOnly) {
  const pnpm = (label, ...args) => run(label, process.execPath, [packageManager, ...args]);
  await pnpm('Repository tests', 'test:quality');
  const workspaceArgs = process.platform === 'win32' ? ['--pool=forks'] : [];
  await pnpm('Workspace tests', 'test:ci', ...workspaceArgs);
  await pnpm('Routing coverage', 'coverage:routing');
  await pnpm('HTTP and PostgreSQL', '--filter', '@viewmark/api', 'test:postgres');
  await run('Routing mutation tests', process.execPath, ['scripts/run-routing-mutation.mjs']);
}
