import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { HealthController } from './common/health.controller';
import { ApiTelemetryLifecycle, MetricsController } from './common/observability';

import { AiSummaryModule } from './modules/ai-summary/ai-summary.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { CommentsModule } from './modules/comments/comments.module';
import { FilesModule } from './modules/files/files.module';
import { ModelVersionsModule } from './modules/model-versions/model-versions.module';
import { PrismaModule } from './modules/prisma/prisma.module';
import { ProcessingModule } from './modules/processing/processing.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { SceneIssuesModule } from './modules/scene-issues/scene-issues.module';
import { ShareLinksModule } from './modules/share-links/share-links.module';
import { StorageModule } from './modules/storage/storage.module';
import { WorkspacesModule } from './modules/workspaces/workspaces.module';

@Module({
  controllers: [HealthController, MetricsController],
  providers: [ApiTelemetryLifecycle],
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    StorageModule,
    AuthModule,
    WorkspacesModule,
    ProjectsModule,
    ModelVersionsModule,
    FilesModule,
    CommentsModule,
    ShareLinksModule,
    ProcessingModule,
    SceneIssuesModule,
    AiSummaryModule,
    BillingModule,
  ],
})
export class AppModule {}
