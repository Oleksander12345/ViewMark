import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  PreviewPayloadDto,
  ShareLinkDto,
  ViewerIssuesPageDto,
  ViewerPayloadDto,
  ViewerSceneIssueDto,
} from '@viewmark/contracts';
import type { ViewerAssetEncoding, ViewerAssetStorage } from '@viewmark/viewer-assets';
import { nanoid } from 'nanoid';

import { CommentsService, toPublicComment } from '../comments/comments.service';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectsService } from '../projects/projects.service';
import { readViewerAsset, resolveViewerAssets } from './viewer-assets';

@Injectable()
export class ShareLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
    private readonly comments: CommentsService,
    @Inject(FilesService) private readonly files: ViewerAssetStorage,
  ) {}

  async create(
    workspaceId: string,
    projectId: string,
    opts: { allowComments?: boolean; expiresAt?: Date | null },
  ): Promise<ShareLinkDto> {
    await this.projects.get(workspaceId, projectId);
    const row = await this.prisma.shareLink.create({
      data: {
        projectId,
        // URL-safe public token. 16 chars is enough entropy for a non-listed link.
        shareId: nanoid(16),
        allowComments: opts.allowComments ?? true,
        expiresAt: opts.expiresAt ?? null,
      },
    });
    return toShareLinkDto(row);
  }

  async list(workspaceId: string, projectId: string): Promise<ShareLinkDto[]> {
    await this.projects.get(workspaceId, projectId);
    const rows = await this.prisma.shareLink.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toShareLinkDto);
  }

  async revoke(workspaceId: string, projectId: string, shareId: string): Promise<void> {
    const link = await this.prisma.shareLink.findFirst({
      where: { shareId, projectId, project: { workspaceId } },
      select: { id: true },
    });
    if (!link) throw new NotFoundException('Share link not found');
    await this.prisma.shareLink.updateMany({
      where: { id: link.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async readyShare(shareId: string) {
    const link = await this.prisma.shareLink.findUnique({
      where: { shareId },
      include: {
        project: {
          include: {
            activeModelVersion: true,
          },
        },
      },
    });
    if (!link || link.revokedAt) throw new NotFoundException('Share link not found');
    if (link.expiresAt && link.expiresAt <= new Date()) {
      throw new ForbiddenException('Share link expired');
    }

    const modelVersion = link.project.activeModelVersion;
    if (!modelVersion) {
      throw new NotFoundException('Project has no model version yet');
    }
    if (modelVersion.status !== 'READY') {
      throw new NotFoundException(
        `Model is not ready yet (current status: ${modelVersion.status}).`,
      );
    }

    return { link, modelVersion };
  }

  async resolveForViewer(shareId: string): Promise<ViewerPayloadDto> {
    const { link, modelVersion } = await this.readyShare(shareId);
    const assets = await resolveViewerAssets(
      this.files,
      modelVersion,
      `/share-links/${shareId}/assets/${modelVersion.id}`,
    );
    const comments = link.allowComments
      ? (await this.comments.list(modelVersion.id)).map(toPublicComment)
      : [];
    const { issues, total } = await this.viewerIssues(modelVersion.id, 1, 50);
    return {
      shareId: link.shareId,
      projectName: link.project.name,
      allowComments: link.allowComments,
      modelVersion: {
        id: modelVersion.id,
        version: modelVersion.version,
        sourceFormat: modelVersion.sourceFormat,
        ...assets,
      },
      comments,
      issues,
      issueCount: total,
    };
  }

  async readShareAsset(
    shareId: string,
    modelVersionId: string,
    path: string,
    encoding: ViewerAssetEncoding = 'identity',
  ) {
    const { modelVersion } = await this.readyShare(shareId);
    if (modelVersion.id !== modelVersionId) {
      throw new NotFoundException('Scene asset not found');
    }
    return readViewerAsset(this.files, modelVersion, path, encoding);
  }

  async resolveForPreview(
    workspaceId: string,
    projectId: string,
    versionId?: string,
    issueId?: string,
  ): Promise<PreviewPayloadDto> {
    const project = await this.projects.get(workspaceId, projectId);
    const modelVersion = await this.previewVersion(
      projectId,
      versionId ?? project.activeModelVersionId,
    );
    const assets = await resolveViewerAssets(
      this.files,
      modelVersion,
      `/projects/${project.id}/preview/assets/${modelVersion.id}`,
    );
    const [comments, { issues, total }, selectedIssue] = await Promise.all([
      this.comments.list(modelVersion.id),
      this.viewerIssues(modelVersion.id, 1, 50),
      issueId
        ? this.prisma.sceneIssue.findFirst({
            where: { id: issueId, modelVersionId: modelVersion.id, type: { not: 'ai.summary' } },
          })
        : null,
    ]);
    if (selectedIssue && !issues.some((issue) => issue.id === selectedIssue.id)) {
      issues.unshift(toViewerIssueDto(selectedIssue));
    }
    return {
      shareId: null,
      projectName: project.name,
      allowComments: false,
      modelVersion: {
        id: modelVersion.id,
        version: modelVersion.version,
        sourceFormat: modelVersion.sourceFormat,
        ...assets,
      },
      comments,
      issues,
      issueCount: total,
    };
  }

  async readPreviewAsset(
    workspaceId: string,
    projectId: string,
    modelVersionId: string,
    path: string,
  ) {
    await this.projects.get(workspaceId, projectId);
    const modelVersion = await this.previewVersion(projectId, modelVersionId);
    const asset = await readViewerAsset(this.files, modelVersion, path);
    return asset.file;
  }

  private async previewVersion(projectId: string, modelVersionId: string | null) {
    if (!modelVersionId) throw new ConflictException('There is no ready model to preview yet.');
    const modelVersion = await this.prisma.modelVersion.findFirst({
      where: { id: modelVersionId, projectId },
    });
    if (!modelVersion) throw new NotFoundException('Model version not found');
    if (modelVersion.status !== 'READY') {
      throw new ConflictException(
        modelVersion.status === 'FAILED'
          ? 'Model processing failed.'
          : 'The model is still processing.',
      );
    }
    return modelVersion;
  }

  /**
   * Public paginated issues endpoint — called lazily by the viewer when the
   * side panel opens rather than up-front. The share link must exist and not
   * be revoked; no auth beyond that.
   */
  async getIssuesPage(
    shareId: string,
    page: number,
    pageSize: number,
  ): Promise<ViewerIssuesPageDto> {
    const { modelVersion } = await this.readyShare(shareId);
    const { total, issues } = await this.viewerIssues(modelVersion.id, page, pageSize);
    return { shareId, total, page, pageSize, totalPages: Math.ceil(total / pageSize), issues };
  }

  private async viewerIssues(modelVersionId: string, page: number, pageSize: number) {
    const where = {
      modelVersionId,
      status: 'OPEN' as const,
      type: { not: 'ai.summary' as const },
    };
    const total = await this.prisma.sceneIssue.count({ where });
    const rows = await this.prisma.sceneIssue.findMany({
      where,
      orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return { total, issues: rows.map(toViewerIssueDto) };
  }
}

function parsePosition(raw: unknown): { x: number; y: number; z: number } | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') return null;
  return { x: p.x, y: p.y, z: p.z };
}

function toViewerIssueDto(row: {
  id: string;
  type: string;
  severity: string;
  title: string;
  description: string;
  meshName: string | null;
  positionJson: unknown;
}): ViewerSceneIssueDto {
  return {
    id: row.id,
    type: row.type as ViewerSceneIssueDto['type'],
    severity: row.severity as ViewerSceneIssueDto['severity'],
    title: row.title,
    description: row.description,
    meshName: row.meshName,
    position: parsePosition(row.positionJson),
  };
}

function toShareLinkDto(row: {
  id: string;
  shareId: string;
  projectId: string;
  allowComments: boolean;
  expiresAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
}): ShareLinkDto {
  return {
    id: row.id,
    shareId: row.shareId,
    projectId: row.projectId,
    allowComments: row.allowComments,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}
