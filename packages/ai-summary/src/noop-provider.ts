import type { AiProviderName, AiSummaryProvider } from './provider';

/**
 * Returned by the factory when the env intentionally disables AI summaries
 * (no key, AI_SUMMARY_DISABLED=true). The runner short-circuits on `enabled`
 * — `generate()` should never actually be called, but throws clearly if it is
 * so a misuse is loud rather than silent.
 */
export class NoopAiSummaryProvider implements AiSummaryProvider {
  readonly enabled = false;
  readonly model = 'noop';
  readonly providerName: AiProviderName = 'noop';
  readonly disabledReason: string;

  constructor(reason: string) {
    this.disabledReason = reason;
  }

  async generate(): Promise<never> {
    throw new Error(`NoopAiSummaryProvider.generate called (reason=${this.disabledReason})`);
  }
}
