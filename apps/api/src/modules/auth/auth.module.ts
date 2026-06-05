import { Global, Module } from '@nestjs/common';

import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { CurrentUserService } from './current-user.service';
import { WorkspaceAccessService } from './workspace-access.service';

/**
 * Authentication wiring. Real, session-cookie-based auth replaces the
 * previous DEV_USER_ID placeholder. Consumers depend on:
 *
 *   - {@link AuthGuard} — `@UseGuards(AuthGuard)` to gate a route.
 *   - {@link CurrentUserService} — request-scoped resolver for `userId`
 *     and `activeWorkspaceId`. Throws 401 if the request is anonymous
 *     (unless `ENABLE_DEV_AUTH_FALLBACK=true` in non-prod).
 *   - {@link WorkspaceAccessService} — `assertProject` / `assertModelVersion`
 *     / `assertComment` for tenancy checks inside services.
 *
 * `@Global()` so the guard + services are available to any module without
 * each one having to re-import AuthModule.
 */
@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, AuthGuard, CurrentUserService, WorkspaceAccessService],
  exports: [AuthService, AuthGuard, CurrentUserService, WorkspaceAccessService],
})
export class AuthModule {}
