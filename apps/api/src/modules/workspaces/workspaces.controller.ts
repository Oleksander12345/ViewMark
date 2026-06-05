import { Controller, Get, UseGuards } from '@nestjs/common';
import type { WorkspaceDto, WorkspaceRoleDto } from '@viewmark/contracts';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Workspace memberships visible to the authenticated user. Used by the
 * dashboard header (current workspace pill) and the future workspace
 * picker. Read-only for now — workspace settings/CRUD lands with the
 * full org-settings milestone.
 */
@Controller('workspaces')
@UseGuards(AuthGuard)
export class WorkspacesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: CurrentUserService,
  ) {}

  @Get()
  async list(): Promise<WorkspaceDto[]> {
    const { userId } = await this.auth.resolve();
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      include: { workspace: true },
    });
    return memberships.map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      slug: m.workspace.slug,
      role: m.role as WorkspaceRoleDto,
    }));
  }
}
