import { describe, expect, it } from 'vitest';

import {
  classifyExportFailure,
  createSplitPolicyConfig,
  planInitialExport,
  planRetryExport,
} from '../src/converters/split-policy';

const GB = 1024 ** 3;

describe('fidelity-first MAX split policy', () => {
  const config = createSplitPolicyConfig({});

  it('allows monolithic export for a small scene when off is requested', () => {
    expect(
      planInitialExport({ requestedStrategy: 'off', fileSizeBytes: GB - 1 }, config),
    ).toMatchObject({
      effectiveStrategy: 'off',
      reason: 'requested_off_safe',
      mergeFallbackEnabled: false,
    });
  });

  it('overrides off with selected at 1GB and uses 250-node batches', () => {
    expect(
      planInitialExport({ requestedStrategy: 'off', fileSizeBytes: GB }, config),
    ).toMatchObject({
      effectiveStrategy: 'selected',
      reason: 'large_scene_monolithic_blocked',
      batchSize: 250,
      mergeFallbackEnabled: true,
    });
  });

  it('prefers selected with 100-node batches at 2GB', () => {
    expect(
      planInitialExport({ requestedStrategy: 'auto', fileSizeBytes: 2 * GB }, config),
    ).toMatchObject({
      effectiveStrategy: 'selected',
      reason: 'very_large_scene_selected_first',
      batchSize: 100,
      mergeFallbackEnabled: true,
    });
  });

  it('respects an explicit merge override', () => {
    expect(
      planInitialExport({ requestedStrategy: 'merge', fileSizeBytes: 2 * GB }, config),
    ).toMatchObject({
      effectiveStrategy: 'merge',
      reason: 'explicit_merge',
      batchSize: 100,
    });
  });

  it('classifies exporter OOM and the known stack crash for merge fallback', () => {
    expect(classifyExportFailure({ exitCode: 1, exporterLog: 'ATF::OutOfMemoryException' })).toBe(
      'ATF_OUT_OF_MEMORY',
    );
    expect(classifyExportFailure({ exitCode: 3221225725 })).toBe('STACK_CRASH');
    expect(classifyExportFailure({ exitCode: 0, reportSuccess: false, producedParts: 0 })).toBe(
      'NO_OUTPUT',
    );
  });

  it('falls back selected to merge and reduces a failed merge batch once', () => {
    const selected = planInitialExport(
      { requestedStrategy: 'auto', fileSizeBytes: 2 * GB },
      config,
    );
    const merge = planRetryExport(selected, 'ATF_OUT_OF_MEMORY', config);
    expect(merge).toMatchObject({
      effectiveStrategy: 'merge',
      reason: 'selected_failed_atf_out_of_memory',
      batchSize: 100,
      fallbackTrigger: 'ATF_OUT_OF_MEMORY',
    });

    expect(planRetryExport(merge!, 'NO_OUTPUT', config)).toMatchObject({
      effectiveStrategy: 'merge',
      reason: 'merge_retry_reduced_batch',
      batchSize: 50,
    });
    expect(
      planRetryExport(planRetryExport(merge!, 'NO_OUTPUT', config)!, 'NO_OUTPUT', config),
    ).toBeNull();
  });
});
