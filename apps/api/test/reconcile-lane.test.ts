import { describe, expect, it } from 'vitest';

import { resolveReconcileLane } from '../src/modules/processing/reconciler.service';

describe('resolveReconcileLane', () => {
  it('keeps a normal model-processing job on the default queue', () => {
    const lane = resolveReconcileLane({ type: 'MODEL_PROCESSING', metadata: null });
    expect(lane.queueName).toBe('model-processing');
    expect(lane.jobName).toBe('process-model');
  });

  it('re-enqueues a handed-off heavy job onto the heavy queue (not the default)', () => {
    const lane = resolveReconcileLane({
      type: 'MODEL_PROCESSING',
      metadata: { queueName: 'model-processing-heavy', lane: 'heavy' },
    });
    expect(lane.queueName).toBe('model-processing-heavy');
    // Heavy lane still runs the model-processing job with its retry policy.
    expect(lane.jobName).toBe('process-model');
    expect(lane.attempts).toBeGreaterThan(0);
  });

  it('routes a MAX conversion job to the max-conversion queue', () => {
    const lane = resolveReconcileLane({ type: 'MAX_CONVERSION', metadata: null });
    expect(lane.queueName).toBe('max-conversion');
  });

  it('ignores a non-string / unknown persisted queue name', () => {
    expect(resolveReconcileLane({ type: 'MODEL_PROCESSING', metadata: { queueName: 42 } }).queueName).toBe(
      'model-processing',
    );
    expect(resolveReconcileLane({ type: 'MODEL_PROCESSING', metadata: 'oops' }).queueName).toBe(
      'model-processing',
    );
  });
});
