import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_AI_SUMMARY_MODEL,
  InvalidAiSummaryModelError,
  createAiSummaryProvider,
  validateAiSummaryModel,
} from '../src';

describe('validateAiSummaryModel', () => {
  it('accepts current Claude model ids', () => {
    expect(validateAiSummaryModel('claude-opus-4-7')).toBe('claude-opus-4-7');
    expect(validateAiSummaryModel('claude-haiku-4-5')).toBe('claude-haiku-4-5');
    expect(validateAiSummaryModel('claude-sonnet-4-6')).toBe('claude-sonnet-4-6');
  });

  it('trims surrounding whitespace', () => {
    expect(validateAiSummaryModel('  claude-opus-4-7  ')).toBe('claude-opus-4-7');
  });

  it('rejects empty values', () => {
    expect(() => validateAiSummaryModel('')).toThrow(InvalidAiSummaryModelError);
    expect(() => validateAiSummaryModel('   ')).toThrow(InvalidAiSummaryModelError);
  });

  it('rejects non-Claude vendor ids', () => {
    expect(() => validateAiSummaryModel('gpt-4')).toThrow(InvalidAiSummaryModelError);
    expect(() => validateAiSummaryModel('llama3-70b')).toThrow(InvalidAiSummaryModelError);
  });

  it('rejects API-key-shaped values pasted into the wrong env var', () => {
    expect(() => validateAiSummaryModel('sk-ant-api03-abcdef')).toThrow(InvalidAiSummaryModelError);
  });
});

describe('createAiSummaryProvider — model validation', () => {
  it('throws clearly when AI_SUMMARY_MODEL is explicitly set to an invalid value', () => {
    expect(() =>
      createAiSummaryProvider({
        ANTHROPIC_API_KEY: 'sk-real',
        AI_SUMMARY_MODEL: 'gpt-5',
      }),
    ).toThrow(InvalidAiSummaryModelError);
  });

  it('emits a visible warning when AI_SUMMARY_MODEL is missing — does not silently default', () => {
    const logs: string[] = [];
    const provider = createAiSummaryProvider(
      { ANTHROPIC_API_KEY: 'sk-real' },
      { logger: (m) => logs.push(m) },
    );
    expect(provider.enabled).toBe(true);
    expect(provider.model).toBe(DEFAULT_AI_SUMMARY_MODEL);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('AI_SUMMARY_MODEL not set');
    expect(logs[0]).toContain(DEFAULT_AI_SUMMARY_MODEL);
  });

  it('does not warn when AI_SUMMARY_MODEL is explicitly set', () => {
    const logs: string[] = [];
    createAiSummaryProvider(
      { ANTHROPIC_API_KEY: 'sk-real', AI_SUMMARY_MODEL: 'claude-sonnet-4-6' },
      { logger: (m) => logs.push(m) },
    );
    expect(logs).toHaveLength(0);
  });

  it('does not invoke the warning logger when the provider is noop', () => {
    const log = vi.fn();
    createAiSummaryProvider({ AI_SUMMARY_DISABLED: 'true' }, { logger: log });
    expect(log).not.toHaveBeenCalled();
  });
});
