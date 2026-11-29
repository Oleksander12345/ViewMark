import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { CommentDto, CommentReplyDto } from '@viewmark/contracts';
import type { CreateCommentInput, CreateReplyInput, UpdateCommentInput } from '@viewmark/shared';

import { PrismaService } from '../prisma/prisma.service';

type CommentRow = {
  id: string;
  modelVersionId: string;
  authorUserId: string | null;
  authorName: string | null;
  body: string;
  meshName: string | null;
  positionX: number;
  positionY: number;
  positionZ: number;
  normalX: number | null;
  normalY: number | null;
  normalZ: number | null;
  cameraSnapshot: unknown;
  resolved: boolean;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  replies?: ReplyRow[];
};

type ReplyRow = {
  id: string;
  commentId: string;
  authorUserId: string | null;
  authorName: string | null;
  body: string;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class CommentsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(modelVersionId: string): Promise<CommentDto[]> {
    const rows = await this.prisma.comment.findMany({
      where: { modelVersionId },
      orderBy: { createdAt: 'asc' },
      include: { replies: { orderBy: { createdAt: 'asc' } } },
    });
    return rows.map(toCommentDto);
  }

  async listForShare(shareId: string, expectedVersionId?: string): Promise<CommentDto[]> {
    const modelVersionId = await this.resolvePublicShare(shareId);
    if (expectedVersionId !== undefined)
      this.assertViewerVersion(modelVersionId, expectedVersionId);
    return (await this.list(modelVersionId)).map(toPublicComment);
  }

  async create(
    modelVersionId: string,
    authorUserId: string | null,
    input: CreateCommentInput,
  ): Promise<CommentDto> {
    const mv = await this.prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
    if (!mv) throw new NotFoundException('Model version not found');

    const row = await this.prisma.comment.create({
      data: {
        modelVersionId,
        authorUserId,
        authorName: input.authorName ?? null,
        body: input.body,
        meshName: input.meshName ?? null,
        positionX: input.position.x,
        positionY: input.position.y,
        positionZ: input.position.z,
        normalX: input.normal?.x ?? null,
        normalY: input.normal?.y ?? null,
        normalZ: input.normal?.z ?? null,
        cameraSnapshot: input.camera ? { ...input.camera } : undefined,
      },
      include: { replies: true },
    });
    return toCommentDto(row);
  }

  async createForShare(
    shareId: string,
    expectedVersionId: string | undefined,
    input: CreateCommentInput,
  ): Promise<CommentDto> {
    const modelVersionId = await this.resolvePublicShare(shareId);
    this.assertViewerVersion(modelVersionId, expectedVersionId);
    return this.create(modelVersionId, null, input);
  }

  async update(commentId: string, input: UpdateCommentInput): Promise<CommentDto> {
    const existing = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!existing) throw new NotFoundException('Comment not found');

    const row = await this.prisma.comment.update({
      where: { id: commentId },
      data: {
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.resolved !== undefined
          ? { resolved: input.resolved, resolvedAt: input.resolved ? new Date() : null }
          : {}),
      },
      include: { replies: { orderBy: { createdAt: 'asc' } } },
    });
    return toCommentDto(row);
  }

  async resolve(commentId: string, resolved: boolean): Promise<CommentDto> {
    return this.update(commentId, { resolved });
  }

  async addReply(
    commentId: string,
    authorUserId: string | null,
    input: CreateReplyInput,
  ): Promise<CommentReplyDto> {
    const exists = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!exists) throw new NotFoundException('Comment not found');

    const row = await this.prisma.commentReply.create({
      data: {
        commentId,
        authorUserId,
        authorName: input.authorName ?? null,
        body: input.body,
      },
    });
    return toReplyDto(row);
  }

  async addReplyForShare(
    shareId: string,
    commentId: string,
    input: CreateReplyInput,
  ): Promise<CommentReplyDto> {
    const modelVersionId = await this.resolvePublicShare(shareId);
    const comment = await this.prisma.comment.findUnique({
      where: { id: commentId },
      select: { modelVersionId: true },
    });
    if (!comment || comment.modelVersionId !== modelVersionId) {
      throw new NotFoundException('Comment not found');
    }
    return this.addReply(commentId, null, input);
  }

  private assertViewerVersion(modelVersionId: string, expectedVersionId: string | undefined): void {
    if (typeof expectedVersionId !== 'string' || !expectedVersionId) {
      throw new BadRequestException('A model version is required to place a comment.');
    }
    if (expectedVersionId !== modelVersionId) {
      throw new ConflictException('The shared model version changed. Reload the viewer.');
    }
  }

  /**
   * Resolves the current review context for an anonymous viewer. This is kept
   * here rather than relying on the client-side viewer payload: the policy is
   * checked again for every public read/write, including after revocation.
   */
  private async resolvePublicShare(shareId: string): Promise<string> {
    const link = await this.prisma.shareLink.findUnique({
      where: { shareId },
      select: {
        allowComments: true,
        expiresAt: true,
        revokedAt: true,
        project: {
          select: {
            activeModelVersion: {
              select: { id: true, status: true },
            },
          },
        },
      },
    });
    if (!link || link.revokedAt) throw new NotFoundException('Share link not found');
    if (link.expiresAt && link.expiresAt <= new Date()) {
      throw new ForbiddenException('Share link expired');
    }
    if (!link.allowComments) {
      throw new ForbiddenException('Comments are disabled for this share link');
    }

    const modelVersion = link.project.activeModelVersion;
    if (!modelVersion || modelVersion.status !== 'READY') {
      throw new NotFoundException('Model version is not ready');
    }
    return modelVersion.id;
  }
}

export function toPublicComment(comment: CommentDto): CommentDto {
  return {
    ...comment,
    authorName: comment.authorName ?? (comment.authorUserId ? 'Workspace member' : null),
    authorUserId: null,
    replies: comment.replies.map((reply) => ({
      ...reply,
      authorName: reply.authorName ?? (reply.authorUserId ? 'Workspace member' : null),
      authorUserId: null,
    })),
  };
}

function toCommentDto(row: CommentRow): CommentDto {
  const cam = (row.cameraSnapshot ?? null) as CommentDto['camera'];
  return {
    id: row.id,
    modelVersionId: row.modelVersionId,
    authorUserId: row.authorUserId,
    authorName: row.authorName,
    body: row.body,
    meshName: row.meshName,
    position: { x: row.positionX, y: row.positionY, z: row.positionZ },
    normal:
      row.normalX !== null && row.normalY !== null && row.normalZ !== null
        ? { x: row.normalX, y: row.normalY, z: row.normalZ }
        : null,
    camera: cam,
    resolved: row.resolved,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    replies: (row.replies ?? []).map(toReplyDto),
  };
}

function toReplyDto(row: ReplyRow): CommentReplyDto {
  return {
    id: row.id,
    commentId: row.commentId,
    authorUserId: row.authorUserId,
    authorName: row.authorName,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
