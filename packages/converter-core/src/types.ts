import type { PrismaClient } from '@viewmark/db';
import type { StorageAdapter } from '@viewmark/storage';
import type { Job } from 'bullmq';

/**
 * The shared contract every converter worker implements. A converter's whole
 * job is: take a ModelVersion whose `originalKey` points at a non-GLB source,
 * produce a GLB at `processedKey`, and hand the version off to the
 * model-processing queue (optimize → scene package → READY). Everything else
 * (state machine, queue handoff, retries) is owned by this package so the
 * per-format workers can't drift apart.
 */

/** BullMQ payload every conversion queue carries. */
export type ConversionJobData = {
  modelVersionId: string;
  processingJobId: string;
};

/** Dependencies a converter job handler receives from its worker `main`. */
export type ConverterJobDeps = {
  job: Job<ConversionJobData>;
  prisma: PrismaClient;
  storage: StorageAdapter;
  env: NodeJS.ProcessEnv;
};

/** What a conversion attempt resolves to (mirrors the MAX worker's shape). */
export type ConversionOutcome =
  | { status: 'CONVERTED'; processedKey: string; provider: string }
  | { status: 'FAILED'; error: string };
