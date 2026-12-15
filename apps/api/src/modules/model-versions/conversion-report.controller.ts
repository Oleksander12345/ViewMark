import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import type { ConversionReportDto } from '@viewmark/contracts';

import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserService } from '../auth/current-user.service';
import { WorkspaceAccessService } from '../auth/workspace-access.service';
import { ConversionReportService } from './conversion-report.service';

/**
 * Dashboard-only endpoint that gathers everything a designer or operator
 * needs to triage a conversion, in one round-trip. Mounted separately from
 * the public model-versions controller because some fields here
 * (tempDir, command, scriptPath) must never leak into a viewer payload.
 */
@Controller('model-versions')
@UseGuards(AuthGuard)
export class ConversionReportController {
  constructor(
    private readonly service: ConversionReportService,
    private readonly auth: CurrentUserService,
    private readonly access: WorkspaceAccessService,
  ) {}

  @Get(':modelVersionId/conversion-report')
  async report(@Param('modelVersionId') modelVersionId: string): Promise<ConversionReportDto> {
    const { userId } = await this.auth.resolve();
    await this.access.assertModelVersion(userId, modelVersionId);
    return this.service.get(modelVersionId);
  }
}

export {
  pickArchive,
  pickMaterialNormalization,
  pickSplitExport,
  pickTextureDiagnostics,
  pickRelink,
} from './conversion-report.service';
