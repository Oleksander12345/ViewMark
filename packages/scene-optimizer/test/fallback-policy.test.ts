import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { quantize, reorder } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { afterAll, describe, expect, it } from 'vitest';

import type { OptimizerFallbackEvent, ProcessingPlan } from '@viewmark/shared';

import { optimizeGlbFile } from '../src';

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

async function writeMeshoptGlb(path: string): Promise<void> {
  await MeshoptEncoder.ready;
  const doc = makeTriangleDoc();
  await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize());
  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  const glb = await new NodeIO()
    .registerExtensions([EXTMeshoptCompression])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder })
    .writeBinary(doc);
  writeFileSync(path, glb);
}

const basePlan: ProcessingPlan = {
  schemaVersion: 1,
  decision: 'ALLOW',
  optimizerPolicy: 'allow_buffered_if_budget',
  analyzerDepth: 'full',
  workerProfile: 'default',
  reasonCodes: [],
};

describe('optimizeGlbFile fallback policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vm-fallback-policy-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('emits a structured event when streaming falls back to buffered mode', async () => {
    const path = join(dir, 'meshopt.glb');
    await writeMeshoptGlb(path);
    const events: OptimizerFallbackEvent[] = [];

    const result = await optimizeGlbFile(path, {
      streaming: true,
      processingPlan: basePlan,
      metadataFacts: { schemaVersion: 1, estimateConfidence: 'medium', riskSignals: [] },
      onFallbackEvent: (event) => events.push(event),
    });

    expect(result.manifest.chunks.length).toBeGreaterThan(0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'optimizer.buffered_fallback',
      severity: 'warning',
      plannedOptimizerMode: 'streaming',
      actualOptimizerMode: 'buffered',
      fallbackExpected: false,
      actionTaken: 'continued_buffered',
      optimizerPolicy: 'allow_buffered_if_budget',
    });
    expect(events[0]!.fallbackReason).toMatch(/Streaming optimize unsupported/);
  });

  it('blocks buffered fallback when the processing plan disallows it', async () => {
    const path = join(dir, 'meshopt-blocked.glb');
    await writeMeshoptGlb(path);
    const events: OptimizerFallbackEvent[] = [];

    await expect(
      optimizeGlbFile(path, {
        streaming: true,
        processingPlan: { ...basePlan, optimizerPolicy: 'disallow_buffered' },
        onFallbackEvent: (event) => events.push(event),
      }),
    ).rejects.toThrow(/buffered fallback blocked/i);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'optimizer.buffered_fallback',
      severity: 'error',
      actionTaken: 'blocked_by_policy',
      optimizerPolicy: 'disallow_buffered',
    });
  });

  it('does not continue buffered fallback when the estimated bytes exceed budget', async () => {
    const path = join(dir, 'meshopt-over-budget.glb');
    await writeMeshoptGlb(path);
    const events: OptimizerFallbackEvent[] = [];

    await expect(
      optimizeGlbFile(path, {
        streaming: true,
        processingPlan: { ...basePlan, memoryBudgetMb: 1 },
        metadataFacts: {
          schemaVersion: 1,
          source: { sizeBytes: 20 * 1024 * 1024, format: 'glb' },
          estimateConfidence: 'medium',
        },
        onFallbackEvent: (event) => events.push(event),
      }),
    ).rejects.toThrow(/buffered fallback blocked/i);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      severity: 'error',
      actionTaken: 'reroute_required',
      optimizerPolicy: 'allow_buffered_if_budget',
      memoryBudgetMb: 1,
    });
  });
});
