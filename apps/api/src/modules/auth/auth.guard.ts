import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { processingActorId } from '@viewmark/db';
import { logCorrelation } from '@viewmark/observability';
import type { Request } from 'express';

import { AuthService, SESSION_COOKIE_NAME, type AuthenticatedRequestContext } from './auth.service';

/**
 * Apply with `@UseGuards(AuthGuard)` on controllers/handlers that must be
 * authenticated. Reads the session cookie, validates it server-side, and
 * stashes the resolved user on `req.user` for downstream guards and
 * {@link CurrentUserService}.
 *
 * Public routes (the share-link viewer, public asset URLs) intentionally
 * do NOT apply this guard. That keeps the failure mode "no cookie ⇒ no
 * 401 for public consumers" by construction.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithUser>();
    const ctx = await this.resolve(req);
    if (!ctx) throw new UnauthorizedException('Authentication required.');
    req.user = ctx;
    return true;
  }

  /**
   * Soft variant used by middleware-like contexts (e.g. logout, comments
   * from a public share viewer). Resolves a session if present, returns
   * null otherwise. Storage failures still propagate.
   */
  async tryResolve(req: RequestWithUser): Promise<AuthenticatedRequestContext | null> {
    const ctx = await this.resolve(req);
    if (ctx) req.user = ctx;
    return ctx;
  }

  private async resolve(req: Request): Promise<AuthenticatedRequestContext | null> {
    const raw = readSessionCookie(req);
    if (!raw) return null;
    const session = await this.auth.resolveSession(raw);
    const correlation = logCorrelation.getStore();
    if (session && correlation) correlation.actor_id = processingActorId(session.userId);
    return session;
  }
}

export type RequestWithUser = Request & { user?: AuthenticatedRequestContext };

function readSessionCookie(req: Request): string | null {
  // `cookie-parser` populates `req.cookies` as a plain object. The middleware
  // is registered globally in `main.ts` — if it's ever removed the value
  // shows up as undefined here, which gracefully resolves to "no session".
  const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  const value = cookies?.[SESSION_COOKIE_NAME];
  return typeof value === 'string' && value.length > 0 ? value : null;
}
