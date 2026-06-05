import { createHash, randomBytes } from 'node:crypto';

import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthSessionDto, WorkspaceDto, WorkspaceRoleDto } from '@viewmark/contracts';
import type { LoginInput, RegisterInput } from '@viewmark/shared';
import { Prisma, WorkspaceRole } from '@viewmark/db';
import bcrypt from 'bcryptjs';

import { PrismaService } from '../prisma/prisma.service';

/**
 * The session cookie carries the raw token; what lands on the DB is its
 * SHA-256 hash. That means a DB read (snapshot, backup, accidental log)
 * never yields a usable credential — an attacker would need both the row
 * and the original token. Lookup is still O(1) on the hash column.
 */
const SESSION_TOKEN_BYTES = 32;
const BCRYPT_COST = 12;
const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export const SESSION_COOKIE_NAME = 'vm_session';

export type CreatedSession = {
  token: string;
  expiresAt: Date;
};

export type AuthenticatedRequestContext = {
  userId: string;
  sessionId: string;
  activeWorkspaceId: string | null;
};

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // Register / login / logout
  // ---------------------------------------------------------------------------

  async register(input: RegisterInput): Promise<{
    session: CreatedSession;
    payload: AuthSessionDto;
  }> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      // 409 keeps the surface honest — the client renders "already registered,
      // try logging in" without leaking timing differences on a plain 400.
      throw new ConflictException('An account with that email already exists.');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
    const workspaceName = (input.workspaceName ?? deriveWorkspaceName(input)).trim();

    // Transaction: create user, workspace, owner membership atomically.
    // If any step fails the whole register is reverted — no half-formed tenants.
    const { user, workspace } = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { email, name: input.name?.trim() || null, passwordHash },
      });
      const w = await tx.workspace.create({
        data: {
          name: workspaceName,
          slug: await uniqueSlug(tx, workspaceName),
        },
      });
      await tx.workspaceMember.create({
        data: { userId: u.id, workspaceId: w.id, role: WorkspaceRole.OWNER },
      });
      return { user: u, workspace: w };
    });

    const session = await this.createSession(user.id);
    return {
      session,
      payload: {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          createdAt: user.createdAt.toISOString(),
        },
        workspaces: [
          {
            id: workspace.id,
            name: workspace.name,
            slug: workspace.slug,
            role: 'OWNER',
          },
        ],
        activeWorkspaceId: workspace.id,
      },
    };
  }

  async login(input: LoginInput): Promise<{
    session: CreatedSession;
    payload: AuthSessionDto;
  }> {
    const email = input.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Constant-ish-time mismatch: only run bcrypt when there is a hash to
    // compare against. Either branch returns the same 401 so callers cannot
    // distinguish "no such email" from "wrong password".
    const ok =
      user && user.passwordHash
        ? await bcrypt.compare(input.password, user.passwordHash)
        : false;
    if (!user || !ok) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const session = await this.createSession(user.id);
    const payload = await this.buildSessionPayload(user.id);
    return { session, payload };
  }

  async logout(sessionId: string | null): Promise<void> {
    if (!sessionId) return;
    await this.prisma.userSession
      .delete({ where: { id: sessionId } })
      .catch(() => {
        // Idempotent — double-logout from two tabs should not 500.
      });
  }

  // ---------------------------------------------------------------------------
  // Session validation (called per request from the guard)
  // ---------------------------------------------------------------------------

  /**
   * Resolve a raw session token from the cookie into a user context.
   * Returns null if the token is missing/expired/unknown — the caller
   * decides whether that's a 401 or just "not signed in yet".
   */
  async resolveSession(rawToken: string | null): Promise<AuthenticatedRequestContext | null> {
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const session = await this.prisma.userSession.findUnique({
      where: { tokenHash },
      include: {
        user: { include: { memberships: { orderBy: { createdAt: 'asc' } } } },
      },
    });
    if (!session) return null;
    if (session.expiresAt.getTime() < Date.now()) {
      // Garbage-collect lazily — we noticed an expired row, drop it.
      await this.prisma.userSession.delete({ where: { id: session.id } }).catch(() => {});
      return null;
    }

    // Bump lastSeenAt at most once per minute so a chatty dashboard doesn't
    // do an UPDATE on every request. (Fire-and-forget; failure is fine.)
    if (!session.lastSeenAt || Date.now() - session.lastSeenAt.getTime() > 60_000) {
      this.prisma.userSession
        .update({ where: { id: session.id }, data: { lastSeenAt: new Date() } })
        .catch(() => {});
    }

    const memberships = session.user.memberships;
    return {
      userId: session.user.id,
      sessionId: session.id,
      activeWorkspaceId: memberships[0]?.workspaceId ?? null,
    };
  }

  async me(userId: string): Promise<AuthSessionDto> {
    return this.buildSessionPayload(userId);
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private async createSession(userId: string): Promise<CreatedSession> {
    const token = randomBytes(SESSION_TOKEN_BYTES).toString('hex');
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + DEFAULT_SESSION_TTL_MS);
    await this.prisma.userSession.create({
      data: { userId, tokenHash, expiresAt },
    });
    return { token, expiresAt };
  }

  private async buildSessionPayload(userId: string): Promise<AuthSessionDto> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        memberships: {
          orderBy: { createdAt: 'asc' },
          include: { workspace: true },
        },
      },
    });
    const workspaces: WorkspaceDto[] = user.memberships.map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      slug: m.workspace.slug,
      role: m.role as WorkspaceRoleDto,
    }));
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        createdAt: user.createdAt.toISOString(),
      },
      workspaces,
      activeWorkspaceId: workspaces[0]?.id ?? null,
    };
  }
}

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function deriveWorkspaceName(input: RegisterInput): string {
  if (input.name) return `${input.name}'s workspace`;
  const localPart = input.email.split('@')[0] ?? 'My';
  return `${localPart}'s workspace`;
}

async function uniqueSlug(tx: Prisma.TransactionClient, name: string): Promise<string> {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'workspace';
  let candidate = base;
  for (let n = 1; n < 1_000; n++) {
    const collision = await tx.workspace.findUnique({ where: { slug: candidate } });
    if (!collision) return candidate;
    candidate = `${base}-${n}`;
  }
  // Last resort: random suffix. Collision after 1k attempts is functionally impossible.
  return `${base}-${randomBytes(4).toString('hex')}`;
}
