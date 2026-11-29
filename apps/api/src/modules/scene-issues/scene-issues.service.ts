import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  PaginatedSceneIssuesDto,
  SceneIssueDto,
  SceneIssueSummaryDto,
} from '@viewmark/contracts';
import type {
  SceneIssueSeverity,
  SceneIssueSource,
  SceneIssueStatus,
  SceneIssueType,
} from '@viewmark/shared';

import { PrismaService } from '../prisma/prisma.service';
import {
  normalizePagination,
  toPaginatedResponse,
  type PaginationInput,
} from '../../common/pagination';

@Injectable()
export class SceneIssuesService {
  constructor(private readonly prisma: PrismaService) {}

  async listByModelVersion(modelVersionId: string): Promise<SceneIssueDto[]> {
    // OPEN first, then by severity (CRITICAL > WARNING > INFO), then newest.
    const rows = await this.prisma.sceneIssue.findMany({
      where: { modelVersionId },
      orderBy: [{ status: 'asc' }, { severity: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map(toDto);
  }

  async listByModelVersionPaginated(
    modelVersionId: string,
    input: PaginationInput,
  ): Promise<PaginatedSceneIssuesDto> {
    const page = normalizePagination(input, { defaultLimit: 50, maxLimit: 200 });
    const rows = await this.prisma.sceneIssue.findMany({
      where: { modelVersionId },
      orderBy: [{ status: 'asc' }, { severity: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: page.offset,
      take: page.take,
    });
    return toPaginatedResponse(rows.map(toDto), page);
  }

  async summarize(modelVersionId: string): Promise<SceneIssueSummaryDto> {
    const rows = await this.prisma.sceneIssue.findMany({
      where: { modelVersionId },
      select: { severity: true, status: true },
    });
    const summary: SceneIssueSummaryDto = {
      total: rows.length,
      open: 0,
      ignored: 0,
      resolved: 0,
      bySeverity: { INFO: 0, WARNING: 0, CRITICAL: 0 },
    };
    for (const r of rows) {
      if (r.status === 'OPEN') summary.open += 1;
      else if (r.status === 'IGNORED') summary.ignored += 1;
      else if (r.status === 'RESOLVED') summary.resolved += 1;
      summary.bySeverity[r.severity as keyof typeof summary.bySeverity] += 1;
    }
    return summary;
  }

  async setStatus(issueId: string, status: SceneIssueStatus): Promise<SceneIssueDto> {
    const existing = await this.prisma.sceneIssue.findUnique({ where: { id: issueId } });
    if (!existing) throw new NotFoundException('Scene issue not found');
    const row = await this.prisma.sceneIssue.update({
      where: { id: issueId },
      data: {
        status,
        resolvedAt: status === 'RESOLVED' ? new Date() : null,
      },
    });
    return toDto(row);
  }
}

type SceneIssueRow = {
  id: string;
  modelVersionId: string;
  type: string;
  severity: SceneIssueSeverity;
  title: string;
  description: string;
  meshName: string | null;
  positionJson: unknown;
  metadata: unknown;
  source: SceneIssueSource;
  status: SceneIssueStatus;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt: Date | null;
};

function toDto(row: SceneIssueRow): SceneIssueDto {
  return {
    id: row.id,
    modelVersionId: row.modelVersionId,
    type: row.type as SceneIssueType,
    severity: row.severity,
    title: row.title,
    description: row.description,
    meshName: row.meshName,
    position: parsePosition(row.positionJson),
    metadata: parseMetadata(row.metadata),
    source: row.source,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  };
}

function parseMetadata(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function parsePosition(raw: unknown): SceneIssueDto['position'] {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') return null;
  return { x: p.x, y: p.y, z: p.z };
}
