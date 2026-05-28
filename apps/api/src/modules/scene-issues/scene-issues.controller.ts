import { Controller, Get, Param, Patch } from '@nestjs/common';

import { SceneIssuesService } from './scene-issues.service';

@Controller()
export class SceneIssuesController {
  constructor(private readonly issues: SceneIssuesService) {}

  @Get('model-versions/:modelVersionId/issues')
  list(@Param('modelVersionId') modelVersionId: string) {
    return this.issues.listByModelVersion(modelVersionId);
  }

  @Get('model-versions/:modelVersionId/issues/summary')
  summary(@Param('modelVersionId') modelVersionId: string) {
    return this.issues.summarize(modelVersionId);
  }

  @Patch('scene-issues/:issueId/resolve')
  resolve(@Param('issueId') issueId: string) {
    return this.issues.setStatus(issueId, 'RESOLVED');
  }

  @Patch('scene-issues/:issueId/ignore')
  ignore(@Param('issueId') issueId: string) {
    return this.issues.setStatus(issueId, 'IGNORED');
  }

  @Patch('scene-issues/:issueId/reopen')
  reopen(@Param('issueId') issueId: string) {
    return this.issues.setStatus(issueId, 'OPEN');
  }
}
