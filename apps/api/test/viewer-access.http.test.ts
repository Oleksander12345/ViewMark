import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthGuard } from '../src/modules/auth/auth.guard';
import { AuthService, SESSION_COOKIE_NAME } from '../src/modules/auth/auth.service';
import { CurrentUserService } from '../src/modules/auth/current-user.service';
import { WorkspaceAccessService } from '../src/modules/auth/workspace-access.service';
import { CommentsController } from '../src/modules/comments/comments.controller';
import { CommentsService } from '../src/modules/comments/comments.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { PreviewController } from '../src/modules/share-links/preview.controller';
import { ShareLinksController } from '../src/modules/share-links/share-links.controller';
import { ShareLinksService } from '../src/modules/share-links/share-links.service';
import type { ViewerAssetStorage } from '@viewmark/viewer-assets';

const model = {
  id: 'scene-v2',
  projectId: 'project',
  status: 'READY',
  version: 2,
  sourceFormat: 'GLB',
  originalKey: null,
  processedKey: 'projects/project/versions/scene-v2/processed.glb',
  metadata: {
    viewerGzipSource: null as string | null,
    viewerAsset: {
      type: 'viewmark-scene-package',
      version: 1,
      manifestKey: 'projects/project/versions/scene-v2/scene/manifest.json',
    },
  },
};
const project = {
  id: 'project',
  workspaceId: 'owner-workspace',
  name: 'Demo scene',
  description: null,
  activeModelVersionId: model.id,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};
const share = {
  shareId: 'review',
  allowComments: true,
  revokedAt: null as Date | null,
  expiresAt: null as Date | null,
  project: { ...project, activeModelVersion: model },
};
const existingComment = {
  id: 'comment',
  modelVersionId: model.id,
  authorUserId: 'internal-user',
  body: 'Move the light',
  createdAt: new Date(0),
  updatedAt: new Date(0),
  replies: [
    { id: 'reply', authorUserId: 'internal-user', createdAt: new Date(0), updatedAt: new Date(0) },
  ],
};
const db = {
  user: {
    findUniqueOrThrow: vi.fn(({ where }) => ({ id: where.id, email: 'test@example.invalid' })),
  },
  project: {
    findFirst: vi.fn(({ where }) =>
      where.id === project.id && where.workspaceId === project.workspaceId ? project : null,
    ),
  },
  modelVersion: {
    findFirst: vi.fn(({ where }) =>
      where.id === model.id && where.projectId === project.id ? model : null,
    ),
    findUnique: vi.fn(({ where }) => (where.id === model.id ? model : null)),
  },
  shareLink: { findUnique: vi.fn(({ where }) => (where.shareId === share.shareId ? share : null)) },
  sceneIssue: { count: vi.fn(() => 0), findMany: vi.fn(() => []) },
  comment: {
    findMany: vi.fn(() => [existingComment]),
    findUnique: vi.fn(() => ({ modelVersionId: 'scene-v1' })),
    create: vi.fn(({ data }) => ({ ...existingComment, ...data, replies: [] })),
  },
  commentReply: { create: vi.fn() },
};
const files = {
  exists: vi.fn(() => Promise.resolve(true)),
  read: vi.fn(() => Promise.resolve({ body: Readable.from(['asset']), size: 5 })),
} satisfies ViewerAssetStorage;
const resolveSession = vi.fn((id: string) => {
  if (id !== 'owner' && id !== 'other') return null;
  return { userId: id, activeWorkspaceId: `${id}-workspace` };
});

// Vitest's TS transform omits emitted constructor metadata. Supply the
// production DI tokens explicitly so Nest still mounts the real routes/guard.
Reflect.defineMetadata('design:paramtypes', [AuthService], AuthGuard);
Reflect.defineMetadata(
  'design:paramtypes',
  [Object, AuthService, PrismaService],
  CurrentUserService,
);
Reflect.defineMetadata(
  'design:paramtypes',
  [ShareLinksService, CurrentUserService],
  PreviewController,
);
Reflect.defineMetadata(
  'design:paramtypes',
  [ShareLinksService, CurrentUserService],
  ShareLinksController,
);
Reflect.defineMetadata(
  'design:paramtypes',
  [CommentsService, CurrentUserService, WorkspaceAccessService],
  CommentsController,
);

const prisma = db as unknown as PrismaService;
const comments = new CommentsService(prisma);
const viewers = new ShareLinksService(prisma, new ProjectsService(prisma), comments, files);

@Module({
  controllers: [PreviewController, ShareLinksController, CommentsController],
  providers: [
    AuthGuard,
    CurrentUserService,
    { provide: AuthService, useValue: { resolveSession } },
    { provide: PrismaService, useValue: db },
    { provide: ShareLinksService, useValue: viewers },
    { provide: CommentsService, useValue: comments },
    { provide: WorkspaceAccessService, useValue: new WorkspaceAccessService(prisma) },
  ],
})
class ViewerAccessTestModule {}

describe('viewer access over HTTP with isolated DB and storage fixtures', () => {
  let app: INestApplication;
  let origin: string;
  const preview = '/projects/project/preview';
  const asset = `${preview}/assets/${model.id}/model.glb`;
  const review = '/share-links/review';
  const guestAsset = `${review}/assets/${model.id}/model.glb`;
  const commentBody = { body: 'Move the light', position: { x: 1, y: 2, z: 3 } };

  beforeAll(async () => {
    app = await NestFactory.create(ViewerAccessTestModule, { logger: false });
    app.use(cookieParser());
    await app.listen(0, '127.0.0.1');
    origin = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(share, { allowComments: true, revokedAt: null, expiresAt: null });
    model.status = 'READY';
    model.metadata.viewerGzipSource = null;
  });

  function request(path: string, session?: string, body?: unknown) {
    return fetch(`${origin}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(session ? { Cookie: `${SESSION_COOKIE_NAME}=${session}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  it('resolves an owner preview and streams its model without a share link', async () => {
    const response = await request(preview, 'owner');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      shareId: null,
      modelVersion: { modelUrl: asset },
    });
    expect(db.shareLink.findUnique).not.toHaveBeenCalled();

    const result = await request(asset, 'owner');
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(await result.text()).toBe('asset');
    expect(files.read).toHaveBeenCalledWith(model.processedKey);
  });

  it('blocks anonymous, cross-workspace and wrong-version preview requests before storage', async () => {
    expect((await request(preview)).status).toBe(401);
    expect((await request(asset)).status).toBe(401);
    expect((await request(preview, 'other')).status).toBe(404);
    expect((await request(asset, 'other')).status).toBe(404);
    expect((await request(`${preview}?version=foreign`, 'owner')).status).toBe(404);
    expect(files.read).not.toHaveBeenCalled();
    expect(files.exists).not.toHaveBeenCalled();
  });

  it.each([
    ['gzip', 'gzip'],
    ['gzip;q=0, identity', null],
    ['gzip;q=0.5, identity;q=1', null],
  ])('streams the same GLB bytes for Accept-Encoding: %s', async (accept, encoding) => {
    const glb = Buffer.alloc(1024 ** 2, 7);
    Buffer.from('glTF').copy(glb);
    const compressed = gzipSync(glb);
    model.metadata.viewerGzipSource = model.processedKey;
    const expected = encoding ? compressed : glb;
    files.read.mockResolvedValueOnce({ body: Readable.from([expected]), size: expected.length });

    const result = await fetch(`${origin}${guestAsset}`, {
      headers: { 'Accept-Encoding': accept },
    });

    expect(result.status).toBe(200);
    expect(result.headers.get('content-encoding')).toBe(encoding);
    expect(result.headers.get('content-length')).toBe(String(expected.length));
    expect(result.headers.get('vary')).toContain('Accept-Encoding');
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await result.arrayBuffer()).equals(glb)).toBe(true);
    expect(files.read.mock.calls).toEqual([
      [encoding ? `${model.processedKey}.viewer.gz` : model.processedKey],
    ]);
  });

  it('preserves identity transfer for a small GLB and scene-package files', async () => {
    const headers = { 'Accept-Encoding': 'gzip' };
    const small = await fetch(`${origin}${guestAsset}`, { headers });
    expect(small.headers.get('content-encoding')).toBeNull();
    expect(await small.text()).toBe('asset');

    const manifest = Buffer.alloc(2 * 1024 ** 2, 32);
    files.read.mockResolvedValueOnce({ body: Readable.from([manifest]), size: manifest.length });
    const packageAsset = await fetch(`${origin}${review}/assets/${model.id}/scene/manifest.json`, {
      headers,
    });
    expect(packageAsset.headers.get('content-encoding')).toBeNull();
    expect((await packageAsset.arrayBuffer()).byteLength).toBe(manifest.length);
  });

  it('reports pending preview without fetching the model', async () => {
    model.status = 'QUEUED';
    expect((await request(preview, 'owner')).status).toBe(409);
    expect(files.exists).not.toHaveBeenCalled();
  });

  it('enforces comment policy for list, create, reply and the initial viewer payload', async () => {
    share.allowComments = false;
    const result = await request(review);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ allowComments: false, comments: [] });
    expect((await request(`${review}/comments`)).status).toBe(403);
    expect(
      (await request(`${review}/comments?modelVersionId=${model.id}`, undefined, commentBody))
        .status,
    ).toBe(403);
    expect(
      (await request(`${review}/comments/comment/replies`, undefined, { body: 'Reply' })).status,
    ).toBe(403);
    expect(db.comment.findMany).not.toHaveBeenCalled();
    expect(db.comment.create).not.toHaveBeenCalled();
    expect(db.commentReply.create).not.toHaveBeenCalled();
  });

  it('refuses pins for a stale or missing version and saves a valid guest pin anonymously', async () => {
    expect((await request(`${review}/comments`, 'other', commentBody)).status).toBe(400);
    expect(
      (await request(`${review}/comments?modelVersionId=scene-v1`, 'other', commentBody)).status,
    ).toBe(409);
    expect(db.comment.create).not.toHaveBeenCalled();
    expect(
      (await request(`${review}/comments?modelVersionId=${model.id}`, 'other', commentBody)).status,
    ).toBe(201);
    expect(db.comment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          modelVersionId: model.id,
          authorUserId: null,
          positionX: 1,
        }),
      }),
    );
  });

  it('filters public identities and blocks replies to threads on a different model version', async () => {
    const response = await request(`${review}/comments?modelVersionId=${model.id}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject([
      { authorUserId: null, replies: [{ authorUserId: null }] },
    ]);
    expect(
      (await request(`${review}/comments/comment/replies`, undefined, { body: 'Reply' })).status,
    ).toBe(404);
    expect(db.commentReply.create).not.toHaveBeenCalled();
  });

  it('rechecks the share on direct asset requests and rejects paths outside the package', async () => {
    const chunk = `${review}/assets/${model.id}/scene/chunks/c0.bin`;
    const response = await request(chunk);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('asset');
    expect(files.read).toHaveBeenCalledWith(
      'projects/project/versions/scene-v2/scene/chunks/c0.bin',
    );
    files.read.mockClear();

    expect(
      (await request(`${review}/assets/${model.id}/scene/chunks/%2e%2e%2fmanifest.json`)).status,
    ).toBe(404);
    expect((await request(`${review}/assets/scene-v1/scene/chunks/c0.bin`)).status).toBe(404);
    share.expiresAt = new Date(0);
    expect((await request(chunk)).status).toBe(403);
    share.revokedAt = new Date(0);
    expect((await request(chunk)).status).toBe(404);
    expect(files.read).not.toHaveBeenCalled();
  });
});
