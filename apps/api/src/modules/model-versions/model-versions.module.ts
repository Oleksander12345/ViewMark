import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { FilesModule } from '../files/files.module';
import { ProcessingModule } from '../processing/processing.module';
import { ProjectsModule } from '../projects/projects.module';
import { ModelVersionsController } from './model-versions.controller';
import { ModelVersionsService } from './model-versions.service';
import { ProcessingTriggerController } from './processing-trigger.controller';

@Module({
  imports: [AuthModule, FilesModule, ProcessingModule, ProjectsModule],
  controllers: [ModelVersionsController, ProcessingTriggerController],
  providers: [ModelVersionsService],
  exports: [ModelVersionsService],
})
export class ModelVersionsModule {}
