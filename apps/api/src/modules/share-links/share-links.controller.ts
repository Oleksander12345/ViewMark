import { Body, Controller, DefaultValuePipe, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { createShareLinkSchema, type CreateShareLinkInput } from '@viewmark/shared';

import { ZodValidationPipe } from '../../common/zod.pipe';
import { CurrentUserService } from '../auth/current-user.service';
import { ShareLinksService } from './share-links.service';

@Controller()
export class ShareLinksController {
  constructor(
    private readonly shareLinks: ShareLinksService,
    private readonly auth: CurrentUserService,
  ) {}

  @Post('projects/:projectId/share-links')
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
