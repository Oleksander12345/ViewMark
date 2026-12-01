import { createHash, randomUUID } from 'node:crypto';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { AuthController } from '../src/modules/auth/auth.controller';
import { AuthGuard } from '../src/modules/auth/auth.guard';
import { AuthService, SESSION_COOKIE_NAME } from '../src/modules/auth/auth.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';

Reflect.defineMetadata('design:paramtypes', [AuthService], AuthGuard);
Reflect.defineMetadata('design:paramtypes', [AuthService, AuthGuard], AuthController);

let app: NestExpressApplication;
let db: PrismaService;
let baseUrl: string;

beforeAll(async () => {
  const configured = process.env.VIEWMARK_TEST_DATABASE_URL;
  if (!configured) throw new Error('VIEWMARK_TEST_DATABASE_URL is required');
  const url = new URL(configured);
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/viewmark_ci' ||
    url.username !== 'viewmark_ci' ||
    url.search ||
    url.hash
  ) {
    throw new Error('PostgreSQL integration requires the isolated loopback viewmark_ci database');
  }
  db = new PrismaService({ datasources: { db: { url: configured } } });

  @Module({
    controllers: [AuthController],
    providers: [AuthGuard, { provide: AuthService, useValue: new AuthService(db) }],
  })
  class IntegrationModule {}

  app = await NestFactory.create<NestExpressApplication>(IntegrationModule, { logger: false });
  app.use(cookieParser());
  await db.$connect();
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

it('creates a user, workspace and session on PostgreSQL, then revokes exactly one session', async () => {
  const email = randomUUID() + '@example.invalid';
  const credentials = { email, password: 'viewmark-integration-fixture' };

  async function signIn(route: 'register' | 'login') {
    const response = await fetch(baseUrl + '/auth/' + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(credentials),
    });
    expect(response.status).toBe(route === 'register' ? 201 : 200);
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    expect(cookie).toMatch(/^vm_session=[a-f0-9]{64}$/);
    await response.json();
    return cookie!;
  }

  const first = await signIn('register');
  const second = await signIn('login');
  const user = await db.user.findUniqueOrThrow({
    where: { email },
    include: { memberships: { include: { workspace: true } }, sessions: true },
  });
  expect(user.memberships).toHaveLength(1);
  expect(user.memberships[0]).toMatchObject({
    role: 'OWNER',
    workspace: { id: expect.any(String) },
  });
  const tokenHash = (cookie: string) =>
    createHash('sha256')
      .update(cookie.slice(SESSION_COOKIE_NAME.length + 1))
      .digest('hex');
  expect(user.sessions.map((session) => session.tokenHash)).toEqual(
    expect.arrayContaining([tokenHash(first), tokenHash(second)]),
  );

  expect((await fetch(baseUrl + '/auth/me', { headers: { cookie: first } })).status).toBe(200);
  const logout = await fetch(baseUrl + '/auth/logout', {
    method: 'POST',
    headers: { cookie: first },
  });
  expect(logout.status).toBe(204);
  expect(await db.userSession.findUnique({ where: { tokenHash: tokenHash(first) } })).toBeNull();
  expect((await fetch(baseUrl + '/auth/me', { headers: { cookie: first } })).status).toBe(401);
  expect((await fetch(baseUrl + '/auth/me', { headers: { cookie: second } })).status).toBe(200);
});
