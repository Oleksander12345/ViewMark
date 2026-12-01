import { Controller, Get, Header, Param, Query, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { ShareLinksService } from './share-links.service';

@Controller('projects/:projectId/preview')
@UseGuards(AuthGuard)
export class PreviewController {
  constructor(
    private readonly viewers: ShareLinksService,
    private readonly auth: CurrentUserService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async resolve(
    @Param('projectId') projectId: string,
    @Query('version') version?: string,
    @Query('issue') issue?: string,
  ) {
    const { workspaceId } = await this.auth.resolve();
    return this.viewers.resolveForPreview(workspaceId, projectId, version, issue);
  }

  @Get('assets/:modelVersionId/*')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async readAsset(
    @Param('projectId') projectId: string,
    @Param('modelVersionId') modelVersionId: string,
    @Param('0') path: string,
  ) {
    const { workspaceId } = await this.auth.resolve();
    return this.viewers.readPreviewAsset(workspaceId, projectId, modelVersionId, path);
  }
}
