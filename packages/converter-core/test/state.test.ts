import { describe, expect, it } from 'vitest';

import { markConverted, markConverting, markFailed } from '../src/state';

/**
 * The conversion state machine is the contract every converter worker (MAX,
 * DCC, future SketchUp/Rhino) shares — these tests pin the transitions and
 * metadata merging with an in-memory Prisma fake so the dashboard sees the
 * same lifecycle no matter which worker ran the job.
 */

type Row = Record<string, unknown>;

function makeFakePrisma() {
  const jobs = new Map<string, Row>();
  const versions = new Map<string, Row>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    processingJob: {
      findUnique: async ({ where }: { where: { id: string } }) => jobs.get(where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = { ...(jobs.get(where.id) ?? { id: where.id }) };
        for (const [k, v] of Object.entries(data)) {
          if (k === 'attempts' && typeof v === 'object' && v && 'increment' in v) {
            row.attempts = ((row.attempts as number) ?? 0) + (v as { increment: number }).increment;
          } else {
            row[k] = v;
          }
        }
        jobs.set(where.id, row);
        return row;
      },
    },
    modelVersion: {
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = { ...(versions.get(where.id) ?? { id: where.id }), ...data };
        versions.set(where.id, row);
        return row;
      },
    },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  return { prisma, jobs, versions };
}

describe('conversion state machine', () => {
  it('markConverting: job RUNNING + attempt count, version CONVERTING, context merged', async () => {
    const { prisma, jobs, versions } = makeFakePrisma();
    jobs.set('pj1', { id: 'pj1', metadata: { fromInit: true }, attempts: 0 });

    await markConverting(prisma, 'mv1', 'pj1', { mode: 'mock', platform: 'test' });

    const job = jobs.get('pj1')!;
    expect(job.status).toBe('RUNNING');
    expect(job.attempts).toBe(1);
    expect(job.metadata).toMatchObject({ fromInit: true, mode: 'mock', platform: 'test' });
    expect((job.metadata as Row).startedAt).toBeTruthy();
    expect(versions.get('mv1')).toMatchObject({ status: 'CONVERTING', errorMessage: null });
  });

  it('markConverted: job COMPLETED, version back to QUEUED with processedKey (handoff)', async () => {
    const { prisma, jobs, versions } = makeFakePrisma();
    jobs.set('pj1', { id: 'pj1', startedAt: new Date(Date.now() - 5000), metadata: {} });

    await markConverted(prisma, {
      modelVersionId: 'mv1',
      processingJobId: 'pj1',
      processedKey: 'projects/p/versions/mv1/processed.glb',
      provider: 'BLENDER_HEADLESS',
      contextPatch: { outputFileSize: 123 },
    });

    const job = jobs.get('pj1')!;
    expect(job.status).toBe('COMPLETED');
    expect((job.metadata as Row).outputFileSize).toBe(123);
    expect((job.metadata as Row).durationMs).toBeGreaterThanOrEqual(4000);
    const mv = versions.get('mv1')!;
    // NOT READY — the version re-enters model-processing for optimize+package.
    expect(mv.status).toBe('QUEUED');
    expect(mv.processedKey).toBe('projects/p/versions/mv1/processed.glb');
    expect(mv.conversionProvider).toBe('BLENDER_HEADLESS');
  });

  it('markFailed: both job and version FAILED with the message', async () => {
    const { prisma, jobs, versions } = makeFakePrisma();
    jobs.set('pj1', { id: 'pj1', metadata: {} });

    await markFailed(prisma, {
      modelVersionId: 'mv1',
      processingJobId: 'pj1',
      message: 'no converter for FBX on this worker',
    });

    expect(jobs.get('pj1')).toMatchObject({
      status: 'FAILED',
      errorMessage: 'no converter for FBX on this worker',
    });
    expect(versions.get('mv1')).toMatchObject({
      status: 'FAILED',
      errorMessage: 'no converter for FBX on this worker',
    });
  });
});
