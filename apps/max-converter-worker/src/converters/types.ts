import type { PrismaClient } from '@viewmark/db';
import type { StorageAdapter } from '@viewmark/storage';
import type { Job } from 'bullmq';

export type MaxConversionJobData = {
  modelVersionId: string;
  processingJobId: string;
};

export type ConverterDeps = {
  job: Job<MaxConversionJobData>;
  prisma: PrismaClient;
  storage: StorageAdapter;
  env: NodeJS.ProcessEnv;
};

export type ConversionResult =
  | { status: 'CONVERTED'; processedKey: string; provider: string; metadata?: unknown }
  | { status: 'FAILED'; error: string };
