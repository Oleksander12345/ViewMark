import { describe, expect, it } from 'vitest';

import { modelProcessingQueueJobId, processingQueueJobId } from '../src';

describe('queue job ids', () => {
  it('builds BullMQ-safe stable ids for model-processing handoff jobs', () => {
    const id = modelProcessingQueueJobId('cmqev9tg600016r0uazfokcnl');

    expect(id).toBe('model-processing-cmqev9tg600016r0uazfokcnl');
    expect(id).not.toContain(':');
  });

  it('derives a distinct deterministic id per job type', () => {
    expect(processingQueueJobId('MODEL_PROCESSING', 'mv1')).toBe('model-processing-mv1');
    expect(processingQueueJobId('MAX_CONVERSION', 'mv1')).toBe('max-conversion-mv1');
    expect(processingQueueJobId('DCC_CONVERSION', 'mv1')).toBe('dcc-conversion-mv1');
    // model-processing alias agrees with the generic helper.
    expect(modelProcessingQueueJobId('mv1')).toBe(processingQueueJobId('MODEL_PROCESSING', 'mv1'));
    for (const t of ['MODEL_PROCESSING', 'MAX_CONVERSION', 'DCC_CONVERSION'] as const) {
      expect(processingQueueJobId(t, 'mv1')).not.toContain(':');
    }
  });
});
