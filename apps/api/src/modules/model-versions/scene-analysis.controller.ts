import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import type { SceneAnalysisResponseDto } from '@viewmark/contracts';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspaceAccessService } from '../auth/workspace-access.service';
import { SceneAnalysisService } from './scene-analysis.service';

/**
 * Dashboard-only endpoint that exposes
 * `ModelVersion.metadata.sceneAnalysis`. Always returns 200 (with
 * `available: false` when the field isn't there) so the dashboard can
 * distinguish "not analyzed yet" from a 4xx caused by an unrelated bug.
 *
 * Never embedded in the public viewer payload — see
 * `ViewerPayloadDto` in `@viewmark/contracts` for the safe surface.
 */
@Controller('model-versions')
@UseGuards(AuthGuard)
export class SceneAnalysisController {
  constructor(
    private readonly service: SceneAnalysisService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Get(':modelVersionId/scene-analysis')
  async get(@Param('modelVersionId') modelVersionId: string): Promise<SceneAnalysisResponseDto> {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.service.get(modelVersionId);
  }
}
