export type SplitStrategy = 'off' | 'selected' | 'merge' | 'auto';

export type ExportFailureTrigger =
  | 'ATF_OUT_OF_MEMORY'
  | 'STACK_CRASH'
  | 'PROCESS_CRASH'
  | 'TIMEOUT'
  | 'MEMORY_WATCHDOG'
  | 'REPORT_FAILED'
  | 'NO_OUTPUT'
  | 'UNKNOWN';

export type SplitPolicyConfig = {
  monolithicMaxFileSizeBytes: number;
  monolithicMaxObjects: number;
  selectedBatchSize: number;
  selectedBatchSize2Gb: number;
  mergeFallbackEnabled: boolean;
  mergeBatchSize: number;
  reducedMergeBatchSize: number;
  forceSplitAfterAtfOom: boolean;
  forceMergeAfterSelectedOom: boolean;
  forceMergeAfterStackCrash: boolean;
};

export type ExportPlan = {
  requestedStrategy: SplitStrategy;
  effectiveStrategy: Exclude<SplitStrategy, 'auto'>;
  reason: string;
  batchSize: number;
  mergeFallbackEnabled: boolean;
  fallbackTrigger?: ExportFailureTrigger;
  retryLevel: 0 | 1 | 2;
};

const MB = 1024 ** 2;
const GB = 1024 ** 3;

export function createSplitPolicyConfig(env: NodeJS.ProcessEnv): SplitPolicyConfig {
  const monolithicMb = readPositiveNumber(
    env.MAX_MONOLITHIC_MAX_FILE_SIZE_MB ?? env.MAX_SELECTED_SPLIT_THRESHOLD_MB,
    1024,
  );
  return {
    monolithicMaxFileSizeBytes: monolithicMb * MB,
    monolithicMaxObjects: readPositiveInt(env.MAX_MONOLITHIC_MAX_OBJECTS, 5000),
    selectedBatchSize: readPositiveInt(
      env.MAX_SELECTED_SPLIT_BATCH_SIZE ?? env.MAX_SPLIT_BATCH_NODES,
      250,
    ),
    selectedBatchSize2Gb: readPositiveInt(env.MAX_SELECTED_SPLIT_BATCH_SIZE_2GB, 100),
    mergeFallbackEnabled: readBoolean(env.MAX_MERGE_SPLIT_FALLBACK, true),
    mergeBatchSize: readPositiveInt(env.MAX_MERGE_SPLIT_BATCH_SIZE, 100),
    reducedMergeBatchSize: 50,
    forceSplitAfterAtfOom: readBoolean(env.MAX_FORCE_SPLIT_AFTER_ATF_OOM, true),
    forceMergeAfterSelectedOom: readBoolean(env.MAX_FORCE_MERGE_AFTER_SELECTED_OOM, true),
    forceMergeAfterStackCrash: readBoolean(env.MAX_FORCE_MERGE_AFTER_STACK_CRASH, true),
  };
}

export function planInitialExport(
  input: {
    requestedStrategy: SplitStrategy;
    fileSizeBytes: number;
    objectCount?: number;
  },
  config: SplitPolicyConfig,
): ExportPlan {
  const largeBySize = input.fileSizeBytes >= config.monolithicMaxFileSizeBytes;
  const largeByObjects =
    input.objectCount !== undefined && input.objectCount >= config.monolithicMaxObjects;
  const veryLarge = input.fileSizeBytes >= 2 * GB;

  if (input.requestedStrategy === 'merge') {
    return plan(input.requestedStrategy, 'merge', 'explicit_merge', config.mergeBatchSize, config);
  }
  if (input.requestedStrategy === 'selected') {
    return plan(
      input.requestedStrategy,
      'selected',
      veryLarge ? 'very_large_scene_selected_first' : 'explicit_selected',
      veryLarge ? config.selectedBatchSize2Gb : config.selectedBatchSize,
      config,
    );
  }
  if (largeBySize || largeByObjects) {
    return plan(
      input.requestedStrategy,
      'selected',
      veryLarge
        ? 'very_large_scene_selected_first'
        : largeByObjects
          ? 'high_object_count_monolithic_blocked'
          : 'large_scene_monolithic_blocked',
      veryLarge ? config.selectedBatchSize2Gb : config.selectedBatchSize,
      config,
    );
  }
  return plan(
    input.requestedStrategy,
    'off',
    input.requestedStrategy === 'off' ? 'requested_off_safe' : 'small_scene_monolithic_allowed',
    0,
    config,
  );
}

export function classifyExportFailure(input: {
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  exporterLog?: string;
  errorMessage?: string;
  reportSuccess?: boolean;
  producedParts?: number;
}): ExportFailureTrigger {
  const text = [input.stdout, input.stderr, input.exporterLog, input.errorMessage]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  if (/atf::outofmemoryexception|out[ -]?of[ -]?memory/.test(text)) return 'ATF_OUT_OF_MEMORY';
  if (/memory cap|commit headroom|memory watchdog|running out of memory/.test(text)) {
    return 'MEMORY_WATCHDOG';
  }
  if (/timeout|timed out|exceeded \d+ms/.test(text)) return 'TIMEOUT';
  if (input.exitCode === 0xc00000fd || /stack overflow/.test(text)) return 'STACK_CRASH';
  if (input.exitCode === 0xc0000005 || /access violation/.test(text)) return 'PROCESS_CRASH';
  if (input.exitCode === 0 && (input.producedParts ?? 0) === 0) return 'NO_OUTPUT';
  if (input.reportSuccess === false) return 'REPORT_FAILED';
  if (input.exitCode !== undefined && input.exitCode !== 0) return 'PROCESS_CRASH';
  return 'UNKNOWN';
}

export function planRetryExport(
  current: ExportPlan,
  trigger: ExportFailureTrigger,
  config: SplitPolicyConfig,
): ExportPlan | null {
  if (current.effectiveStrategy === 'selected') {
    if (!config.mergeFallbackEnabled || !allowsMergeFallback(trigger, config)) return null;
    return {
      requestedStrategy: current.requestedStrategy,
      effectiveStrategy: 'merge',
      reason: `selected_failed_${trigger.toLowerCase()}`,
      batchSize: config.mergeBatchSize,
      mergeFallbackEnabled: true,
      fallbackTrigger: trigger,
      retryLevel: 1,
    };
  }
  if (current.effectiveStrategy === 'merge' && current.retryLevel < 2) {
    return {
      ...current,
      reason: 'merge_retry_reduced_batch',
      batchSize: Math.min(current.batchSize, config.reducedMergeBatchSize),
      fallbackTrigger: trigger,
      retryLevel: 2,
    };
  }
  return null;
}

function allowsMergeFallback(
  trigger: ExportFailureTrigger,
  config: SplitPolicyConfig,
): boolean {
  if (trigger === 'ATF_OUT_OF_MEMORY') {
    return config.forceSplitAfterAtfOom && config.forceMergeAfterSelectedOom;
  }
  if (trigger === 'STACK_CRASH') return config.forceMergeAfterStackCrash;
  return [
    'PROCESS_CRASH',
    'TIMEOUT',
    'MEMORY_WATCHDOG',
    'REPORT_FAILED',
    'NO_OUTPUT',
  ].includes(trigger);
}

function plan(
  requestedStrategy: SplitStrategy,
  effectiveStrategy: Exclude<SplitStrategy, 'auto'>,
  reason: string,
  batchSize: number,
  config: SplitPolicyConfig,
): ExportPlan {
  return {
    requestedStrategy,
    effectiveStrategy,
    reason,
    batchSize,
    mergeFallbackEnabled: effectiveStrategy !== 'off' && config.mergeFallbackEnabled,
    retryLevel: 0,
  };
}

function readPositiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function readPositiveNumber(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function readBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  if (raw.toLowerCase() === 'true') return true;
  if (raw.toLowerCase() === 'false') return false;
  return fallback;
}
