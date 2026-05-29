import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ShareLinkDto, ViewerPayloadDto } from '@viewmark/contracts';
import { nanoid } from 'nanoid';

import { CommentsService } from '../comments/comments.service';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectsService } from '../projects/projects.service';

@Injectable()
export class ShareLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
    private readonly comments: CommentsService,
    private readonly files: FilesService,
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

  async resolveForViewer(shareId: string): Promise<ViewerPayloadDto> {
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
    if (link.expiresAt && link.expiresAt < new Date()) {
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

    // Prefer the processed asset when available; fall back to the original.
    const key = modelVersion.processedKey ?? modelVersion.originalKey;
    if (!key) {
      throw new ServiceUnavailableException(
        'Processed file is registered in the database but has no storage key. Re-process this model version.',
      );
    }

    // Two distinct failure modes we surface as 503 instead of generic 500:
    //   1. storage unreachable (MinIO/S3 down, wrong endpoint, bad creds)
    //   2. key exists in DB but the object is missing from the bucket
    //      (someone wiped the bucket, or a previous failed conversion
    //      half-committed state).
    let objectExists: boolean;
    try {
      objectExists = await this.files.exists(key);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ServiceUnavailableException(
        `Storage provider is not reachable while resolving ${key}: ${detail}`,
      );
    }
    if (!objectExists) {
      throw new ServiceUnavailableException(
        `Processed file is missing from storage (key ${key}). The bucket may have been wiped, or the conversion did not actually upload the result.`,
      );
    }

    let modelUrl: string;
    try {
      modelUrl = await this.files.getPublicUrl(key);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ServiceUnavailableException(
        `Processed file exists but a public URL could not be generated: ${detail}`,
      );
    }

    // Resolve the WebGPU scene-package manifest (when the worker has
    // produced one). Failure here is non-fatal — the viewer will fall
    // back to the GLB path until a fresh package is uploaded.
    const viewerAsset = await this.resolveViewerAsset(modelVersion.metadata);

    const comments = await this.comments.list(modelVersion.id);

    // Only OPEN issues are exposed to the public viewer. Status/source are
    // intentionally omitted from the trimmed shape — the viewer doesn't
    // need them, and excluding them keeps the payload small.
    //
    // `ai.summary` is excluded entirely: it carries a client-friendly
    // restatement plus designer-facing recommendations that should not
    // leak through a share link until the designer has reviewed it.
    const issuesRaw = await this.prisma.sceneIssue.findMany({
      where: {
        modelVersionId: modelVersion.id,
        status: 'OPEN',
        type: { not: 'ai.summary' },
      },
      orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
    });
    const issues = issuesRaw.map((row) => ({
      id: row.id,
      type: row.type,
      severity: row.severity,
      title: row.title,
      description: row.description,
      meshName: row.meshName,
      position: parsePosition(row.positionJson),
    }));

    return {
      shareId: link.shareId,
      projectName: link.project.name,
      allowComments: link.allowComments,
      modelVersion: {
        id: modelVersion.id,
        projectId: modelVersion.projectId,
        version: modelVersion.version,
        status: modelVersion.status,
        sourceFormat: modelVersion.sourceFormat,
        originalFileName: modelVersion.originalFileName,
        originalSize: modelVersion.originalSize,
        errorMessage: modelVersion.errorMessage,
        conversionProvider: modelVersion.conversionProvider,
        conversionStartedAt: modelVersion.conversionStartedAt?.toISOString() ?? null,
        conversionFinishedAt: modelVersion.conversionFinishedAt?.toISOString() ?? null,
        createdAt: modelVersion.createdAt.toISOString(),
        updatedAt: modelVersion.updatedAt.toISOString(),
        modelUrl,
        viewerAsset,
      },
      comments,
      issues,
    };
  }

  /**
   * Read `metadata.viewerAsset` and turn the storage key into a public
   * manifest URL. The viewer fetches the manifest first, then the chunk
   * URIs resolved relative to it — we don't need to sign every chunk
   * individually because they live under the same bucket prefix.
   */
  private async resolveViewerAsset(
    metadata: unknown,
  ): Promise<{ type: 'viewmark-scene-package'; version: number; manifestUrl: string } | null> {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    const v = (metadata as Record<string, unknown>).viewerAsset;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const obj = v as Record<string, unknown>;
    if (obj.type !== 'viewmark-scene-package') return null;
    const version = typeof obj.version === 'number' ? obj.version : null;
    const manifestKey = typeof obj.manifestKey === 'string' ? obj.manifestKey : null;
    if (version == null || !manifestKey) return null;
    try {
      const manifestUrl = await this.files.getPublicUrl(manifestKey);
      return { type: 'viewmark-scene-package', version, manifestUrl };
    } catch {
      return null; // viewer falls back to GLB
    }
  }
}

function parsePosition(raw: unknown): { x: number; y: number; z: number } | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') return null;
  return { x: p.x, y: p.y, z: p.z };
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
