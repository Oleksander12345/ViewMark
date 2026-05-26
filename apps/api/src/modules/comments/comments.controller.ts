import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import {
  createCommentSchema,
  createReplySchema,
  updateCommentSchema,
  type CreateCommentInput,
  type CreateReplyInput,
  type UpdateCommentInput,
} from '@viewmark/shared';

import { ZodValidationPipe } from '../../common/zod.pipe';
import { CurrentUserService } from '../auth/current-user.service';
import { CommentsService } from './comments.service';

@Controller()
export class CommentsController {
  constructor(
    private readonly comments: CommentsService,
    private readonly auth: CurrentUserService,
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
    // Best-effort author resolution. If the dev user isn't available
    // (e.g. anonymous public client through the share link), persist as
    // anonymous and keep authorName from the request.
    let authorUserId: string | null = null;
    try {
      const cu = await this.auth.resolve();
      authorUserId = cu.userId;
    } catch {
      authorUserId = null;
    }
    return this.comments.create(modelVersionId, authorUserId, body);
  }

  @Patch('comments/:commentId')
  async update(
    @Param('commentId') commentId: string,
    @Body(new ZodValidationPipe(updateCommentSchema)) body: UpdateCommentInput,
  ) {
    return this.comments.update(commentId, body);
  }

  @Patch('comments/:commentId/resolve')
  async resolve(@Param('commentId') commentId: string) {
    return this.comments.resolve(commentId, true);
  }

  @Post('comments/:commentId/replies')
  async addReply(
    @Param('commentId') commentId: string,
    @Body(new ZodValidationPipe(createReplySchema)) body: CreateReplyInput,
  ) {
    let authorUserId: string | null = null;
    try {
      const cu = await this.auth.resolve();
      authorUserId = cu.userId;
    } catch {
      authorUserId = null;
    }
    return this.comments.addReply(commentId, authorUserId, body);
  }
}
