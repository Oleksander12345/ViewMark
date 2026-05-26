import { Controller, Param, Post } from '@nestjs/common';

import { ModelVersionsService } from './model-versions.service';

/**
 * Separate controller so the reprocess endpoint stays close to model-versions
 * semantically without bloating the main controller.
 */
@Controller('model-versions')
export class ProcessingTriggerController {
  constructor(private readonly modelVersions: ModelVersionsService) {}

  @Post(':modelVersionId/reprocess')
  async reprocess(@Param('modelVersionId') modelVersionId: string) {
    return this.modelVersions.reprocess(modelVersionId);
  }
}
