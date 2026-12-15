import { Controller, Get, UseGuards } from '@nestjs/common';
import type { WorkspaceDto } from '@viewmark/contracts';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspacesService } from './workspaces.service';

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
    private readonly workspaces: WorkspacesService,
    private readonly auth: CurrentUserService,
  ) {}

  @Get()
  async list(): Promise<WorkspaceDto[]> {
    const { userId } = await this.auth.resolve();
    return this.workspaces.list(userId);
  }
}
