import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  createCommentSchema,
  createReplySchema,
  updateCommentSchema,
  type CreateCommentInput,
  type CreateReplyInput,
  type UpdateCommentInput,
} from '@viewmark/shared';

import { ZodValidationPipe } from '../../common/zod.pipe';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspaceAccessService } from '../auth/workspace-access.service';
import { CommentsService } from './comments.service';

/**
 * Comment access has two distinct boundaries:
 *   - dashboard endpoints are authenticated and workspace-scoped;
 *   - public viewer endpoints are share-link-scoped. A modelVersion id is
 *     never sufficient authority for an anonymous caller.
 *
 * Public comments are intentionally anonymous. A reviewer can supply an
 * optional display name, but a browser session from an unrelated workspace
 * must not become an implicit cross-workspace identity link.
 */
@Controller()
export class CommentsController {
  constructor(
    private readonly comments: CommentsService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Get('model-versions/:modelVersionId/comments')
  @UseGuards(AuthGuard)
  async list(@Param('modelVersionId') modelVersionId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.comments.list(modelVersionId);
  }

  @Post('model-versions/:modelVersionId/comments')
  @UseGuards(AuthGuard)
  async create(
    @Param('modelVersionId') modelVersionId: string,
    @Body(new ZodValidationPipe(createCommentSchema)) body: CreateCommentInput,
  ) {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.comments.create(modelVersionId, userId, body);
  }

  @Get('share-links/:shareId/comments')
  @Header('Cache-Control', 'private, no-store')
  async listForShare(
    @Param('shareId') shareId: string,
    @Query('modelVersionId') modelVersionId?: string,
  ) {
    return this.comments.listForShare(shareId, modelVersionId);
  }

  @Post('share-links/:shareId/comments')
  async createForShare(
    @Param('shareId') shareId: string,
    @Query('modelVersionId') modelVersionId: string | undefined,
    @Body(new ZodValidationPipe(createCommentSchema)) body: CreateCommentInput,
  ) {
    return this.comments.createForShare(shareId, modelVersionId, body);
  }

  @Patch('comments/:commentId')
  @UseGuards(AuthGuard)
  async update(
    @Param('commentId') commentId: string,
    @Body(new ZodValidationPipe(updateCommentSchema)) body: UpdateCommentInput,
  ) {
    const { userId } = await this.auth.resolve();
    await this.access.assertComment(userId, commentId);
    return this.comments.update(commentId, body);
  }

  @Patch('comments/:commentId/resolve')
  @UseGuards(AuthGuard)
  async resolve(@Param('commentId') commentId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertComment(userId, commentId);
    return this.comments.resolve(commentId, true);
  }

  @Post('comments/:commentId/replies')
  @UseGuards(AuthGuard)
  async addReply(
    @Param('commentId') commentId: string,
    @Body(new ZodValidationPipe(createReplySchema)) body: CreateReplyInput,
  ) {
    const { userId } = await this.auth.resolve();
    await this.access.assertComment(userId, commentId);
    return this.comments.addReply(commentId, userId, body);
  }

  @Post('share-links/:shareId/comments/:commentId/replies')
  async addReplyForShare(
    @Param('shareId') shareId: string,
    @Param('commentId') commentId: string,
    @Body(new ZodValidationPipe(createReplySchema)) body: CreateReplyInput,
  ) {
    return this.comments.addReplyForShare(shareId, commentId, body);
  }
}
