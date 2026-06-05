import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { WorkspacesController } from './workspaces.controller';

/**
 * Workspaces module exposes the read-only memberships endpoint used by
 * the dashboard. Workspace creation is done implicitly by `/auth/register`
 * for the MVP; explicit CRUD lands later.
 */
@Module({
  imports: [AuthModule],
  controllers: [WorkspacesController],
})
export class WorkspacesModule {}
