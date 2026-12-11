import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';
export * from './processing-events';
export * from './processing-context';
export * from './heartbeat';

declare global {
  var __viewmarkPrisma: PrismaClient | undefined;
}

export const prisma: PrismaClient =
  global.__viewmarkPrisma ??
  new PrismaClient({
    log: process.env.PRISMA_LOG === 'true' ? ['query', 'error', 'warn'] : ['error', 'warn'],
  });

if (process.env.NODE_ENV !== 'production') {
  global.__viewmarkPrisma = prisma;
}
