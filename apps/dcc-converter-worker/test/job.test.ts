import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yazl from 'yazl';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { runDccConversionJob } from '../src/job';

/**
 * Orchestration tests for the DCC conversion job with in-memory fakes:
 * the happy path must download → convert (mock) → upload processed.glb →
 * markConverted (version back to QUEUED) → enqueue model-processing; the
 * failure paths must leave both the job and the version FAILED with a
 * useful message. No Redis/Postgres/CLI involved.
 */

const tmp = mkdtempSync(join(tmpdir(), 'vm-dcc-test-'));
const samplePath = join(tmp, 'sample.glb');
writeFileSync(samplePath, Buffer.from('glTF-sample-bytes'));

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

type Row = Record<string, unknown>;

function makeFakes(mv: Row) {
  const jobs = new Map<string, Row>([['pj1', { id: 'pj1', metadata: {} }]]);
  const versions = new Map<string, Row>([[mv.id as string, mv]]);
  const created: Row[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    modelVersion: {
      findUnique: async ({ where }: { where: { id: string } }) => versions.get(where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = { ...(versions.get(where.id) ?? { id: where.id }), ...data };
        versions.set(where.id, row);
        return row;
      },
    },
    processingJob: {
      findUnique: async ({ where }: { where: { id: string } }) => jobs.get(where.id) ?? null,
      create: async ({ data }: { data: Row }) => {
        const row = { id: `pj-new-${created.length}`, ...data };
        created.push(row);
        jobs.set(row.id as string, row);
        return row;
      },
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
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };

  const objects = new Map<string, Buffer>();
  objects.set(mv.originalKey as string, Buffer.from('source-bytes'));
  const storage = {
    get: async (key: string) => {
      const buf = objects.get(key);
      if (!buf) throw new Error(`no object: ${key}`);
      const { Readable } = await import('node:stream');
      return { body: Readable.from(buf), size: buf.byteLength };
    },
    put: async (input: { key: string; body: NodeJS.ReadableStream }) => {
      const chunks: Buffer[] = [];
      for await (const c of input.body) chunks.push(Buffer.from(c as Uint8Array));
      objects.set(input.key, Buffer.concat(chunks));
    },
    exists: async (key: string) => objects.has(key),
  };

  return { prisma, storage, jobs, versions, created, objects };
}

function makeMv(overrides: Row = {}): Row {
  return {
    id: 'mv1',
    projectId: 'p1',
    sourceFormat: 'FBX',
    status: 'QUEUED',
    originalKey: 'projects/p1/versions/mv1/original.fbx',
    originalSize: 12,
    processedKey: null,
    ...overrides,
  };
}

const bullJob = { data: { modelVersionId: 'mv1', processingJobId: 'pj1' } };

async function makeZip(files: Record<string, string>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  const chunks: Buffer[] = [];
  for (const [name, body] of Object.entries(files)) {
    zip.addBuffer(Buffer.from(body), name);
  }
  zip.end();
  return await new Promise((resolve, reject) => {
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
}

describe('runDccConversionJob', () => {
  beforeEach(() => {
    process.env.DCC_CONVERTER_MODE = 'mock';
    process.env.DCC_CONVERTER_MOCK_GLB_PATH = samplePath;
  });

  it('happy path: converts, uploads processed.glb, hands off to model-processing', async () => {
    const { prisma, storage, jobs, versions, objects } = makeFakes(makeMv());
    const handoffs: string[] = [];

    const result = await runDccConversionJob({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      job: bullJob as any,
      prisma,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      env: process.env,
      // Injected fake: the real one creates a BullMQ job (needs Redis).
      enqueue: async (_prisma, _conn, modelVersionId) => {
        handoffs.push(modelVersionId);
        return 'pj-handoff';
      },
    });

    expect(result.status).toBe('CONVERTED');
    // The GLB landed at the canonical processed key.
    expect(objects.has('projects/p1/versions/mv1/processed.glb')).toBe(true);
    // Conversion job completed; version re-queued for optimization.
    expect(jobs.get('pj1')).toMatchObject({ status: 'COMPLETED' });
    const mv = versions.get('mv1')!;
    expect(mv.processedKey).toBe('projects/p1/versions/mv1/processed.glb');
    expect(mv.conversionProvider).toBe('MOCK');
    expect(mv.status).toBe('QUEUED');
    // The model-processing handoff fired exactly once for this version.
    expect(handoffs).toEqual(['mv1']);
  });

  it('extracts OBJ_ARCHIVE before mock conversion and hands off to model-processing', async () => {
    const zip = await makeZip({
      'room.obj': 'mtllib room.mtl\no Cube\n',
      'room.mtl': 'newmtl mat\n',
    });
    const { prisma, storage, jobs, versions, objects } = makeFakes(
      makeMv({
        sourceFormat: 'OBJ_ARCHIVE',
        originalKey: 'projects/p1/versions/mv1/original.zip',
        originalSize: zip.byteLength,
      }),
    );
    objects.set('projects/p1/versions/mv1/original.zip', zip);
    const handoffs: string[] = [];

    const result = await runDccConversionJob({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      job: bullJob as any,
      prisma,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      env: process.env,
      enqueue: async (_prisma, _conn, modelVersionId) => {
        handoffs.push(modelVersionId);
        return 'pj-handoff';
      },
    });

    expect(result.status).toBe('CONVERTED');
    expect(versions.get('mv1')).toMatchObject({
      status: 'QUEUED',
      sourceFormat: 'OBJ_ARCHIVE',
      processedKey: 'projects/p1/versions/mv1/processed.glb',
    });
    expect(handoffs).toEqual(['mv1']);
    expect(jobs.get('pj1')).toMatchObject({ status: 'COMPLETED' });
    expect(objects.has('projects/p1/versions/mv1/processed.glb')).toBe(true);
  });

  it('fails the job (not the worker) when the mock sample is missing', async () => {
    process.env.DCC_CONVERTER_MOCK_GLB_PATH = join(tmp, 'nope.glb');
    const { prisma, storage, jobs, versions } = makeFakes(makeMv());

    await expect(
      runDccConversionJob({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        job: bullJob as any,
        prisma,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        storage: storage as any,
        env: process.env,
      }),
    ).rejects.toThrow(/not found/i);

    expect(jobs.get('pj1')).toMatchObject({ status: 'FAILED' });
    expect(versions.get('mv1')).toMatchObject({ status: 'FAILED' });
  });

  it('skips a version that is already READY with an existing asset', async () => {
    const { prisma, storage, jobs, objects } = makeFakes(
      makeMv({ status: 'READY', processedKey: 'projects/p1/versions/mv1/processed.glb' }),
    );
    objects.set('projects/p1/versions/mv1/processed.glb', Buffer.from('existing'));

    const result = await runDccConversionJob({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      job: bullJob as any,
      prisma,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      env: process.env,
    });

    expect(result.status).toBe('CONVERTED');
    expect(jobs.get('pj1')).toMatchObject({ status: 'COMPLETED' });
    expect((jobs.get('pj1')!.result as Row).skipped).toBe(true);
  });
});
