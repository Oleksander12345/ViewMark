import { Inject, Injectable, Scope, UnauthorizedException } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import type { Request } from 'express';

import { PrismaService } from '../prisma/prisma.service';
import {
  AuthService,
  SESSION_COOKIE_NAME,
  type AuthenticatedRequestContext,
} from './auth.service';

export type CurrentUser = {
  userId: string;
  email: string;
  /**
   * Default workspace for "list everything I can see" queries. Sourced
   * from the user's first membership (deterministic for now; explicit
   * picker lands later). Kept under both names so the original
   * `workspaceId` consumers (project/model-version/share-link controllers)
   * keep working without rewrites — they are the same value.
   */
  activeWorkspaceId: string;
  workspaceId: string;
};

/**
 * Replaces the old env-var placeholder. Resolves the authenticated user
 * from `req.user` (set by {@link AuthGuard}). If a controller calls this
 * without going through the guard the service falls back to reading the
 * cookie itself — handy for routes that are "auth-optional" (e.g. the
 * public comments POST, where an authenticated user becomes the author
 * but an anonymous public-viewer comment is still accepted).
 *
 * Dev fallback: ONLY if `NODE_ENV !== 'production'` AND
 * `ENABLE_DEV_AUTH_FALLBACK=true`. It returns the seeded dev user. This
 * is meant for fast local iteration; never set in deployed environments.
 */
@Injectable({ scope: Scope.REQUEST })
export class CurrentUserService {
  constructor(
    @Inject(REQUEST) private readonly request: Request,
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  async resolve(): Promise<CurrentUser> {
    const ctx = await this.context();
    if (ctx) return this.materialize(ctx);

    if (this.devFallbackEnabled()) {
      const fallback = await this.devFallback();
      if (fallback) return fallback;
    }
    throw new UnauthorizedException('Authentication required.');
  }

  /** Returns the resolved user if authenticated; null if not. Never throws. */
  async tryResolve(): Promise<CurrentUser | null> {
    const ctx = await this.context();
    if (ctx) return this.materialize(ctx);
    if (this.devFallbackEnabled()) {
      return this.devFallback();
    }
    return null;
  }

  private async context(): Promise<AuthenticatedRequestContext | null> {
    const req = this.request as Request & { user?: AuthenticatedRequestContext };
    if (req.user) return req.user;
    const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
    const raw = cookies?.[SESSION_COOKIE_NAME];
    if (typeof raw !== 'string' || raw.length === 0) return null;
    const ctx = await this.auth.resolveSession(raw);
    if (ctx) req.user = ctx;
    return ctx;
  }

  private async materialize(ctx: AuthenticatedRequestContext): Promise<CurrentUser> {
    if (!ctx.activeWorkspaceId) {
      // Shouldn't happen after register (we always create a workspace), but
      // be explicit if it ever does.
      throw new UnauthorizedException('User has no accessible workspace.');
    }
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: ctx.userId },
      select: { id: true, email: true },
    });
    return {
      userId: user.id,
      email: user.email,
      activeWorkspaceId: ctx.activeWorkspaceId,
      workspaceId: ctx.activeWorkspaceId,
    };
  }

  private devFallbackEnabled(): boolean {
    return (
      process.env.NODE_ENV !== 'production' &&
      process.env.ENABLE_DEV_AUTH_FALLBACK === 'true'
    );
  }

  private async devFallback(): Promise<CurrentUser | null> {
    const userId = process.env.DEV_USER_ID ?? 'dev-user';
    const workspaceId = process.env.DEV_WORKSPACE_ID ?? 'dev-workspace';
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      include: { user: { select: { id: true, email: true } } },
    });
    if (!membership) return null;
    return {
      userId: membership.user.id,
      email: membership.user.email,
      activeWorkspaceId: workspaceId,
      workspaceId,
    };
  }
}
