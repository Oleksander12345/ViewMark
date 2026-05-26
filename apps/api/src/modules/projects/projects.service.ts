import { Injectable, NotFoundException } from '@nestjs/common';
import type { ProjectDto } from '@viewmark/contracts';
import type { CreateProjectInput, UpdateProjectInput } from '@viewmark/shared';

import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ProjectsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(workspaceId: string): Promise<ProjectDto[]> {
    const rows = await this.prisma.project.findMany({
      where: { workspaceId },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map(toDto);
  }

  async get(workspaceId: string, projectId: string): Promise<ProjectDto> {
    const row = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId },
    });
    if (!row) throw new NotFoundException('Project not found');
    return toDto(row);
  }

  async create(workspaceId: string, input: CreateProjectInput): Promise<ProjectDto> {
    const row = await this.prisma.project.create({
      data: {
        workspaceId,
        name: input.name,
        description: input.description ?? null,
      },
    });
    return toDto(row);
  }

  async update(
    workspaceId: string,
    projectId: string,
    input: UpdateProjectInput,
  ): Promise<ProjectDto> {
    await this.get(workspaceId, projectId); // 404 check
    const row = await this.prisma.project.update({
      where: { id: projectId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
    });
    return toDto(row);
  }

  async remove(workspaceId: string, projectId: string): Promise<void> {
    await this.get(workspaceId, projectId);
    await this.prisma.project.delete({ where: { id: projectId } });
  }

  async setActiveModelVersion(projectId: string, modelVersionId: string): Promise<void> {
    await this.prisma.project.update({
      where: { id: projectId },
      data: { activeModelVersionId: modelVersionId },
    });
  }
}

function toDto(row: {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  activeModelVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}): ProjectDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    activeModelVersionId: row.activeModelVersionId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
