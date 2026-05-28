import type { AiSummary, AiSummaryInput } from './types';

export type AiProviderName = 'anthropic' | 'noop';

/**
 * Stable surface every concrete provider implements. The runner only ever
 * talks to this — making it trivial to swap Anthropic for a mock in tests
 * or for a Noop in env where the AI step is intentionally disabled.
 */
export interface AiSummaryProvider {
  /**
   * `false` means the runner skips the AI step entirely and writes nothing
   * to the DB. The runner does not treat this as a failure.
   */
  readonly enabled: boolean;

  /** Reported in dashboard metadata so designers can see what produced the summary. */
  readonly model: string;

  /** Vendor tag — persisted on `ai.summary` issue metadata for provenance. */
  readonly providerName: AiProviderName;

  /** Human-readable reason `enabled === false`. Only set on the noop provider. */
  readonly disabledReason?: string;

  /**
   * Generate a structured summary from the curated input. Implementations
   * MUST throw on any failure (timeout, validation, API error). The runner
   * turns thrown errors into a recorded `metadata.aiSummaryError`.
   */
  generate(input: AiSummaryInput): Promise<AiSummary>;
}

export type ProviderEnv = {
  ANTHROPIC_API_KEY?: string;
  AI_SUMMARY_DISABLED?: string;
  AI_SUMMARY_MODEL?: string;
  AI_SUMMARY_MAX_TOKENS?: string;
  AI_SUMMARY_TIMEOUT_MS?: string;
};
