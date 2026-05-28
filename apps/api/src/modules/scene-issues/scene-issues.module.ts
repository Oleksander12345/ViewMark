import { Module } from '@nestjs/common';

import { SceneIssuesController } from './scene-issues.controller';
import { SceneIssuesService } from './scene-issues.service';

@Module({
  controllers: [SceneIssuesController],
  providers: [SceneIssuesService],
  exports: [SceneIssuesService],
})
export class SceneIssuesModule {}
