const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, readFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');

const source = resolve(process.argv[2]);
const fixture = resolve(process.argv[3]);
const baseUrl = 'http://127.0.0.1:24182';
const databaseUrl = new URL(process.env.DATABASE_URL);
assert.equal(databaseUrl.protocol, 'postgresql:');
assert.equal(databaseUrl.hostname, '127.0.0.1');
assert.equal(databaseUrl.pathname, '/viewmark_lab2_process');
assert.equal(databaseUrl.port, '24180');
assert.equal(process.env.REDIS_HOST, '127.0.0.1');
assert.equal(process.env.REDIS_PORT, '24181');

const dbRequire = createRequire(join(source, 'packages/db/package.json'));
const { PrismaClient } = dbRequire('@prisma/client');
const db = new PrismaClient();
const logs = [];
const children = [];

function start(service, cwd, args, env) {
  const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', ...args], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push(child);
  const errors = [];
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => {
      try {
        const event = JSON.parse(line);
        if (event.process_id) logs.push({ service, ...event });
      } catch {
        if (stream === child.stderr) errors.push(line);
      }
    });
  }
  child.on('error', (error) => errors.push(error.message));
  return { child, errors };
}

async function until(check, label) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const value = await check();
    if (value) return value;
    await wait(250);
  }
  throw new Error(label + ' timed out');
}

async function run() {
  const storage = await mkdtemp(join(tmpdir(), 'viewmark-lab2-process-'));
  const env = {
    SystemRoot: process.env.SystemRoot,
    Path: process.env.Path,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    DATABASE_URL: databaseUrl.href,
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: '24181',
    REDIS_DB: '13',
    NODE_ENV: 'test',
    STORAGE_PROVIDER: 'local',
    LOCAL_STORAGE_DIR: storage,
    LOCAL_STORAGE_PUBLIC_URL: baseUrl + '/files',
    VIEWMARK_OTLP_ENDPOINT: '',
    VIEWMARK_METRICS_ENABLED: '0',
    PRISMA_LOG: 'false',
  };
  const api = start('api', join(source, 'apps/api'), [
    '-e',
    `require('reflect-metadata');
    const { NestFactory } = require('@nestjs/core');
    const { AppModule } = require('./src/app.module');
    const { useApiBodyParsers } = require('./src/common/body-parsers');
    (async () => {
      const app = await NestFactory.create(AppModule, { bodyParser: false, logger: false });
      app.use(require('cookie-parser')());
      useApiBodyParsers(app);
      await app.listen(24182, '127.0.0.1');
    })().catch((error) => { console.error(error); process.exitCode = 1; });`,
  ], env);
  const worker = start('worker', join(source, 'apps/worker'), ['src/main.ts'], env);

  await until(async () => {
    for (const service of [api, worker]) {
      if (service.child.exitCode !== null) {
        throw new Error('Application process exited before readiness: ' + service.errors[0]);
      }
    }
    return fetch(baseUrl + '/readiness', { signal: AbortSignal.timeout(1000) })
      .then((response) => response.ok)
      .catch(() => false);
  }, 'API readiness');

  const response = await fetch(baseUrl + '/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: randomUUID() + '@example.invalid',
      password: randomUUID() + '-lab2-test',
    }),
  });
  assert.equal(response.status, 201);
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
  assert.ok(cookie);
  await response.body?.cancel();

  async function json(route, body) {
    const reply = await fetch(baseUrl + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    assert.ok(reply.ok, `${reply.status} ${route.split('/').at(-1)}`);
    return reply.json();
  }

  const project = await json('/projects', { name: 'Lab 2 synthetic process correlation' });
  const route = '/projects/' + project.id + '/model-versions';
  const data = await readFile(fixture);
  assert.equal(data.subarray(0, 4).toString('ascii'), 'glTF', 'Expected a binary GLB fixture');
  const init = await json(route + '/init', {
    fileName: 'sample.glb',
    size: data.length,
    contentType: 'model/gltf-binary',
  });
  const upload = init.upload;
  assert.equal(new URL(upload.url).origin, baseUrl);
  const put = await fetch(upload.url, {
    method: upload.method,
    headers: { ...upload.headers, cookie },
    body: data,
  });
  assert.ok(put.ok, 'PUT did not succeed');
  await put.body?.cancel();
  const versionId = init.modelVersion.id;
  await json(route + '/' + versionId + '/complete', {});

  const expectedProcessId = createHash('sha256')
    .update('model-processing\0')
    .update(versionId)
    .digest('hex');
  const completed = await until(() => {
    if (worker.child.exitCode !== null) {
      throw new Error('Worker exited before completion: ' + worker.errors[0]);
    }
    return logs.find((entry) =>
      entry.process_id === expectedProcessId && entry.event === 'worker.job.finished');
  }, 'worker completion');
  assert.equal(completed.outcome, 'READY');
  const processId = completed.process_id;
  const actorId = completed.actor_id;
  assert.match(processId, /^[a-f0-9]{64}$/);
  assert.match(actorId, /^[a-f0-9]{64}$/);
  const events = logs.filter((entry) => entry.process_id === processId);
  assert.ok(events.every((entry) => entry.actor_id === actorId));
  assert.ok(events.some((entry) => entry.service === 'api' && entry.event === 'api.processing.accepted'));
  for (const [service, lifecycle] of [['api', 'queued'], ['worker', 'ready']]) {
    assert.ok(events.some((entry) => entry.service === service &&
      entry.event === 'db.processing_event.create' && entry.lifecycle_event === lifecycle &&
      entry.outcome === 'success'));
  }
  const rows = await db.processingJobEvent.findMany({
    where: { modelVersionId: versionId, eventType: { in: ['queued', 'ready'] } },
    select: { eventType: true, status: true, metadata: true },
    orderBy: { createdAt: 'asc' },
  });
  assert.deepEqual(rows.map((row) => [row.eventType, row.status]), [['queued', 'QUEUED'], ['ready', 'READY']]);
  assert.ok(rows.every((row) => row.metadata?.process_id === processId && row.metadata?.actor_id === actorId));

  console.log(JSON.stringify({
    transport: 'Redis/BullMQ',
    process_id: processId,
    actor_id: actorId,
    fixture_bytes: data.length,
    worker_outcome: completed.outcome,
    events: events.map(({ service, event, lifecycle_event, outcome, process_id, ts }) => ({
      service, event, lifecycle_event, outcome, process_id, ts,
    })),
    postgres: rows.map(({ eventType, status }) => ({ eventType, status, process_and_actor_match: true })),
  }, null, 2));
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(async () => {
  for (const child of children) child.kill();
  await db.$disconnect();
});
