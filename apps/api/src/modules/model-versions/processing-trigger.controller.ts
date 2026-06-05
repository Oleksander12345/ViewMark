import { Controller, Param, Post, UseGuards } from '@nestjs/common';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspaceAccessService } from '../auth/workspace-access.service';
import { ModelVersionsService } from './model-versions.service';

/**
 * Separate controller so the reprocess endpoint stays close to model-versions
 * semantically without bloating the main controller.
 */
@Controller('model-versions')
@UseGuards(AuthGuard)
export class ProcessingTriggerController {
  constructor(
    private readonly modelVersions: ModelVersionsService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Post(':modelVersionId/reprocess')
  async reprocess(@Param('modelVersionId') modelVersionId: string) {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.modelVersions.reprocess(modelVersionId);
  }
}
