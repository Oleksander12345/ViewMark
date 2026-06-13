import type { ConversionProvider, ModelSourceFormat } from '@viewmark/shared';

/**
 * A DCC converter turns one downloaded source file into a GLB on disk. The
 * job orchestration (download, state machine, upload, model-processing
 * handoff) lives in `../job` — a converter only owns the CLI invocation, so
 * adding a format is implementing this interface + one registry entry.
 */
export type DccConvertInput = {
  /** Downloaded source file (temp dir). */
  inputPath: string;
  /** Where the converter MUST write the GLB. */
  outputPath: string;
  /** Directory where relative sidecars (.mtl/textures) should resolve. */
  workingDir?: string;
  sourceFormat: ModelSourceFormat;
  env: NodeJS.ProcessEnv;
};

export type DccConvertReport = {
  /** CLI invocation for the attempt context. Never include secrets. */
  command?: string;
  /** Free-form diagnostics (counts/basenames only — no absolute user paths). */
  notes?: Record<string, unknown>;
};

export type DccConverter = {
  /** Short toolchain id for logs, e.g. 'mock', 'blender', 'fbx2gltf'. */
  id: string;
  provider: ConversionProvider;
  convert(input: DccConvertInput): Promise<DccConvertReport>;
};

/**
 * Resolve the converter for a format. `DCC_CONVERTER_MODE=mock` serves every
 * DCC format with the sample-GLB mock (dev / e2e plumbing tests). Real
 * toolchains (Blender headless, FBX2glTF, …) register here as they land —
 * an unresolved format fails the JOB with a clear message, never the worker.
 */
export function resolveConverter(
  format: ModelSourceFormat,
  env: NodeJS.ProcessEnv,
  registry: Partial<Record<ModelSourceFormat, DccConverter>>,
  mock: DccConverter,
): DccConverter | null {
  if ((env.DCC_CONVERTER_MODE ?? 'mock').toLowerCase() === 'mock') return mock;
  return registry[format] ?? null;
}
