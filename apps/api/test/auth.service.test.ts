import { ConflictException, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../src/modules/auth/auth.service';
import type { PrismaService } from '../src/modules/prisma/prisma.service';

/**
 * AuthService is the one place where credentials get hashed, sessions
 * are minted, and tenancy is wired. We mock Prisma and assert against
 * the exact shape of calls — a regression here either silently leaks a
 * password hash, mints a guessable token, or skips the workspace.
 */
function makePrisma(): PrismaService {
  return {
    user: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
    },
    workspace: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    workspaceMember: {
      create: vi.fn(),
      findUnique: vi.fn(),
    },
    userSession: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    $transaction: vi.fn(async (cb) => cb({} as never)),
  } as unknown as PrismaService;
}

describe('AuthService.register', () => {
  let prisma: PrismaService;
  let auth: AuthService;

  beforeEach(() => {
    prisma = makePrisma();
    auth = new AuthService(prisma);
  });

  it('creates user, workspace, and OWNER membership in one transaction', async () => {
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    const tx = {
      user: {
        create: vi
          .fn()
          .mockResolvedValue({ id: 'u_1', email: 'a@b.co', name: null, createdAt: new Date() }),
      },
      workspace: {
        create: vi
          .fn()
          .mockResolvedValue({ id: 'w_1', name: "a@b.co's workspace", slug: 'a-b-co-s-workspace' }),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      workspaceMember: { create: vi.fn().mockResolvedValue({}) },
    };
    (prisma.$transaction as ReturnType<typeof vi.fn>).mockImplementation(
      async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    );
    (prisma.userSession.create as ReturnType<typeof vi.fn>).mockResolvedValue({});

    const result = await auth.register({ email: 'a@b.co', password: 'hunter22-strong' });

    expect(tx.user.create).toHaveBeenCalledOnce();
    expect(tx.workspace.create).toHaveBeenCalledOnce();
    expect(tx.workspaceMember.create).toHaveBeenCalledWith({
      data: { userId: 'u_1', workspaceId: 'w_1', role: 'OWNER' },
    });
    expect(result.payload.user.email).toBe('a@b.co');
    expect(result.payload.workspaces).toHaveLength(1);
    expect(result.payload.workspaces[0]!.role).toBe('OWNER');
    expect(result.session.token).toMatch(/^[a-f0-9]{64}$/);
  });

  it('hashes the password with bcrypt before persisting (never stores plaintext)', async () => {
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    let capturedHash: string | undefined;
    const tx = {
      user: {
        create: vi.fn().mockImplementation(({ data }: { data: { passwordHash: string } }) => {
          capturedHash = data.passwordHash;
          return Promise.resolve({ id: 'u_1', email: 'a@b.co', name: null, createdAt: new Date() });
        }),
      },
      workspace: {
        create: vi.fn().mockResolvedValue({ id: 'w_1', name: 'w', slug: 'w' }),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      workspaceMember: { create: vi.fn() },
    };
    (prisma.$transaction as ReturnType<typeof vi.fn>).mockImplementation(
      async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    );
    (prisma.userSession.create as ReturnType<typeof vi.fn>).mockResolvedValue({});

    await auth.register({ email: 'a@b.co', password: 'hunter22-strong' });

    expect(capturedHash).toBeDefined();
    expect(capturedHash).not.toBe('hunter22-strong');
    expect(await bcrypt.compare('hunter22-strong', capturedHash!)).toBe(true);
  });

  it('rejects duplicate email with 409', async () => {
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'existing' });
    await expect(
      auth.register({ email: 'taken@b.co', password: 'hunter22-strong' }),
    ).rejects.toThrow(ConflictException);
  });
});

describe('AuthService.login', () => {
  let prisma: PrismaService;
  let auth: AuthService;

  beforeEach(() => {
    prisma = makePrisma();
    auth = new AuthService(prisma);
  });

  it('rejects unknown email with the same 401 a wrong password yields', async () => {
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(auth.login({ email: 'ghost@b.co', password: 'whatever' })).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a wrong password with 401', async () => {
    const hash = await bcrypt.hash('correct-password', 4);
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'u_1',
      email: 'a@b.co',
      passwordHash: hash,
    });
    await expect(auth.login({ email: 'a@b.co', password: 'wrong-password' })).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects users with no password hash (legacy seed pre-auth)', async () => {
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'u_1',
      email: 'legacy@b.co',
      passwordHash: null,
    });
    await expect(auth.login({ email: 'legacy@b.co', password: 'anything' })).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('mints a session and returns the user payload on success', async () => {
    const hash = await bcrypt.hash('correct', 4);
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'u_1',
      email: 'a@b.co',
      passwordHash: hash,
    });
    (prisma.user.findUniqueOrThrow as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'u_1',
      email: 'a@b.co',
      name: null,
      createdAt: new Date(),
      memberships: [
        {
          role: 'OWNER',
          workspace: { id: 'w_1', name: 'My ws', slug: 'my-ws' },
        },
      ],
    });
    (prisma.userSession.create as ReturnType<typeof vi.fn>).mockResolvedValue({});

    const r = await auth.login({ email: 'a@b.co', password: 'correct' });
    expect(r.session.token).toMatch(/^[a-f0-9]{64}$/);
    expect(r.payload.workspaces).toHaveLength(1);
    expect(r.payload.activeWorkspaceId).toBe('w_1');
  });
});

describe('AuthService.resolveSession', () => {
  let prisma: PrismaService;
  let auth: AuthService;

  beforeEach(() => {
    prisma = makePrisma();
    auth = new AuthService(prisma);
  });

  it('returns null for missing/empty tokens (no DB hit, no throw)', async () => {
    await expect(auth.resolveSession(null)).resolves.toBeNull();
    await expect(auth.resolveSession('')).resolves.toBeNull();
    expect(prisma.userSession.findUnique).not.toHaveBeenCalled();
  });

  it('hashes the cookie token with SHA-256 before lookup (raw token never queried)', async () => {
    (prisma.userSession.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await auth.resolveSession('plain-token');
    const call = (prisma.userSession.findUnique as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.where.tokenHash).not.toBe('plain-token');
    // SHA-256 hex = 64 chars
    expect(call.where.tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('treats expired rows as anonymous + GCs them', async () => {
    (prisma.userSession.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 's_old',
      expiresAt: new Date(Date.now() - 1_000),
      user: { id: 'u_1', memberships: [] },
    });
    (prisma.userSession.delete as ReturnType<typeof vi.fn>).mockResolvedValue({});
    const r = await auth.resolveSession('expired-token');
    expect(r).toBeNull();
    expect(prisma.userSession.delete).toHaveBeenCalled();
  });

  it("resolves an active session with the user's first workspace as active", async () => {
    (prisma.userSession.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 's_1',
      expiresAt: new Date(Date.now() + 86_400_000),
      lastSeenAt: new Date(),
      user: {
        id: 'u_1',
        memberships: [{ workspaceId: 'w_first' }, { workspaceId: 'w_second' }],
      },
    });
    const r = await auth.resolveSession('valid-token');
    expect(r).toEqual({ userId: 'u_1', sessionId: 's_1', activeWorkspaceId: 'w_first' });
  });
});
