import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceAccessService } from '../src/modules/auth/workspace-access.service';
import type { PrismaService } from '../src/modules/prisma/prisma.service';

/**
 * WorkspaceAccessService is the single chokepoint for tenant safety
 * outside the project/workspace lookups that already filter by
 * `workspaceId`. If `assertProject`/`assertModelVersion` ever silently
 * resolves to a foreign workspace, every dashboard route inherits the
 * bug. These tests pin the exception contract per shape.
 */
function makePrisma(): PrismaService {
  return {
    workspaceMember: { findUnique: vi.fn() },
    project: { findUnique: vi.fn() },
    modelVersion: { findUnique: vi.fn() },
    comment: { findUnique: vi.fn() },
    sceneIssue: { findUnique: vi.fn() },
  } as unknown as PrismaService;
}

describe('WorkspaceAccessService.assertProject', () => {
  let prisma: PrismaService;
  let access: WorkspaceAccessService;

  beforeEach(() => {
    prisma = makePrisma();
    access = new WorkspaceAccessService(prisma);
  });

  it('404 when the project does not exist', async () => {
    (prisma.project.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(access.assertProject('u_1', 'p_missing')).rejects.toThrow(NotFoundException);
  });

  it('403 when the project lives in a workspace the user is not in', async () => {
    (prisma.project.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      workspaceId: 'w_other',
    });
    (prisma.workspaceMember.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(access.assertProject('u_1', 'p_other_tenant')).rejects.toThrow(ForbiddenException);
  });

  it('returns workspaceId when membership exists', async () => {
    (prisma.project.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      workspaceId: 'w_mine',
    });
    (prisma.workspaceMember.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'm_1',
    });
    const r = await access.assertProject('u_1', 'p_mine');
    expect(r).toEqual({ workspaceId: 'w_mine' });
  });
});

describe('WorkspaceAccessService.assertModelVersion', () => {
  let prisma: PrismaService;
  let access: WorkspaceAccessService;

  beforeEach(() => {
    prisma = makePrisma();
    access = new WorkspaceAccessService(prisma);
  });

  it('403 when the model version belongs to another workspace', async () => {
    (prisma.modelVersion.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      projectId: 'p_1',
      project: { workspaceId: 'w_other' },
    });
    (prisma.workspaceMember.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(access.assertModelVersion('u_1', 'mv_1')).rejects.toThrow(ForbiddenException);
  });

  it('returns workspace + project when membership exists', async () => {
    (prisma.modelVersion.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      projectId: 'p_1',
      project: { workspaceId: 'w_mine' },
    });
    (prisma.workspaceMember.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'm_1',
    });
    const r = await access.assertModelVersion('u_1', 'mv_1');
    expect(r).toEqual({ workspaceId: 'w_mine', projectId: 'p_1' });
  });
});

describe('WorkspaceAccessService.assertComment', () => {
  it('chases workspace through model version', async () => {
    const prisma = makePrisma();
    (prisma.comment.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      modelVersionId: 'mv_1',
      modelVersion: { project: { workspaceId: 'w_other' } },
    });
    (prisma.workspaceMember.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    const access = new WorkspaceAccessService(prisma);
    await expect(access.assertComment('u_1', 'c_1')).rejects.toThrow(ForbiddenException);
  });
});
