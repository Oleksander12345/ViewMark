import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import {
  createProjectSchema,
  updateProjectSchema,
  type CreateProjectInput,
  type UpdateProjectInput,
} from '@viewmark/shared';

import { ZodValidationPipe } from '../../common/zod.pipe';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { ProjectsService } from './projects.service';

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly auth: CurrentUserService,
  ) {}

  @Get()
  async list() {
    const { workspaceId } = await this.auth.resolve();
    return this.projects.list(workspaceId);
  }

  @Post()
  async create(@Body(new ZodValidationPipe(createProjectSchema)) body: CreateProjectInput) {
    const { workspaceId } = await this.auth.resolve();
    return this.projects.create(workspaceId, body);
  }

  @Get(':projectId')
  async get(@Param('projectId') projectId: string) {
    const { workspaceId } = await this.auth.resolve();
    return this.projects.get(workspaceId, projectId);
  }

  @Patch(':projectId')
  async update(
    @Param('projectId') projectId: string,
    @Body(new ZodValidationPipe(updateProjectSchema)) body: UpdateProjectInput,
  ) {
    const { workspaceId } = await this.auth.resolve();
    return this.projects.update(workspaceId, projectId, body);
  }

  @Delete(':projectId')
  async remove(@Param('projectId') projectId: string) {
    const { workspaceId } = await this.auth.resolve();
    await this.projects.remove(workspaceId, projectId);
    return { ok: true };
  }
}
