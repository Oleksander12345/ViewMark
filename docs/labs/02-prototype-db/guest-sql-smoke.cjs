const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp, readFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');

const source = path.resolve(process.argv[2]);
const fixturePath = path.resolve(process.argv[3]);
const databaseUrl = new URL(process.env.DATABASE_URL);
assert.equal(databaseUrl.protocol, 'postgresql:');
assert.equal(databaseUrl.host, '127.0.0.1:24180');
assert.equal(databaseUrl.pathname, '/viewmark_lab2_process');
assert.equal(databaseUrl.username, 'viewmark_lab2_process');

const apiPath = path.join(source, 'apps/api');
const apiRequire = createRequire(path.join(apiPath, 'package.json'));
apiRequire('ts-node').register({ transpileOnly: true, project: path.join(apiPath, 'tsconfig.json') });
apiRequire('reflect-metadata');

const { Module } = apiRequire('@nestjs/common');
const { NestFactory } = apiRequire('@nestjs/core');
const { LocalStorageAdapter } = apiRequire('@viewmark/storage');
const { PrismaService } = apiRequire('./src/modules/prisma/prisma.service');
const { AuthService } = apiRequire('./src/modules/auth/auth.service');
const { CurrentUserService } = apiRequire('./src/modules/auth/current-user.service');
const { CommentsService } = apiRequire('./src/modules/comments/comments.service');
const { ProjectsService } = apiRequire('./src/modules/projects/projects.service');
const { FilesService } = apiRequire('./src/modules/files/files.service');
const { ShareLinksService } = apiRequire('./src/modules/share-links/share-links.service');
const { ShareLinksController } = apiRequire('./src/modules/share-links/share-links.controller');

const db = new PrismaService({ log: [{ emit: 'event', level: 'query' }] });
const runId = randomUUID();
const sizes = [1, 10, 100];
let statements;
let app;
db.$on('query', ({ query }) => {
  if (!statements) return;
  const relation = /\bFROM\s+(?:"[^"]+"\.)?"([^"]+)"/i.exec(query)?.[1] ?? 'other';
  statements.push(relation);
});

function versionData(projectId, version) {
  return {
    projectId, version, sourceFormat: 'GLB', status: 'READY',
    originalKey: 'fixture.glb', originalFileName: 'fixture.glb', originalSize: 544,
  };
}

async function seed(workspaceId, count) {
  const project = await db.project.create({ data: { workspaceId, name: 'Guest SQL fixture ' + count } });
  const shown = await db.modelVersion.create({ data: versionData(project.id, 1) });
  const hidden = await db.modelVersion.create({ data: versionData(project.id, 2) });
  await db.project.update({ where: { id: project.id }, data: { activeModelVersionId: shown.id } });
  const issues = Array.from({ length: count }, (_, index) => ({
    id: runId + '-' + count + '-issue-' + index,
    modelVersionId: shown.id,
    type: 'scene.geometry.below-floor',
    severity: 'WARNING',
    title: 'Fixture issue',
    description: 'Synthetic issue',
    positionJson: { x: index, y: 0, z: 0 },
    createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, index)),
  }));
  await db.sceneIssue.createMany({
    data: [
      ...issues,
      { ...issues[0], id: issues[0].id + '-closed', status: 'RESOLVED' },
      { ...issues[0], id: issues[0].id + '-other', modelVersionId: hidden.id },
      { ...issues[0], id: issues[0].id + '-summary', type: 'ai.summary' },
    ],
  });
  const comments = issues.map(({ id }, index) => ({
    id: id + '-comment', modelVersionId: shown.id, body: 'Fixture comment',
    positionX: index, positionY: 0, positionZ: 0,
  }));
  await db.comment.createMany({ data: comments });
  await db.commentReply.createMany({
    data: comments.map(({ id }) => ({ commentId: id, body: 'Fixture reply' })),
  });
  const links = {};
  for (const [name, settings] of Object.entries({
    disabled: { allowComments: false },
    enabled: { allowComments: true },
    expired: { expiresAt: new Date('2020-01-01') },
    revoked: { revokedAt: new Date() },
  })) {
    const created = await db.shareLink.create({
      data: { ...settings, projectId: project.id, shareId: runId + '-' + count + '-' + name },
    });
    links[name] = created.shareId;
  }
  return { links, count, versionId: shown.id, expected: issues.reverse() };
}

async function measure(base, route, expectedStatus, read = (response) => response.json()) {
  statements = [];
  try {
    const response = await fetch(base + route, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, expectedStatus);
    const body = await read(response);
    return { body, sql: statements.length, relation_sequence: statements };
  } finally {
    statements = undefined;
  }
}

function assertIssues(actual, expected) {
  assert.deepEqual(
    actual.map(({ id, position }) => ({ id, position })),
    expected.map(({ id, positionJson }) => ({ id, position: positionJson })),
  );
}

async function run() {
  const fixture = await readFile(fixturePath);
  assert.equal(fixture.length, 544);
  const storage = new LocalStorageAdapter({
    baseDir: await mkdtemp(path.join(tmpdir(), 'viewmark-guest-sql-')),
    publicBaseUrl: 'http://127.0.0.1/files',
  });
  await storage.put({ key: 'fixture.glb', body: fixture });
  const service = new ShareLinksService(
    db, new ProjectsService(db), new CommentsService(db), new FilesService(storage),
  );
  class GuestSqlModule {}
  Module({
    controllers: [ShareLinksController],
    providers: [
      { provide: ShareLinksService, useValue: service },
      { provide: AuthService, useValue: new AuthService(db) },
      { provide: CurrentUserService, useValue: { resolve: () => { throw new Error('Unexpected auth'); } } },
    ],
  })(GuestSqlModule);
  const cluster = await db.$queryRawUnsafe('SHOW data_directory');
  assert.match(cluster[0].data_directory.replaceAll('\\', '/'), /\/\.tmp\/lab2-process-postgres\/data$/i);
  const workspace = await db.workspace.create({ data: { name: 'Guest SQL fixture', slug: runId } });
  const samples = [];
  for (const size of sizes) samples.push(await seed(workspace.id, size));

  app = await NestFactory.create(GuestSqlModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const results = [];
  for (const { links, count, versionId, expected } of samples) {
    for (const name of ['disabled', 'enabled']) {
      const link = '/share-links/' + links[name];
      const resolve = await measure(base, link, 200);
      assert.equal(resolve.body.modelVersion.id, versionId);
      assert.equal(resolve.body.issueCount, count);
      assert.equal(resolve.body.comments.length, name === 'enabled' ? count : 0);
      assert.ok(resolve.body.comments.every(({ replies }) => replies.length === 1));
      assertIssues(resolve.body.issues, expected.slice(0, 50));
      results.push({ issues: count, comments: name, route: 'resolve', sql: resolve.sql, relation_sequence: resolve.relation_sequence });
      for (let page = 1; page <= Math.ceil(count / 50); page++) {
        const paginated = await measure(base, link + '/issues?pageSize=50&page=' + page, 200);
        assert.equal(paginated.body.total, count);
        assertIssues(paginated.body.issues, expected.slice((page - 1) * 50, page * 50));
        results.push({ issues: count, comments: name, route: 'issues.page.' + page, sql: paginated.sql, relation_sequence: paginated.relation_sequence });
      }
    }
  }
  const { links, versionId } = samples[0];
  const failures = [];
  for (const [name, status] of [['expired', 403], ['revoked', 404]]) {
    for (const suffix of ['', '/issues', '/assets/' + versionId + '/model.glb']) {
      const result = await measure(base, '/share-links/' + links[name] + suffix, status);
      failures.push({ case: name, route: suffix.startsWith('/assets') ? 'asset' : suffix.slice(1) || 'resolve', status, sql: result.sql });
    }
  }
  const asset = await measure(
    base, '/share-links/' + links.disabled + '/assets/' + versionId + '/model.glb', 200,
    async (response) => Buffer.from(await response.arrayBuffer()),
  );
  assert.deepEqual(asset.body, fixture);
  for (const comments of ['disabled', 'enabled']) {
    for (const route of ['resolve', 'issues.page.1']) {
      const counts = results.filter((row) => row.comments === comments && row.route === route)
        .map((row) => row.sql);
      assert.equal(new Set(counts).size, 1, 'Query count varies with fixture size: ' + comments + ' ' + route);
    }
  }
  console.log(JSON.stringify({
    postgres: 'isolated PostgreSQL',
    accounting: 'Prisma query events during one actual public HTTP request; serial requests, seed excluded',
    results, failures, asset: { status: 200, sql: asset.sql, bytes: asset.body.length },
  }, null, 2));
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await app?.close();
  await db.$disconnect();
});
