import { describe, expect, it } from 'vitest';

import {
  ALL_QUEUE_NAMES,
  FORMAT_JOB_TYPE,
  JOB_NAMES,
  JOB_TYPE_ROUTES,
  MODEL_SOURCE_FORMATS,
  PROCESSING_JOB_TYPES,
  QUEUE_NAMES,
  routeForFormat,
} from '../src';

/**
 * The routing table is the single source of truth for "which pipeline does a
 * format take" — the API producer and capacity checks are driven by it. These
 * tests pin its completeness so adding a format/job type without wiring a
 * route fails CI instead of failing at upload time.
 */
describe('conversion routing table', () => {
  it('covers every source format', () => {
    for (const format of MODEL_SOURCE_FORMATS) {
      expect(FORMAT_JOB_TYPE[format], `missing route for ${format}`).toBeTruthy();
      expect(routeForFormat(format)).toBe(JOB_TYPE_ROUTES[FORMAT_JOB_TYPE[format]]);
    }
  });

  it('covers every job type with a queue + job name + retry policy', () => {
    for (const type of PROCESSING_JOB_TYPES) {
      const route = JOB_TYPE_ROUTES[type];
      expect(route.jobType).toBe(type);
      expect(route.queue.length).toBeGreaterThan(0);
      expect(route.jobName.length).toBeGreaterThan(0);
      expect(route.attempts).toBeGreaterThanOrEqual(1);
      expect(route.backoffDelayMs).toBeGreaterThan(0);
    }
  });

  it('routes native formats straight to model-processing', () => {
    expect(routeForFormat('GLB').queue).toBe(QUEUE_NAMES.MODEL_PROCESSING);
    expect(routeForFormat('GLTF').queue).toBe(QUEUE_NAMES.MODEL_PROCESSING);
  });

  it('routes MAX formats to the max-conversion queue', () => {
    expect(routeForFormat('MAX').queue).toBe(QUEUE_NAMES.MAX_CONVERSION);
    expect(routeForFormat('MAX_ARCHIVE').queue).toBe(QUEUE_NAMES.MAX_CONVERSION);
  });

  it('routes DCC formats to the dcc-conversion queue', () => {
    expect(routeForFormat('FBX').queue).toBe(QUEUE_NAMES.DCC_CONVERSION);
    expect(routeForFormat('OBJ').queue).toBe(QUEUE_NAMES.DCC_CONVERSION);
  });

  it('routes OBJ_ARCHIVE to the dcc-conversion queue', () => {
    expect(routeForFormat('OBJ_ARCHIVE').queue).toBe(QUEUE_NAMES.DCC_CONVERSION);
    expect(routeForFormat('OBJ_ARCHIVE').jobName).toBe(JOB_NAMES.CONVERT_DCC);
  });

  it('ALL_QUEUE_NAMES contains every routed queue (capacity checks iterate it)', () => {
    for (const type of PROCESSING_JOB_TYPES) {
      expect(ALL_QUEUE_NAMES).toContain(JOB_TYPE_ROUTES[type].queue);
    }
  });
});
