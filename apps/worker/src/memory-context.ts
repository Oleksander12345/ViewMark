import { freemem, totalmem } from 'node:os';

import type { ProcessingPlanOptions, ProcessingRouteFlags } from '@viewmark/shared';

const MB = 1024 * 1024;

/** Injectable so tests can supply deterministic memory figures. */
export type MemorySampler = { totalmem: () => number; freemem: () => number };

/**
 * Build the memory-admission inputs for `buildProcessingPlan` from env +
 * a runtime RAM snapshot taken at the start of processing (admission time).
 *
 * Env knobs (all optional; sensible defaults live in scene-processing.ts):
 *   VIEWMARK_WORKER_MEMORY_BUDGET_MB   hard cap on the fast-path budget
 *   VIEWMARK_SYSTEM_MEMORY_FLOOR_MB    reserved for OS/API/PG/Redis/MinIO
 *   VIEWMARK_FAST_PATH_SAFETY_RATIO    fraction of budget treated as safe
 *   VIEWMARK_MAX_SUPPORTED_SCENE_SIZE_MB  official supported size (>it → manual)
 *
 * NOTE (Phase 1 residual risk): this snapshot is taken at job start, not at the
 * exact moment of peak allocation. Free RAM can drop afterwards (other jobs,
 * PG/Redis/MinIO growth). Worker-side recheck + cgroup/watchdog enforcement are
 * deferred to later C3 phases.
 */
export function readMemoryAdmissionContext(
  env: NodeJS.ProcessEnv,
  sampler: MemorySampler = { totalmem, freemem },
): ProcessingPlanOptions {
  const memoryBudgetMb = parsePositiveInt(env.VIEWMARK_WORKER_MEMORY_BUDGET_MB);
  const systemFloorMb = parsePositiveInt(env.VIEWMARK_SYSTEM_MEMORY_FLOOR_MB);
  const fastPathSafetyRatio = parsePositiveFloat(env.VIEWMARK_FAST_PATH_SAFETY_RATIO);
  const maxSupportedSceneSizeMb = parsePositiveInt(env.VIEWMARK_MAX_SUPPORTED_SCENE_SIZE_MB);
  return {
    totalMemoryMb: Math.floor(sampler.totalmem() / MB),
    freeMemoryMb: Math.floor(sampler.freemem() / MB),
    ...(memoryBudgetMb !== undefined ? { memoryBudgetMb } : {}),
    ...(systemFloorMb !== undefined ? { systemFloorMb } : {}),
    ...(fastPathSafetyRatio !== undefined ? { fastPathSafetyRatio } : {}),
    ...(maxSupportedSceneSizeMb !== undefined ? { maxSupportedSceneSizeMb } : {}),
  };
}

/**
 * Heavy-lane / External-Merge feature flags. Both default OFF: until a safe
 * External Merge executor exists, external-merge-required scenes resolve to
 * requires-attention rather than running the old unsafe in-memory path.
 */
export function readProcessingRouteFlags(env: NodeJS.ProcessEnv): ProcessingRouteFlags {
  return {
    heavyLaneEnabled: parseBoolean(env.VIEWMARK_HEAVY_LANE_ENABLED, false),
    externalMergeEnabled: parseBoolean(env.VIEWMARK_EXTERNAL_MERGE_ENABLED, false),
  };
}

/** Worker-side recheck toggle (default on). */
export function isMemoryRecheckEnabled(env: NodeJS.ProcessEnv): boolean {
  return parseBoolean(env.VIEWMARK_MEMORY_RECHECK_ENABLED, true);
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  const v = raw.toLowerCase();
  if (v === 'true' || v === '1' || v === 'on') return true;
  if (v === 'false' || v === '0' || v === 'off') return false;
  return fallback;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

function parsePositiveFloat(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
