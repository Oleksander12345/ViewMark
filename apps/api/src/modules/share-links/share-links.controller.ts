import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { createShareLinkSchema, type CreateShareLinkInput } from '@viewmark/shared';
import type { Request, Response } from 'express';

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

  @Get('projects/:projectId/share-links')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'private, no-store')
  async list(@Param('projectId') projectId: string) {
    const { workspaceId } = await this.auth.resolve();
    return this.shareLinks.list(workspaceId, projectId);
  }

  @Patch('projects/:projectId/share-links/:shareId/revoke')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  async revoke(@Param('projectId') projectId: string, @Param('shareId') shareId: string) {
    const { workspaceId } = await this.auth.resolve();
    await this.shareLinks.revoke(workspaceId, projectId, shareId);
  }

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
  @Header('Cache-Control', 'private, no-store')
  async resolve(@Param('shareId') shareId: string) {
    return this.shareLinks.resolveForViewer(shareId);
  }

  @Get('share-links/:shareId/assets/:modelVersionId/*')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async readAsset(
    @Param('shareId') shareId: string,
    @Param('modelVersionId') modelVersionId: string,
    @Param('0') path: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const encoding =
      request.method === 'GET' &&
      !request.get('Range') &&
      request.acceptsEncodings('gzip', 'identity') === 'gzip'
        ? 'gzip'
        : 'identity';
    const asset = await this.shareLinks.readShareAsset(shareId, modelVersionId, path, encoding);
    response.vary('Accept-Encoding');
    if (asset.encoding === 'gzip') response.setHeader('Content-Encoding', 'gzip');
    return asset.file;
  }

  /**
   * Public paginated issues endpoint for the lazy-loading side panel.
   * Called after the first frame, not on initial load.
   * GET /share-links/:shareId/issues?page=1&pageSize=100
   */
  @Get('share-links/:shareId/issues')
  @Header('Cache-Control', 'private, no-store')
  async getIssues(
    @Param('shareId') shareId: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('pageSize', new DefaultValuePipe(100), ParseIntPipe) pageSize: number,
  ) {
    return this.shareLinks.getIssuesPage(
      shareId,
      Math.max(1, page),
      Math.max(1, Math.min(500, pageSize)),
    );
  }
}
