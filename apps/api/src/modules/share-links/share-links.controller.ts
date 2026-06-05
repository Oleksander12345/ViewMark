import { Body, Controller, DefaultValuePipe, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { createShareLinkSchema, type CreateShareLinkInput } from '@viewmark/shared';

import { ZodValidationPipe } from '../../common/zod.pipe';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { ShareLinksService } from './share-links.service';

/**
 * Share-link controller is INTENTIONALLY split: the create endpoint is
 * gated (workspace-scoped), the resolve+issues endpoints stay public so
 * the viewer link works for clients without an account. This is the
 * single biggest correctness boundary in the file — keep the guards
 * where they are.
 */
@Controller()
export class ShareLinksController {
  constructor(
    private readonly shareLinks: ShareLinksService,
    private readonly auth: CurrentUserService,
  ) {}

  @Post('projects/:projectId/share-links')
  @UseGuards(AuthGuard)
  async create(
    @Param('projectId') projectId: string,
    @Body(new ZodValidationPipe(createShareLinkSchema)) body: CreateShareLinkInput,
  ) {
    const { workspaceId } = await this.auth.resolve();
    return this.shareLinks.create(workspaceId, projectId, body);
  }

  // Public endpoint: resolves a share link into the payload the viewer needs.
  // No auth check — this is the whole point of the share link.
  @Get('share-links/:shareId')
  async resolve(@Param('shareId') shareId: string) {
    return this.shareLinks.resolveForViewer(shareId);
  }

  /**
   * Public paginated issues endpoint for the lazy-loading side panel.
   * Called after the first frame, not on initial load.
   * GET /share-links/:shareId/issues?page=1&pageSize=100
   */
  @Get('share-links/:shareId/issues')
  async getIssues(
    @Param('shareId') shareId: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('pageSize', new DefaultValuePipe(100), ParseIntPipe) pageSize: number,
  ) {
    return this.shareLinks.getIssuesPage(shareId, Math.max(1, page), Math.min(500, pageSize));
  }
}
