import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import type { AiSummaryRegenerateResponseDto } from '@viewmark/contracts';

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
export class AiSummaryController {
  constructor(private readonly aiSummary: AiSummaryService) {}

  @Post(':modelVersionId/ai-summary/regenerate')
  @HttpCode(200)
  regenerate(
    @Param('modelVersionId') modelVersionId: string,
  ): Promise<AiSummaryRegenerateResponseDto> {
    return this.aiSummary.regenerate(modelVersionId);
  }
}
