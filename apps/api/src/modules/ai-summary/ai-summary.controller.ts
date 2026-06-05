import { Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import type { AiSummaryRegenerateResponseDto } from '@viewmark/contracts';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspaceAccessService } from '../auth/workspace-access.service';
import { AiSummaryService } from './ai-summary.service';

/**
 * Dashboard-only endpoint. NOT exposed in the public viewer payload — see
 * `apps/api/src/modules/share-links/share-links.service.ts`, which
 * filters out `ai.summary` issues entirely.
 *
 * Cost note: each call is a billed Anthropic request. Wire any future
 * abuse protection (rate-limit, role check) here.
 */
@Controller('model-versions')
@UseGuards(AuthGuard)
export class AiSummaryController {
  constructor(
    private readonly aiSummary: AiSummaryService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Post(':modelVersionId/ai-summary/regenerate')
  @HttpCode(200)
  async regenerate(
    @Param('modelVersionId') modelVersionId: string,
  ): Promise<AiSummaryRegenerateResponseDto> {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.aiSummary.regenerate(modelVersionId);
  }
}
