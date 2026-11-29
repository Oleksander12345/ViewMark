import { describe, expect, it } from 'vitest';

import { JOB_NAMES, MODEL_SOURCE_FORMATS, PROCESSING_JOB_TYPES, QUEUE_NAMES } from '../src/enums';
import { ALL_QUEUE_NAMES, FORMAT_JOB_TYPE, JOB_TYPE_ROUTES, routeForFormat } from '../src/routing';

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

  it('routes glTF archives to the worker that packs and processes glTF', () => {
    expect(routeForFormat('GLTF_ARCHIVE')).toMatchObject({
      jobType: 'MODEL_PROCESSING',
      queue: QUEUE_NAMES.MODEL_PROCESSING,
      jobName: JOB_NAMES.PROCESS_MODEL,
    });
  });

  it('uses the job name consumed by each worker', () => {
    expect(JOB_TYPE_ROUTES.MODEL_PROCESSING.jobName).toBe(JOB_NAMES.PROCESS_MODEL);
    expect(JOB_TYPE_ROUTES.MAX_CONVERSION.jobName).toBe(JOB_NAMES.CONVERT_MAX);
    expect(JOB_TYPE_ROUTES.DCC_CONVERSION.jobName).toBe(JOB_NAMES.CONVERT_DCC);
  });

  it('keeps the model and converter retry budgets distinct', () => {
    expect(JOB_TYPE_ROUTES.MODEL_PROCESSING).toMatchObject({ attempts: 3, backoffDelayMs: 5_000 });
    expect(JOB_TYPE_ROUTES.MAX_CONVERSION).toMatchObject({ attempts: 2, backoffDelayMs: 15_000 });
    expect(JOB_TYPE_ROUTES.DCC_CONVERSION).toMatchObject({ attempts: 2, backoffDelayMs: 15_000 });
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
