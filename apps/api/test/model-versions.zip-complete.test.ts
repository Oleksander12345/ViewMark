import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ModelVersionsService } from '../src/modules/model-versions/model-versions.service';

type ArchiveKind = 'max' | 'gltf' | 'obj' | 'unknown';

const now = new Date('2026-06-12T12:00:00.000Z');

function makeModelVersion(overrides: Record<string, unknown> = {}) {
  return {
    id: 'mv_zip',
    projectId: 'project_zip',
    version: 1,
    status: 'UPLOADING',
    sourceFormat: 'MAX_ARCHIVE',
    originalKey: 'projects/project_zip/versions/mv_zip/original.zip',
    originalFileName: 'scene.zip',
    originalSize: 1024,
    errorMessage: null,
    conversionProvider: null,
    conversionStartedAt: null,
    conversionFinishedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService(kind: ArchiveKind) {
  let row = makeModelVersion();
  const prisma = {
    modelVersion: {
      findUnique: vi.fn(async () => row),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        row = { ...row, ...data, updatedAt: now };
        return row;
      }),
    },
  };
  const files = {
    getUploadedSize: vi.fn(async (): Promise<number | null> => 1024),
    classifyUploadedArchive: vi.fn(async () => kind),
  };
  const processing = {
    assertCapacityAvailable: vi.fn(async () => {}),
    enqueueForModelVersion: vi.fn(async () => ({ processingJobId: 'job_zip' })),
  };
  const projects = {
    get: vi.fn(async () => ({ id: 'project_zip', workspaceId: 'workspace_zip' })),
  };

  const service = new ModelVersionsService(
    prisma as never,
    files as never,
    processing as never,
    projects as never,
    {} as never,
  );

  return { service, prisma, files, processing };
}

describe('ModelVersionsService.completeUpload ZIP classification', () => {
  it.each([null, 64, 2048])(
    'rejects a stored size of %s before archive parsing or enqueue',
    async (size) => {
      const { service, files, processing } = makeService('gltf');
      files.getUploadedSize.mockResolvedValueOnce(size);

      await expect(
        service.completeUpload('workspace_zip', 'project_zip', 'mv_zip'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(files.classifyUploadedArchive).not.toHaveBeenCalled();
      expect(processing.enqueueForModelVersion).not.toHaveBeenCalled();
    },
  );

  it('keeps a max zip as MAX_ARCHIVE and enqueues max conversion', async () => {
    const { service, prisma, files, processing } = makeService('max');

    const result = await service.completeUpload('workspace_zip', 'project_zip', 'mv_zip');

    expect(files.classifyUploadedArchive).toHaveBeenCalledWith(
      'projects/project_zip/versions/mv_zip/original.zip',
    );
    expect(prisma.modelVersion.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sourceFormat: 'GLTF_ARCHIVE' }) }),
    );
    expect(processing.enqueueForModelVersion).toHaveBeenCalledWith(
      'mv_zip',
      'MAX_ARCHIVE',
      undefined,
    );
    expect(result.sourceFormat).toBe('MAX_ARCHIVE');
  });

  it('reclassifies a gltf zip as GLTF_ARCHIVE and enqueues model processing', async () => {
    const { service, prisma, processing } = makeService('gltf');

    const result = await service.completeUpload('workspace_zip', 'project_zip', 'mv_zip');

    expect(prisma.modelVersion.update).toHaveBeenCalledWith({
      where: { id: 'mv_zip' },
      data: { sourceFormat: 'GLTF_ARCHIVE' },
    });
    expect(processing.enqueueForModelVersion).toHaveBeenCalledWith(
      'mv_zip',
      'GLTF_ARCHIVE',
      undefined,
    );
    expect(result.sourceFormat).toBe('GLTF_ARCHIVE');
  });

  it('reclassifies an obj zip as OBJ_ARCHIVE and enqueues dcc conversion', async () => {
    const { service, prisma, processing } = makeService('obj');

    const result = await service.completeUpload(
      'workspace_zip',
      'project_zip',
      'mv_zip',
      'user_zip',
    );

    expect(prisma.modelVersion.update).toHaveBeenCalledWith({
      where: { id: 'mv_zip' },
      data: { sourceFormat: 'OBJ_ARCHIVE' },
    });
    expect(processing.enqueueForModelVersion).toHaveBeenCalledWith(
      'mv_zip',
      'OBJ_ARCHIVE',
      'user_zip',
    );
    expect(result.sourceFormat).toBe('OBJ_ARCHIVE');
  });

  it('fails an unknown zip before enqueueing processing', async () => {
    const { service, prisma, processing } = makeService('unknown');

    await expect(
      service.completeUpload('workspace_zip', 'project_zip', 'mv_zip'),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.modelVersion.update).toHaveBeenCalledWith({
      where: { id: 'mv_zip' },
      data: {
        status: 'FAILED',
        errorMessage:
          'Archive contains neither a .max scene, .gltf/.glb bundle, nor .obj bundle. ' +
          'Pack one scene file (plus its materials/textures) per .zip.',
      },
    });
    expect(processing.enqueueForModelVersion).not.toHaveBeenCalled();
  });
});
