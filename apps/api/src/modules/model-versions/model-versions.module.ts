import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { FilesModule } from '../files/files.module';
import { ProcessingModule } from '../processing/processing.module';
import { ProjectsModule } from '../projects/projects.module';
import { ConversionReportController } from './conversion-report.controller';
import { ConversionReportService } from './conversion-report.service';
import { LocalUploadController } from './local-upload.controller';
import { ModelVersionsController } from './model-versions.controller';
import { ModelVersionsService } from './model-versions.service';
import { ProcessingTriggerController } from './processing-trigger.controller';
import { SceneAnalysisController } from './scene-analysis.controller';
import { SceneAnalysisService } from './scene-analysis.service';
import { UploadVersionsRepository } from './upload-versions.repository';

@Module({
  imports: [AuthModule, FilesModule, ProcessingModule, ProjectsModule],
  controllers: [
    ModelVersionsController,
    ProcessingTriggerController,
    ConversionReportController,
    SceneAnalysisController,
    LocalUploadController,
  ],
  providers: [
    ModelVersionsService,
    UploadVersionsRepository,
    ConversionReportService,
    SceneAnalysisService,
  ],
  exports: [ModelVersionsService],
})
export class ModelVersionsModule {}
