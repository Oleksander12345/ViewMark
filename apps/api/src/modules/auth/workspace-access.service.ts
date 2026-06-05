import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';

/**
 * Lookup helpers used by the project/model-version/comment controllers to
 * keep workspace tenancy honest. Each method takes the authenticated
 * user's id and the resource id, and either resolves the workspace the
 * resource belongs to (returning a `403` if the user is not a member) or
 * a `404` (no such resource). Callers fold this into their service-level
 * 404 path so nothing extra leaks about other tenants' ids.
 */
@Injectable()
export class WorkspaceAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async assertMember(userId: string, workspaceId: string): Promise<void> {
    const m = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!m) throw new ForbiddenException('You do not have access to this workspace.');
  }

  async assertProject(userId: string, projectId: string): Promise<{ workspaceId: string }> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { workspaceId: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    await this.assertMember(userId, project.workspaceId);
    return { workspaceId: project.workspaceId };
  }

  async assertModelVersion(
    userId: string,
    modelVersionId: string,
  ): Promise<{ workspaceId: string; projectId: string }> {
    const mv = await this.prisma.modelVersion.findUnique({
      where: { id: modelVersionId },
      select: { projectId: true, project: { select: { workspaceId: true } } },
    });
    if (!mv) throw new NotFoundException('Model version not found');
    await this.assertMember(userId, mv.project.workspaceId);
    return { workspaceId: mv.project.workspaceId, projectId: mv.projectId };
  }

  async assertComment(
    userId: string,
    commentId: string,
  ): Promise<{ workspaceId: string; modelVersionId: string }> {
    const c = await this.prisma.comment.findUnique({
      where: { id: commentId },
      select: {
        modelVersionId: true,
        modelVersion: { select: { project: { select: { workspaceId: true } } } },
      },
    });
    if (!c) throw new NotFoundException('Comment not found');
    await this.assertMember(userId, c.modelVersion.project.workspaceId);
    return { workspaceId: c.modelVersion.project.workspaceId, modelVersionId: c.modelVersionId };
  }

  async assertSceneIssue(
    userId: string,
    issueId: string,
  ): Promise<{ workspaceId: string; modelVersionId: string }> {
    const i = await this.prisma.sceneIssue.findUnique({
      where: { id: issueId },
      select: {
        modelVersionId: true,
        modelVersion: { select: { project: { select: { workspaceId: true } } } },
      },
    });
    if (!i) throw new NotFoundException('Scene issue not found');
    await this.assertMember(userId, i.modelVersion.project.workspaceId);
    return { workspaceId: i.modelVersion.project.workspaceId, modelVersionId: i.modelVersionId };
  }
}
