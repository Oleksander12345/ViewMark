import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { processingActorId } from '@viewmark/db';
import { processingLog } from '@viewmark/observability';
import { LocalStorageAdapter } from '@viewmark/storage';
import cookieParser from 'cookie-parser';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { useApiBodyParsers } from '../src/common/body-parsers';
import { observeHttp } from '../src/common/observability';
import { AuthController } from '../src/modules/auth/auth.controller';
import { AuthGuard } from '../src/modules/auth/auth.guard';
import { AuthService, SESSION_COOKIE_NAME } from '../src/modules/auth/auth.service';
import { CurrentUserService } from '../src/modules/auth/current-user.service';
import { WorkspaceAccessService } from '../src/modules/auth/workspace-access.service';
import { ConversionReportController } from '../src/modules/model-versions/conversion-report.controller';
import { ConversionReportService } from '../src/modules/model-versions/conversion-report.service';
import { SceneAnalysisController } from '../src/modules/model-versions/scene-analysis.controller';
import { SceneAnalysisService } from '../src/modules/model-versions/scene-analysis.service';
import { WorkspacesController } from '../src/modules/workspaces/workspaces.controller';
import { WorkspacesService } from '../src/modules/workspaces/workspaces.service';
import { FilesService } from '../src/modules/files/files.service';
import { UploadVersionsRepository } from '../src/modules/model-versions/upload-versions.repository';
import { LocalUploadController } from '../src/modules/model-versions/local-upload.controller';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { STORAGE } from '../src/modules/storage/storage.module';

const key = 'model.gltf';
const webOrigin = 'http://localhost:3000';
const allowedOrigins = [webOrigin];
const cookieFor = (id: string) => SESSION_COOKIE_NAME + '=' + id;
const hash = (id: string) => createHash('sha256').update(id).digest('hex');

function session(id: string, workspaceId: string, expiresAt = new Date(Date.now() + 60_000)) {
  const workspace = { id: workspaceId, name: workspaceId, slug: workspaceId };
  return {
    id,
    expiresAt,
    lastSeenAt: new Date(),
    user: {
      id,
      email: id + '@example.invalid',
      name: null,
      createdAt: new Date(0),
      memberships: [{ workspaceId, workspace, role: 'OWNER' }],
    },
  };
}

const sessions = new Map<string, ReturnType<typeof session>>();
const db = {
  userSession: {
    findUnique: vi.fn(({ where }: { where: { tokenHash: string } }) =>
      [...sessions.values()].find(({ id }) => hash(id) === where.tokenHash),
    ),
    delete: vi.fn(async ({ where }: { where: { id: string } }) => sessions.delete(where.id)),
    deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => ({
      count: Number(sessions.delete(where.id)),
    })),
  },
  user: {
    findUniqueOrThrow: vi.fn(
      ({ where }: { where: { id: string } }) => sessions.get(where.id)?.user,
    ),
  },
  workspaceMember: {
    findUnique: vi.fn(({ where }: { where: { workspaceId_userId: { userId: string } } }) =>
      where.workspaceId_userId.userId === 'owner' ? { role: 'OWNER' } : null,
    ),
    findMany: vi.fn(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      processingLog('test.workspace.query', {});
      return [{ workspace: { id: 'space', name: 'Team', slug: 'team' }, role: 'OWNER' }];
    }),
  },
  modelVersion: {
    findUnique: vi.fn(
      ({
        where: { id },
        select,
      }: {
        where: { id: string };
        select?: { projectId?: boolean; metadata?: boolean };
      }) => {
        if (id !== 'pending-model') return null;
        if (select?.projectId)
          return { projectId: 'project', project: { workspaceId: 'owner-workspace' } };
        if (select?.metadata) return { metadata: {} };
        return {
          id,
          sourceFormat: 'GLB',
          status: 'UPLOADING',
          originalFileName: key,
          originalSize: 4,
          errorMessage: null,
          processingJobs: [],
        };
      },
    ),
    findFirst: vi.fn(
      ({
        where,
      }: {
        where: { originalKey: string; status: string; project?: { workspaceId: string } };
      }) =>
        where.originalKey === key &&
        where.status === 'UPLOADING' &&
        (where.project === undefined || where.project.workspaceId === 'owner-workspace')
          ? { id: 'pending-model', originalSize: 4 }
          : null,
    ),
  },
};

// Vitest omits emitted constructor metadata. These are the production DI tokens.
Reflect.defineMetadata('design:paramtypes', [AuthService], AuthGuard);
Reflect.defineMetadata('design:paramtypes', [AuthService, AuthGuard], AuthController);
Reflect.defineMetadata(
  'design:paramtypes',
  [Object, UploadVersionsRepository, AuthGuard],
  LocalUploadController,
);
Reflect.defineMetadata(
  'design:paramtypes',
  [PrismaService, FilesService],
  UploadVersionsRepository,
);

for (const [target, tokens] of [
  [CurrentUserService, [Object, AuthService, PrismaService]],
  [WorkspaceAccessService, [PrismaService]],
  [WorkspacesController, [WorkspacesService, CurrentUserService]],
  [WorkspacesService, [PrismaService]],
  [
    ConversionReportController,
    [ConversionReportService, CurrentUserService, WorkspaceAccessService],
  ],
  [ConversionReportService, [PrismaService]],
  [SceneAnalysisController, [SceneAnalysisService, CurrentUserService, WorkspaceAccessService]],
  [SceneAnalysisService, [PrismaService]],
] as const)
  Reflect.defineMetadata('design:paramtypes', tokens, target);

let app: NestExpressApplication;
let baseUrl: string;
let storage: LocalStorageAdapter;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'viewmark-upload-'));
  storage = new LocalStorageAdapter({ baseDir: directory, publicBaseUrl: webOrigin });

  @Module({
    controllers: [
      AuthController,
      LocalUploadController,
      WorkspacesController,
      ConversionReportController,
      SceneAnalysisController,
    ],
    providers: [
      AuthGuard,
      CurrentUserService,
      WorkspaceAccessService,
      WorkspacesService,
      ConversionReportService,
      SceneAnalysisService,
      { provide: AuthService, useValue: new AuthService(db as unknown as PrismaService) },
      { provide: PrismaService, useValue: db },
      { provide: FilesService, useValue: {} },
      UploadVersionsRepository,
      { provide: STORAGE, useValue: storage },
    ],
  })
  class HttpModule {}

  app = await NestFactory.create<NestExpressApplication>(HttpModule, {
    bodyParser: false,
    logger: false,
  });
  app.use(observeHttp);
  app.use(cookieParser());
  app.enableCors({ origin: allowedOrigins, credentials: true });
  useApiBodyParsers(app);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});

beforeEach(() => {
  vi.clearAllMocks();
  sessions.clear();
  sessions.set('owner', session('owner', 'owner-workspace'));
  sessions.set('other', session('other', 'other-workspace'));
  sessions.set('expired', session('expired', 'owner-workspace', new Date(0)));
});

afterEach(async () => {
  await storage.delete(key);
});

afterAll(async () => {
  await app?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

function logout(id?: string) {
  return fetch(baseUrl + '/auth/logout', {
    method: 'POST',
    headers: id ? { cookie: cookieFor(id) } : {},
  });
}

function me(id: string) {
  return fetch(baseUrl + '/auth/me', { headers: { cookie: cookieFor(id) } });
}

function put(body: string, id?: string, uploadKey = key) {
  return fetch(baseUrl + '/local-upload/' + uploadKey, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      ...(id ? { cookie: cookieFor(id) } : {}),
    },
    body,
  });
}

function putChunked(...chunks: string[]): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = request(
      baseUrl + '/local-upload/' + key,
      { method: 'PUT', headers: { cookie: cookieFor('owner'), 'transfer-encoding': 'chunked' } },
      (response) => {
        response.resume();
        response.once('end', () => resolve(response.statusCode));
        response.once('error', reject);
      },
    );
    req.once('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

describe('logout', () => {
  it('revokes only the presented session, including when two tabs log out together', async () => {
    expect((await me('owner')).status).toBe(200);
    const logouts = await Promise.all([logout('owner'), logout('owner')]);
    for (const response of logouts) {
      expect(response.status).toBe(204);
      expect(response.headers.get('set-cookie')).toContain(SESSION_COOKIE_NAME + '=;');
    }
    expect((await me('owner')).status).toBe(401);
    expect((await me('other')).status).toBe(200);
  });

  it.each([undefined, 'expired', 'unknown'])(
    'clears an absent or invalid session (%s)',
    async (id) => {
      const response = await logout(id);
      expect(response.status).toBe(204);
      expect(response.headers.get('set-cookie')).toContain(SESSION_COOKIE_NAME + '=;');
      expect(db.userSession.deleteMany).not.toHaveBeenCalled();
    },
  );

  it('reports a failed revocation without clearing the browser cookie', async () => {
    db.userSession.deleteMany.mockRejectedValueOnce(new Error('database unavailable'));
    const response = await logout('owner');
    expect(response.status).toBe(500);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});

describe('local upload', () => {
  it('rejects anonymous, expired, and foreign-workspace sessions and unknown reservations', async () => {
    expect((await put('1234')).status).toBe(401);
    expect((await put('1234', 'expired')).status).toBe(401);
    expect(db.modelVersion.findFirst).not.toHaveBeenCalled();
    expect((await put('1234', 'other')).status).toBe(403);
    expect((await put('1234', 'owner', 'unknown.gltf')).status).toBe(403);
    expect(await readdir(directory)).toEqual([]);
  });

  it('allows a short PUT and a full retry, streaming JSON bytes without parsing them', async () => {
    const partial = await put('{"', 'owner');
    expect(partial.status).toBe(200);
    expect(await partial.json()).toEqual({ ok: true, key, size: 2 });
    const complete = await put('{"a"', 'owner');
    expect(complete.status).toBe(200);
    expect(await complete.json()).toEqual({ ok: true, key, size: 4 });
    expect((await storage.getRange(key, 0, 4)).toString()).toBe('{"a"');
  });

  it('rejects an oversize Content-Length and enforces the actual limit on chunked uploads', async () => {
    expect((await put('12345', 'owner')).status).toBe(413);
    expect(await putChunked('1234', '5')).toBe(413);
    expect(await readdir(directory)).toEqual([]);
    expect(await putChunked('12', '34')).toBe(200);
    expect(await putChunked('5678', '9')).toBe(413);
    expect(await readdir(directory)).toEqual([key]);
    expect((await storage.getRange(key, 0, 4)).toString()).toBe('1234');
  });

  it('allows credentialed cross-origin preflight from the web origin', async () => {
    const response = await fetch(baseUrl + '/local-upload/' + key, {
      method: 'OPTIONS',
      headers: { origin: webOrigin, 'access-control-request-method': 'PUT' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(webOrigin);
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.headers.get('access-control-allow-methods')).toContain('PUT');
  });
});

// Opt-in browser check. The web origin serves the actual upload client with
// in-memory init/complete responses. The PUT crosses origins into real Nest.
if (process.env.VIEWMARK_CHROME_PATH) {
  it('sends the cookie across localhost ports only for the credentialed instruction', async () => {
    const chromePath = process.env.VIEWMARK_CHROME_PATH!;
    const { spawn } = await import('node:child_process');
    const { once } = await import('node:events');
    const { readFile } = await import('node:fs/promises');
    const { createServer } = await import('node:http');
    const { transpileModule, ModuleKind, ScriptTarget } = await import('typescript');
    const source = await readFile('../web/src/lib/api.ts', 'utf8');
    const client = transpileModule(source, {
      compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
    }).outputText;
    const profile = await mkdtemp(join(tmpdir(), 'viewmark-chrome-'));
    const upload = await storage.getSignedUploadUrl({ key });
    upload.url = new URL(new URL(upload.url).pathname, baseUrl).href;
    let initCalls = 0;
    let completeCalls = 0;
    let report!: (outcome: string) => void;
    const result = new Promise<string>((resolve) => (report = resolve));
    const web = createServer((req, res) => {
      if (req.url === '/') {
        res.setHeader('content-type', 'text/html');
        res.setHeader('set-cookie', cookieFor('owner') + '; Path=/; HttpOnly; SameSite=Lax');
        res.end(
          '<!doctype html><title>ViewMark upload fixture</title><script src="/client.js"></script>',
        );
      } else if (req.url === '/client.js') {
        res.setHeader('content-type', 'application/javascript');
        res.end(
          'const exports = {}; const process = { env: {} };\n' +
            client +
            `\n(async () => {
            const file = new File(['data'], 'model.gltf', { type: 'application/json' });
            await exports.api.uploadModelVersionDirect('fixture', file);
            try {
              await exports.api.uploadModelVersionDirect('fixture', file);
            } catch (error) {
              if (error.message.includes('Upload failed: 401')) {
                await fetch('/result?status=pass');
                return;
              }
            }
            await fetch('/result?status=unexpected');
          })().catch(() => fetch('/result?status=client-error'));`,
        );
      } else if (req.url?.endsWith('/init')) {
        initCalls += 1;
        const instruction = initCalls === 1 ? upload : { ...upload, credentials: undefined };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ modelVersion: { id: 'fixture-version' }, upload: instruction }));
      } else if (req.url?.endsWith('/complete')) {
        completeCalls += 1;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id: 'fixture-version', status: 'QUEUED' }));
      } else if (req.url?.startsWith('/result?')) {
        res.end();
        report(req.url);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    web.listen(0, '127.0.0.1');
    await once(web, 'listening');
    const address = web.address();
    if (!address || typeof address === 'string') throw new Error('Missing browser fixture port');
    const origin = 'http://127.0.0.1:' + address.port;
    allowedOrigins.push(origin);
    const chrome = spawn(
      chromePath,
      [
        '--headless',
        '--disable-background-networking',
        '--disable-component-update',
        '--no-first-run',
        '--no-default-browser-check',
        '--user-data-dir=' + profile,
        origin,
      ],
      { stdio: 'ignore', windowsHide: true },
    );
    const closed = once(chrome, 'close');
    let timer: NodeJS.Timeout | undefined;
    try {
      const outcome = await Promise.race([
        result,
        closed.then(([code]) => 'Chrome exited: ' + String(code)),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('Chrome fixture timed out'), 10_000);
        }),
      ]);
      expect(outcome).toBe('/result?status=pass');
      expect(initCalls).toBe(2);
      expect(completeCalls).toBe(1);
      expect((await storage.getRange(key, 0, 4)).toString()).toBe('data');
    } finally {
      clearTimeout(timer);
      if (chrome.exitCode === null) chrome.kill();
      await closed.catch(() => {});
      web.closeAllConnections();
      await new Promise<void>((resolve) => web.close(() => resolve()));
      allowedOrigins.pop();
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 15_000);
}

describe('dashboard read endpoints', () => {
  const requests = (path: string, id?: string) =>
    fetch(baseUrl + path, { headers: id ? { cookie: cookieFor(id) } : {} });

  it('preserves the conversion report and scene analysis response bodies', async () => {
    const [report, scene] = await Promise.all([
      requests('/model-versions/pending-model/conversion-report', 'owner'),
      requests('/model-versions/pending-model/scene-analysis', 'owner'),
    ]);
    expect(report.status).toBe(200);
    expect(await report.json()).toEqual({
      modelVersionId: 'pending-model',
      sourceFormat: 'GLB',
      status: 'UPLOADING',
      conversionProvider: null,
      conversionStartedAt: null,
      conversionFinishedAt: null,
      durationMs: null,
      originalFileName: key,
      originalSize: 4,
      errorMessage: null,
      hasLogs: false,
      logsKey: null,
      job: null,
      attempt: null,
    });
    expect(scene.status).toBe(200);
    expect(await scene.json()).toEqual({
      modelVersionId: 'pending-model',
      available: false,
      sceneAnalysis: null,
      error: null,
      aiSummaryError: null,
      scenePackage: null,
    });
  });

  it.each(['conversion-report', 'scene-analysis'])(
    'preserves 401, 403 and 404 for %s',
    async (route) => {
      expect((await requests('/model-versions/pending-model/' + route)).status).toBe(401);
      expect(db.modelVersion.findUnique).not.toHaveBeenCalled();
      expect((await requests('/model-versions/pending-model/' + route, 'other')).status).toBe(403);
      expect(db.modelVersion.findUnique).toHaveBeenCalledTimes(1);
      const missing = await requests('/model-versions/missing/' + route, 'owner');
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ message: 'Model version not found' });
    },
  );

  it('preserves workspace membership responses and correlates isolated concurrent requests', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const responses = await Promise.all([
        requests('/workspaces', 'owner'),
        requests('/workspaces', 'other'),
        requests('/workspaces'),
      ]);
      expect(responses.map((response) => response.status)).toEqual([200, 200, 401]);
      expect(await responses[0].json()).toEqual([
        { id: 'space', name: 'Team', slug: 'team', role: 'OWNER' },
      ]);
      expect(db.workspaceMember.findMany).toHaveBeenCalledWith({
        where: { userId: 'owner' },
        orderBy: { createdAt: 'asc' },
        include: { workspace: true },
      });
      const logs = output.mock.calls.map(([line]) => JSON.parse(String(line)));
      const completed = logs.filter(({ event }) => event === 'http.completed');
      const queries = logs.filter(({ event }) => event === 'test.workspace.query');
      expect(completed.map((row) => row['http.response.status_code']).sort()).toEqual([
        200, 200, 401,
      ]);
      expect(new Set(completed.map(({ process_id }) => process_id)).size).toBe(3);
      expect(queries.map(({ actor_id }) => actor_id).sort()).toEqual(
        ['owner', 'other'].map(processingActorId).sort(),
      );
      for (const { process_id, actor_id } of queries) {
        expect(completed).toContainEqual(
          expect.objectContaining({
            process_id,
            actor_id,
            'http.response.status_code': 200,
          }),
        );
      }
      expect(completed.find((row) => row['http.response.status_code'] === 401)).not.toHaveProperty(
        'actor_id',
      );
    } finally {
      output.mockRestore();
    }
  });
});
