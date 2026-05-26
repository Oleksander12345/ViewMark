import { Module } from '@nestjs/common';

import { CurrentUserService } from './current-user.service';

/**
 * Placeholder auth module. For the MVP we resolve the "current user" from
 * env vars (DEV_USER_ID / DEV_WORKSPACE_ID) so the rest of the API can be
 * built against a stable identity. Swap in real auth (sessions, JWT, OAuth)
 * later without touching consumers — they depend on CurrentUserService.
 */
@Module({
  providers: [CurrentUserService],
  exports: [CurrentUserService],
})
export class AuthModule {}
