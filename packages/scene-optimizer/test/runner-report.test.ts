import { Readable } from 'node:stream';

import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { quantize, reorder } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { describe, expect, it } from 'vitest';

import type { ProcessingPlan, SceneMetadataFacts } from '@viewmark/shared';

import { runScenePackageBuild } from '../src';

function makeTriangleDoc(): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  doc.createScene('scene');
  const position = doc
    .createAccessor('position')
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const prim = doc.createPrimitive().setAttribute('POSITION', position);
  const mesh = doc.createMesh('mesh').addPrimitive(prim);
  doc.getRoot().listScenes()[0]!.addChild(doc.createNode('node').setMesh(mesh));
  return doc;
}

async function makeMeshoptGlb(): Promise<Buffer> {
  await MeshoptEncoder.ready;
  const doc = makeTriangleDoc();
  await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize());
  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  return Buffer.from(
    await new NodeIO()
      .registerExtensions([EXTMeshoptCompression])
      .registerDependencies({ 'meshopt.encoder': MeshoptEncoder })
      .writeBinary(doc),
  );
}

function makeStorage(sourceKey: string, source: Buffer) {
  const stored = new Map<string, Buffer>([[sourceKey, source]]);
  return {
    put: async ({ key, body, size }: { key: string; body: Buffer | Readable; size?: number }) => {
      if (Buffer.isBuffer(body)) {
        stored.set(key, body);
        return { key, size: size ?? body.byteLength };
      }
      const chunks: Buffer[] = [];
      for await (const chunk of body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }
      const bytes = Buffer.concat(chunks);
      stored.set(key, bytes);
      return { key, size: size ?? bytes.byteLength };
    },
    get: async (key: string) => {
      const bytes = stored.get(key);
      if (!bytes) throw new Error(`missing ${key}`);
      return { body: Readable.from([bytes]), size: bytes.byteLength };
    },
    getRange: async (key: string, start: number, length: number) => {
      const bytes = stored.get(key);
      if (!bytes) throw new Error(`missing ${key}`);
      return bytes.subarray(start, start + length);
    },
  };
}

function makePrisma() {
  let metadata: Record<string, unknown> = { existing: true };
  return {
    get metadata() {
      return metadata;
    },
    prisma: {
      modelVersion: {
        findUnique: async () => ({ metadata }),
        update: async ({ data }: { data: { metadata: Record<string, unknown> } }) => {
          metadata = data.metadata;
          return { metadata };
        },
      },
    },
  };
}

describe('runScenePackageBuild runtime report', () => {
  it('persists optimizer fallback events into ModelVersion metadata', async () => {
    const processedKey = 'projects/p/versions/v/processed.glb';
    const glb = await makeMeshoptGlb();
    const storage = makeStorage(processedKey, glb);
    const prismaStore = makePrisma();
    const facts: SceneMetadataFacts = {
      schemaVersion: 1,
      source: { storageKey: processedKey, sizeBytes: glb.byteLength, format: 'glb' },
      geometry: { hasMeshoptCompression: true },
      estimateConfidence: 'medium',
      riskSignals: [
        {
          code: 'geometry.compressed',
          severity: 'warning',
          confidence: 'high',
          message: 'Compressed geometry may require buffered fallback.',
        },
      ],
    };
    const plan: ProcessingPlan = {
      schemaVersion: 1,
      decision: 'ROUTE_TO_HEAVY_QUEUE',
      optimizerPolicy: 'allow_buffered_if_budget',
      analyzerDepth: 'structural_only',
      workerProfile: 'heavy',
      reasonCodes: ['geometry.compressed'],
    };

    const result = await runScenePackageBuild({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prisma: prismaStore.prisma as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: storage as any,
      modelVersionId: 'mv-report',
      processedKey,
      streaming: true,
      metadataFacts: facts,
      processingPlan: plan,
    });

    expect(result.ok).toBe(true);
    expect(prismaStore.metadata.runtimeProcessingReport).toMatchObject({
      optimizer: {
        plannedMode: 'streaming',
        actualMode: 'buffered',
        fallbackOccurred: true,
        fallbackEvents: [
          expect.objectContaining({
            event: 'optimizer.buffered_fallback',
            actionTaken: 'continued_buffered',
          }),
        ],
      },
      processingPlan: {
        decision: 'ROUTE_TO_HEAVY_QUEUE',
      },
    });
  });
});
