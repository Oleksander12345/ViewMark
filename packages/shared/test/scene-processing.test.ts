import { describe, expect, it } from 'vitest';

import {
  buildProcessingPlan,
  checkRuntimeMemorySafety,
  extractSceneMetadataFacts,
  memoryClassOf,
  resolveProcessingRoute,
  type SceneMetadataFacts,
} from '../src/scene-processing';

function pad4(buf: Buffer, padByte = 0x20): Buffer {
  const pad = (4 - (buf.length % 4)) % 4;
  return pad === 0 ? buf : Buffer.concat([buf, Buffer.alloc(pad, padByte)]);
}

function makeGlb(json: Record<string, unknown>, binLength = 16): Buffer {
  const jsonChunk = pad4(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const binChunk = pad4(Buffer.alloc(binLength), 0);
  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLength);
  out.writeUInt32LE(0x46546c67, 0); // glTF
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLength, 8);
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // JSON
  jsonChunk.copy(out, 20);
  const binHeader = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binHeader);
  out.writeUInt32LE(0x004e4942, binHeader + 4); // BIN\0
  binChunk.copy(out, binHeader + 8);
  return out;
}

function makeRangeReader(bytes: Buffer) {
  const calls: Array<{ start: number; length: number }> = [];
  return {
    calls,
    getRange: async (start: number, length: number) => {
      calls.push({ start, length });
      return bytes.subarray(start, start + length);
    },
  };
}

describe('extractSceneMetadataFacts', () => {
  it('extracts structural GLB facts through range reads without fetching the whole file', async () => {
    const glb = makeGlb({
      asset: { version: '2.0' },
      buffers: [{ byteLength: 16 }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 12, byteStride: 24 },
        { buffer: 0, byteOffset: 12, byteLength: 4 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      nodes: [{ mesh: 0 }],
      materials: [{}],
      images: [{ bufferView: 1, mimeType: 'image/png' }],
      textures: [{ source: 0 }],
    });
    const reader = makeRangeReader(glb);

    const facts = await extractSceneMetadataFacts({
      getRange: reader.getRange,
      source: { storageKey: 'models/small.glb', sizeBytes: glb.byteLength, format: 'glb' },
    });

    expect(facts.source).toMatchObject({
      storageKey: 'models/small.glb',
      sizeBytes: glb.byteLength,
      format: 'glb',
    });
    expect(facts.glb).toMatchObject({
      validHeader: true,
      version: 2,
      totalLength: glb.byteLength,
    });
    expect(facts.integrity?.declaredLengthMatchesActual).toBe(true);
    expect(facts.gltf).toMatchObject({
      assetVersion: '2.0',
      buffersCount: 1,
      bufferViewsCount: 2,
      accessorsCount: 2,
      meshesCount: 1,
      primitivesCount: 1,
      nodesCount: 1,
      materialsCount: 1,
      imagesCount: 1,
      texturesCount: 1,
    });
    expect(facts.geometry).toMatchObject({
      estimatedVertexCount: 3,
      estimatedIndexCount: 3,
      hasInterleavedBufferViews: true,
      hasSparseAccessors: false,
      hasDracoCompression: false,
      hasMeshoptCompression: false,
    });
    expect(facts.textures).toMatchObject({
      embeddedImageCount: 1,
      externalImageCount: 0,
      estimatedCompressedImageBytes: 4,
    });
    expect(reader.calls.some((call) => call.length === glb.byteLength)).toBe(false);
  });

  it('marks malformed GLB length as a high-confidence reject input', async () => {
    const glb = makeGlb({ asset: { version: '2.0' } });
    glb.writeUInt32LE(glb.byteLength + 64, 8);
    const reader = makeRangeReader(glb);

    const facts = await extractSceneMetadataFacts({
      getRange: reader.getRange,
      source: { sizeBytes: glb.byteLength, format: 'glb' },
    });
    const plan = buildProcessingPlan(facts);

    expect(facts.integrity?.declaredLengthMatchesActual).toBe(false);
    expect(facts.riskSignals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'glb.length_mismatch',
          severity: 'danger',
          confidence: 'high',
        }),
      ]),
    );
    expect(plan.decision).toBe('REJECT');
    expect(plan.optimizerPolicy).toBe('disallow_buffered');
  });

  it('routes sparse or compressed geometry to staged handling instead of treating it as safe', async () => {
    const glb = makeGlb({
      asset: { version: '2.0' },
      extensionsUsed: ['KHR_draco_mesh_compression'],
      buffers: [{ byteLength: 16 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 16 }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 100,
          type: 'VEC3',
          sparse: { count: 5, indices: {}, values: {} },
        },
      ],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0 },
              extensions: { KHR_draco_mesh_compression: { bufferView: 0 } },
            },
          ],
        },
      ],
    });
    const reader = makeRangeReader(glb);

    const facts = await extractSceneMetadataFacts({
      getRange: reader.getRange,
      source: { sizeBytes: glb.byteLength, format: 'glb' },
    });
    const plan = buildProcessingPlan(facts, { memoryBudgetMb: 512 });

    expect(facts.geometry?.hasSparseAccessors).toBe(true);
    expect(facts.geometry?.hasDracoCompression).toBe(true);
    expect(plan.decision).toBe('ROUTE_TO_HEAVY_QUEUE');
    expect(plan.optimizerPolicy).toBe('allow_buffered_if_budget');
    expect(plan.analyzerDepth).toBe('structural_only');
    expect(plan.reasonCodes).toEqual(
      expect.arrayContaining(['geometry.sparse_accessors', 'geometry.compressed']),
    );
  });
});

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function facts(over: Partial<SceneMetadataFacts> = {}): SceneMetadataFacts {
  return {
    schemaVersion: 1,
    estimateConfidence: 'high',
    source: { sizeBytes: 100 * MB, format: 'glb' },
    glb: { validHeader: true },
    integrity: { validJsonChunk: true, declaredLengthMatchesActual: true },
    geometry: {},
    textures: {},
    riskSignals: [],
    ...over,
  } as SceneMetadataFacts;
}

describe('buildProcessingPlan memory admission (C3)', () => {
  it('1: small safe file with enough RAM => FAST_IN_MEMORY (ALLOW)', () => {
    const plan = buildProcessingPlan(facts(), { memoryBudgetMb: 100_000 });
    expect(plan.decision).toBe('ALLOW');
    expect(plan.selectedProcessingPath).toBe('fast_in_memory');
    expect(plan.optimizerPolicy).not.toBe('require_external_merge');
  });

  it('2: 2GB file with enough RAM => FAST_IN_MEMORY (size alone never forces external merge)', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 2 * GB, format: 'glb' } }), {
      totalMemoryMb: 240_000,
      freeMemoryMb: 200_000,
    });
    expect(plan.selectedProcessingPath).toBe('fast_in_memory');
    expect(plan.optimizerPolicy).not.toBe('require_external_merge');
    expect(plan.reasonCodes).not.toContain('fast_path_memory_over_budget');
  });

  it('3: 5GB file with enough RAM => FAST_IN_MEMORY (size alone never forces external merge)', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 5 * GB, format: 'glb' } }), {
      totalMemoryMb: 240_000,
      freeMemoryMb: 200_000,
    });
    expect(plan.selectedProcessingPath).toBe('fast_in_memory');
    expect(plan.optimizerPolicy).not.toBe('require_external_merge');
  });

  it('4: 5GB file with insufficient RAM => EXTERNAL_MERGE_REQUIRED', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 5 * GB, format: 'glb' } }), {
      memoryBudgetMb: 20_000,
    });
    expect(plan.decision).toBe('ROUTE_TO_HEAVY_QUEUE');
    expect(plan.optimizerPolicy).toBe('require_external_merge');
    expect(plan.selectedProcessingPath).toBe('external_merge');
    expect(plan.reasonCodes).toContain('fast_path_memory_over_budget');
  });

  it('5: >5GB file => REQUIRE_MANUAL_OR_ASYNC_PROCESSING even with huge RAM', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 6 * GB, format: 'glb' } }), {
      memoryBudgetMb: 1_000_000,
    });
    expect(plan.decision).toBe('REQUIRE_MANUAL_OR_ASYNC_PROCESSING');
    expect(plan.selectedProcessingPath).toBe('manual_async');
    expect(plan.reasonCodes).toContain('scene.over_supported_size');
  });

  it('6: integrity failure => REJECT', () => {
    const plan = buildProcessingPlan(facts({ glb: { validHeader: false }, integrity: {} }), {
      memoryBudgetMb: 100_000,
    });
    expect(plan.decision).toBe('REJECT');
    expect(plan.optimizerPolicy).toBe('disallow_buffered');
    expect(plan.selectedProcessingPath).toBe('rejected');
  });

  it('7: compressed/sparse with enough RAM is not rejected and not external merge', () => {
    const plan = buildProcessingPlan(
      facts({
        estimateConfidence: 'medium',
        source: { sizeBytes: 200 * MB, format: 'glb' },
        geometry: { hasDracoCompression: true, hasSparseAccessors: true },
      }),
      { memoryBudgetMb: 100_000 },
    );
    expect(plan.decision).toBe('ROUTE_TO_HEAVY_QUEUE');
    expect(plan.optimizerPolicy).toBe('allow_buffered_if_budget');
    expect(plan.optimizerPolicy).not.toBe('require_external_merge');
    expect(plan.reasonCodes).toEqual(
      expect.arrayContaining(['geometry.compressed', 'geometry.sparse_accessors']),
    );
  });

  it('8: missing memory budget => explicit memory_budget_unknown, no external merge forced', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 2 * GB, format: 'glb' } }));
    expect(plan.reasonCodes).toContain('memory_budget_unknown');
    expect(plan.optimizerPolicy).not.toBe('require_external_merge');
    expect(plan.memoryAssessment?.budgetKnown).toBe(false);
    expect(plan.effectiveBudgetMb).toBeUndefined();
    expect(typeof plan.estimatedPeakMemoryMb).toBe('number');
  });

  it('9: low estimate confidence emits a conservative reason code', () => {
    const plan = buildProcessingPlan(
      facts({ estimateConfidence: 'low', source: { sizeBytes: 200 * MB, format: 'glb' } }),
      { memoryBudgetMb: 100_000 },
    );
    expect(plan.reasonCodes).toContain('memory_estimate_low_confidence');
  });

  it('10: plan carries diagnostics (peak, budget, decision, reasonCodes)', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 2 * GB, format: 'glb' } }), {
      memoryBudgetMb: 100_000,
    });
    expect(typeof plan.estimatedPeakMemoryMb).toBe('number');
    expect(typeof plan.effectiveBudgetMb).toBe('number');
    expect(plan.decision).toBeTruthy();
    expect(Array.isArray(plan.reasonCodes)).toBe(true);
    expect(plan.memoryAssessment).toMatchObject({ budgetKnown: true });
  });

  it('regression: a 100MB scene on a box with low free RAM but ample total stays FAST_IN_MEMORY', () => {
    // Reproduces the field bug: os.freemem() was ~1.5GB (busy dev box) while
    // total was 32GB. The budget must come from TOTAL−floor, not free, so a
    // small file is never routed to External Merge / REQUIRES_ATTENTION.
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 100 * MB, format: 'glb' } }), {
      totalMemoryMb: 32_000,
      freeMemoryMb: 1_500,
    });
    expect(plan.decision).toBe('ALLOW');
    expect(plan.selectedProcessingPath).toBe('fast_in_memory');
    expect(plan.optimizerPolicy).not.toBe('require_external_merge');
    expect(plan.reasonCodes).not.toContain('fast_path_memory_over_budget');
    expect(plan.effectiveBudgetMb).toBeGreaterThan(plan.estimatedPeakMemoryMb ?? 0);
  });
});

const FLAGS_OFF = { heavyLaneEnabled: false, externalMergeEnabled: false };
const FLAGS_ON = { heavyLaneEnabled: true, externalMergeEnabled: true };

describe('resolveProcessingRoute (C3 Phase 4)', () => {
  it('FAST_IN_MEMORY plan routes to the normal model-processing queue', () => {
    const plan = buildProcessingPlan(facts(), { memoryBudgetMb: 100_000 });
    const route = resolveProcessingRoute(plan, FLAGS_OFF);
    expect(route.action).toBe('process_fast');
    expect(route.queueName).toBe('model-processing');
  });

  it('EXTERNAL_MERGE_REQUIRED does not run the old/heavy path while disabled → requires_attention', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 5 * GB, format: 'glb' } }), {
      memoryBudgetMb: 20_000,
    });
    expect(plan.optimizerPolicy).toBe('require_external_merge');
    const route = resolveProcessingRoute(plan, FLAGS_OFF);
    expect(route.action).toBe('requires_attention');
    expect(route.reason).toBe('external_merge_required_but_unavailable');
    expect(route.queueName).toBeUndefined();
  });

  it('routes external merge to the dedicated heavy lane when the heavy lane is enabled', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 5 * GB, format: 'glb' } }), {
      memoryBudgetMb: 20_000,
    });
    const route = resolveProcessingRoute(plan, FLAGS_ON);
    expect(route.action).toBe('process_heavy');
    expect(route.queueName).toBe('model-processing-heavy');
  });

  it('runs External Merge inline on the normal queue when enabled without a heavy lane', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 5 * GB, format: 'glb' } }), {
      memoryBudgetMb: 20_000,
    });
    const route = resolveProcessingRoute(plan, {
      heavyLaneEnabled: false,
      externalMergeEnabled: true,
    });
    expect(route.action).toBe('process_fast');
    expect(route.reason).toBe('external_merge_inline');
    expect(route.queueName).toBe('model-processing');
  });

  it('>5GB stays requires_attention even with flags on', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 6 * GB, format: 'glb' } }), {
      memoryBudgetMb: 1_000_000,
    });
    expect(resolveProcessingRoute(plan, FLAGS_ON).action).toBe('requires_attention');
  });

  it('REJECT plan routes to reject', () => {
    const plan = buildProcessingPlan(facts({ glb: { validHeader: false }, integrity: {} }), {
      memoryBudgetMb: 100_000,
    });
    expect(resolveProcessingRoute(plan, FLAGS_OFF).action).toBe('reject');
  });

  it('is stateless — a second file is not blocked merely because a first exists', () => {
    const a = buildProcessingPlan(facts({ source: { sizeBytes: 2 * GB, format: 'glb' } }), {
      memoryBudgetMb: 100_000,
    });
    const b = buildProcessingPlan(facts({ source: { sizeBytes: 2 * GB, format: 'glb' } }), {
      memoryBudgetMb: 100_000,
    });
    expect(resolveProcessingRoute(a, FLAGS_OFF).action).toBe('process_fast');
    expect(resolveProcessingRoute(b, FLAGS_OFF).action).toBe('process_fast');
  });

  it('carries memoryClass + queueName for C1 metadata', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 2 * GB, format: 'glb' } }), {
      memoryBudgetMb: 100_000,
    });
    const route = resolveProcessingRoute(plan, FLAGS_OFF);
    expect(['small', 'medium', 'large', 'over_budget', 'unknown']).toContain(route.memoryClass);
    expect(route.queueName).toBe('model-processing');
  });
});

describe('checkRuntimeMemorySafety (C3 Phase 5)', () => {
  it('allows a safe start when free RAM covers the estimated peak', () => {
    const res = checkRuntimeMemorySafety(12_288, { freeMemoryMb: 200_000, totalMemoryMb: 240_000 });
    expect(res.safe).toBe(true);
    expect(res.reason).toBe('within_budget');
  });

  it('blocks an unsafe start when the estimated peak exceeds the budget', () => {
    const res = checkRuntimeMemorySafety(30_720, { memoryBudgetMb: 20_000 });
    expect(res.safe).toBe(false);
    expect(res.reason).toBe('insufficient_memory_budget_at_recheck');
  });

  it('cannot prove unsafe without a budget signal → allows + flags unknown', () => {
    const res = checkRuntimeMemorySafety(30_720, {});
    expect(res.safe).toBe(true);
    expect(res.reason).toBe('memory_budget_unknown');
  });

  it('low momentary free RAM does NOT block when total capacity is ample (regression)', () => {
    // 100MB scene → ~600MB peak; box has little free RAM right now but 32GB total.
    const res = checkRuntimeMemorySafety(600, { totalMemoryMb: 32_000, freeMemoryMb: 1_500 });
    expect(res.safe).toBe(true);
    expect(res.reason).toBe('within_budget');
  });
});

describe('memoryClassOf', () => {
  it('reports over_budget when the estimated peak exceeds the effective budget', () => {
    const plan = buildProcessingPlan(facts({ source: { sizeBytes: 5 * GB, format: 'glb' } }), {
      memoryBudgetMb: 20_000,
    });
    expect(memoryClassOf(plan)).toBe('over_budget');
  });

  it('reports unknown when no budget is known', () => {
    expect(memoryClassOf(buildProcessingPlan(facts()))).toBe('unknown');
  });
});
