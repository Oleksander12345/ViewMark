import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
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
 * Comments controller is INTENTIONALLY mixed:
 *   - `list`, `create`, `addReply` accept both authenticated dashboard
 *     users and anonymous public-share-viewer clients. The auth lookup
 *     is soft (`tryResolve`) and the comment is persisted as anonymous
 *     with `authorName` from the body when no session is present.
 *   - `update` and `resolve` are dashboard-only — gated by AuthGuard +
 *     workspace membership assertion.
 */
@Controller()
export class CommentsController {
  constructor(
    private readonly comments: CommentsService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Get('model-versions/:modelVersionId/comments')
  async list(@Param('modelVersionId') modelVersionId: string) {
    return this.comments.list(modelVersionId);
  }

  @Post('model-versions/:modelVersionId/comments')
  async create(
    @Param('modelVersionId') modelVersionId: string,
    @Body(new ZodValidationPipe(createCommentSchema)) body: CreateCommentInput,
  ) {
    const cu = await this.auth.tryResolve();
    return this.comments.create(modelVersionId, cu?.userId ?? null, body);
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
  async addReply(
    @Param('commentId') commentId: string,
    @Body(new ZodValidationPipe(createReplySchema)) body: CreateReplyInput,
  ) {
    const cu = await this.auth.tryResolve();
    return this.comments.addReply(commentId, cu?.userId ?? null, body);
  }
}
