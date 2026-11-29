import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ModelVersionsService } from '../src/modules/model-versions/model-versions.service';
import { SceneIssuesService } from '../src/modules/scene-issues/scene-issues.service';

const now = new Date('2026-06-14T12:00:00.000Z');

function modelVersion(id: string, version: number) {
  return {
    id,
    projectId: 'p1',
    version,
    status: 'READY',
    sourceFormat: 'GLB',
    originalFileName: `${id}.glb`,
    originalSize: 100,
    errorMessage: null,
    conversionProvider: null,
    conversionStartedAt: null,
    conversionFinishedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function sceneIssue(id: string) {
  return {
    id,
    modelVersionId: 'mv1',
    type: 'scene.test',
    severity: 'INFO',
    title: id,
    description: id,
    meshName: null,
    positionJson: null,
    metadata: null,
    source: 'RULE',
    status: 'OPEN',
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
  };
}

describe('paginated dashboard lists', () => {
  it('uses default model-version pagination and hasMore via limit plus one', async () => {
    const prisma = {
      modelVersion: {
        findMany: vi.fn(async () => [
          modelVersion('mv1', 3),
          modelVersion('mv2', 2),
          modelVersion('mv3', 1),
        ]),
      },
    };
    const projects = { get: vi.fn(async () => ({ id: 'p1' })) };
    const service = new ModelVersionsService(
      prisma as never,
      {} as never,
      {} as never,
      projects as never,
      {} as never,
    );

    const page = await service.listByProjectPaginated('w1', 'p1', { limit: 2, offset: 0 });

    expect(prisma.modelVersion.findMany).toHaveBeenCalledWith({
      where: { projectId: 'p1' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 3,
    });
    expect(page.items).toHaveLength(2);
    expect(page.page).toEqual({ limit: 2, offset: 0, hasMore: true });
  });

  it('rejects invalid model-version pagination input', async () => {
    const service = new ModelVersionsService(
      {} as never,
      {} as never,
      {} as never,
      { get: vi.fn(async () => ({ id: 'p1' })) } as never,
      {} as never,
    );

    await expect(
      service.listByProjectPaginated('w1', 'p1', { limit: 101, offset: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.listByProjectPaginated('w1', 'p1', { limit: 20, offset: -1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('uses scene-issue pagination offset and hasMore', async () => {
    const prisma = {
      sceneIssue: {
        findMany: vi.fn(async () => [sceneIssue('i2'), sceneIssue('i3')]),
      },
    };
    const service = new SceneIssuesService(prisma as never);

    const page = await service.listByModelVersionPaginated('mv1', { limit: 1, offset: 1 });

    expect(prisma.sceneIssue.findMany).toHaveBeenCalledWith({
      where: { modelVersionId: 'mv1' },
      orderBy: [{ status: 'asc' }, { severity: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: 1,
      take: 2,
    });
    expect(page.items).toHaveLength(1);
    expect(page.page).toEqual({ limit: 1, offset: 1, hasMore: true });
  });

  it('rejects invalid scene-issue pagination input', async () => {
    const service = new SceneIssuesService({} as never);

    await expect(
      service.listByModelVersionPaginated('mv1', { limit: 201, offset: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.listByModelVersionPaginated('mv1', { limit: 50, offset: -1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
