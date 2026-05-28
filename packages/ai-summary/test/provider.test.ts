import { describe, expect, it } from 'vitest';

import {
  DEFAULT_AI_SUMMARY_MODEL,
  DEFAULT_MAX_TOKENS,
  DEFAULT_TIMEOUT_MS,
  NoopAiSummaryProvider,
  createAiSummaryProvider,
} from '../src';

describe('NoopAiSummaryProvider', () => {
  it('is disabled and reports a reason', () => {
    const noop = new NoopAiSummaryProvider('test');
    expect(noop.enabled).toBe(false);
    expect(noop.disabledReason).toBe('test');
  });

  it('throws if generate() is mistakenly called', async () => {
    const noop = new NoopAiSummaryProvider('test');
    await expect(noop.generate()).rejects.toThrow(/NoopAiSummaryProvider/);
  });
});

describe('createAiSummaryProvider', () => {
  it('returns Noop when AI_SUMMARY_DISABLED=true', () => {
    const provider = createAiSummaryProvider({
      ANTHROPIC_API_KEY: 'sk-real',
      AI_SUMMARY_DISABLED: 'true',
    });
    expect(provider.enabled).toBe(false);
    expect(provider.disabledReason).toBe('disabled-by-env');
  });

  it('returns Noop when ANTHROPIC_API_KEY is missing', () => {
    const provider = createAiSummaryProvider({});
    expect(provider.enabled).toBe(false);
    expect(provider.disabledReason).toBe('missing-anthropic-api-key');
  });

  it('returns Noop when ANTHROPIC_API_KEY is whitespace-only', () => {
    const provider = createAiSummaryProvider({ ANTHROPIC_API_KEY: '   ' });
    expect(provider.enabled).toBe(false);
  });

  it('returns Anthropic provider with defaults when only the key is set', () => {
    const provider = createAiSummaryProvider({ ANTHROPIC_API_KEY: 'sk-real' });
    expect(provider.enabled).toBe(true);
    expect(provider.model).toBe(DEFAULT_AI_SUMMARY_MODEL);
    // We can't inspect maxTokens/timeoutMs without exposing them, but the
    // build path is exercised — defaults are documented constants.
    expect(DEFAULT_MAX_TOKENS).toBe(1200);
    expect(DEFAULT_TIMEOUT_MS).toBe(60_000);
  });

  it('honours custom model from env', () => {
    const provider = createAiSummaryProvider({
      ANTHROPIC_API_KEY: 'sk-real',
      AI_SUMMARY_MODEL: 'claude-haiku-4-5',
    });
    expect(provider.model).toBe('claude-haiku-4-5');
  });
});
