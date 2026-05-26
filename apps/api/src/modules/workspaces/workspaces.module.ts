import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';

// Workspaces is intentionally minimal for the MVP — the dev workspace is
// created by the seed script. Real workspace CRUD will land with real auth.
@Module({
  imports: [AuthModule],
})
export class WorkspacesModule {}
