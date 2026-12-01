import {
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspaceAccessService } from '../auth/workspace-access.service';
import { SceneIssuesService } from './scene-issues.service';

@Controller()
@UseGuards(AuthGuard)
export class SceneIssuesController {
  constructor(
    private readonly issues: SceneIssuesService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Get('model-versions/:modelVersionId/issues')
  async list(@Param('modelVersionId') modelVersionId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.issues.listByModelVersion(modelVersionId);
  }

  @Get('model-versions/:modelVersionId/issues/page')
  async listPaginated(
    @Param('modelVersionId') modelVersionId: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.issues.listByModelVersionPaginated(modelVersionId, { limit, offset });
  }

  @Get('model-versions/:modelVersionId/issues/summary')
  async summary(@Param('modelVersionId') modelVersionId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.issues.summarize(modelVersionId);
  }

  @Patch('scene-issues/:issueId/resolve')
  async resolve(@Param('issueId') issueId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertSceneIssue(userId, issueId);
    return this.issues.setStatus(issueId, 'RESOLVED');
  }

  @Patch('scene-issues/:issueId/ignore')
  async ignore(@Param('issueId') issueId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertSceneIssue(userId, issueId);
    return this.issues.setStatus(issueId, 'IGNORED');
  }

  @Patch('scene-issues/:issueId/reopen')
  async reopen(@Param('issueId') issueId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertSceneIssue(userId, issueId);
    return this.issues.setStatus(issueId, 'OPEN');
  }
}
