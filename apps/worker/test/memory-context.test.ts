import { describe, expect, it } from 'vitest';

import {
  isMemoryRecheckEnabled,
  readMemoryAdmissionContext,
  readProcessingRouteFlags,
} from '../src/memory-context';

const sampler = {
  totalmem: () => 240_000 * 1024 * 1024,
  freemem: () => 200_000 * 1024 * 1024,
};

describe('readMemoryAdmissionContext', () => {
  it('reports the runtime RAM snapshot in MB and omits unset env knobs', () => {
    const ctx = readMemoryAdmissionContext({}, sampler);
    expect(ctx.totalMemoryMb).toBe(240_000);
    expect(ctx.freeMemoryMb).toBe(200_000);
    expect(ctx.memoryBudgetMb).toBeUndefined();
    expect(ctx.systemFloorMb).toBeUndefined();
    expect(ctx.fastPathSafetyRatio).toBeUndefined();
    expect(ctx.maxSupportedSceneSizeMb).toBeUndefined();
  });

  it('parses configured env knobs', () => {
    const ctx = readMemoryAdmissionContext(
      {
        VIEWMARK_WORKER_MEMORY_BUDGET_MB: '70000',
        VIEWMARK_SYSTEM_MEMORY_FLOOR_MB: '16384',
        VIEWMARK_FAST_PATH_SAFETY_RATIO: '0.7',
        VIEWMARK_MAX_SUPPORTED_SCENE_SIZE_MB: '10240',
      } as NodeJS.ProcessEnv,
      sampler,
    );
    expect(ctx).toMatchObject({
      memoryBudgetMb: 70_000,
      systemFloorMb: 16_384,
      fastPathSafetyRatio: 0.7,
      maxSupportedSceneSizeMb: 10_240,
    });
  });

  it('ignores garbage / non-positive env values', () => {
    const ctx = readMemoryAdmissionContext(
      {
        VIEWMARK_WORKER_MEMORY_BUDGET_MB: 'abc',
        VIEWMARK_FAST_PATH_SAFETY_RATIO: '-1',
      } as NodeJS.ProcessEnv,
      sampler,
    );
    expect(ctx.memoryBudgetMb).toBeUndefined();
    expect(ctx.fastPathSafetyRatio).toBeUndefined();
  });
});

describe('readProcessingRouteFlags', () => {
  it('defaults both flags off (external merge unavailable → requires-attention)', () => {
    expect(readProcessingRouteFlags({})).toEqual({
      heavyLaneEnabled: false,
      externalMergeEnabled: false,
    });
  });

  it('parses enabled flags', () => {
    expect(
      readProcessingRouteFlags({
        VIEWMARK_HEAVY_LANE_ENABLED: 'true',
        VIEWMARK_EXTERNAL_MERGE_ENABLED: '1',
      } as NodeJS.ProcessEnv),
    ).toEqual({ heavyLaneEnabled: true, externalMergeEnabled: true });
  });
});

describe('isMemoryRecheckEnabled', () => {
  it('defaults on', () => {
    expect(isMemoryRecheckEnabled({})).toBe(true);
  });

  it('can be disabled', () => {
    expect(
      isMemoryRecheckEnabled({ VIEWMARK_MEMORY_RECHECK_ENABLED: 'false' } as NodeJS.ProcessEnv),
    ).toBe(false);
  });
});
