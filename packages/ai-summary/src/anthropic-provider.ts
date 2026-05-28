import Anthropic from '@anthropic-ai/sdk';

import { AI_SUMMARY_SYSTEM_PROMPT, renderUserPayload } from './prompt-builder';
import { NoopAiSummaryProvider } from './noop-provider';
import type { AiSummaryProvider, ProviderEnv } from './provider';
import { parseAiSummaryText } from './response-parser';
import type { AiSummary, AiSummaryInput } from './types';

export const DEFAULT_AI_SUMMARY_MODEL = 'claude-opus-4-7';
export const DEFAULT_MAX_TOKENS = 1200;
export const DEFAULT_TIMEOUT_MS = 60_000;

export type AnthropicAiSummaryOptions = {
  apiKey: string;
  model: string;
  maxTokens: number;
  timeoutMs: number;
};

/**
 * Real Anthropic-backed provider.
 *
 * The system prompt is marked with `cache_control: ephemeral` so successive
 * calls within ~5 minutes reuse the cached prefix. The per-model-version
 * user payload changes every call and is intentionally placed AFTER the
 * cached system block.
 *
 * We rely on the model's instruction-following + a strict JSON schema in
 * the system prompt instead of the newer `messages.parse()` helper — that
 * helper is not available on SDK 0.65.x. `parseAiSummaryText` strips any
 * accidental fences and validates the response shape with Zod before we
 * persist anything.
 */
export class AnthropicAiSummaryProvider implements AiSummaryProvider {
  readonly enabled = true;
  readonly model: string;
  private readonly client: Anthropic;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;

  constructor(opts: AnthropicAiSummaryOptions) {
    this.client = new Anthropic({ apiKey: opts.apiKey });
    this.model = opts.model;
    this.maxTokens = opts.maxTokens;
    this.timeoutMs = opts.timeoutMs;
  }

  async generate(input: AiSummaryInput): Promise<AiSummary> {
    const userPayload = renderUserPayload(input);
    const response = await this.client.messages.create(
      {
        model: this.model,
        max_tokens: this.maxTokens,
        system: [
          {
            type: 'text',
            text: AI_SUMMARY_SYSTEM_PROMPT,
            cache_control: { type: 'ephemeral' },
          },
        ],
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text:
                  'Summarize this 3D model. Reply with only the JSON object — no preamble.\n\n' +
                  userPayload,
              },
            ],
          },
        ],
      },
      { timeout: this.timeoutMs },
    );

    if (response.stop_reason === 'refusal') {
      throw new Error('AI summary request refused by model');
    }

    const text = extractText(response.content);
    if (!text) {
      throw new Error(
        `AI summary response had no text content (stop_reason=${response.stop_reason})`,
      );
    }
    return parseAiSummaryText(text);
  }
}

function extractText(content: Anthropic.ContentBlock[]): string {
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === 'text') parts.push(block.text);
  }
  return parts.join('\n').trim();
}

/**
 * Factory the workers call at startup. Centralises the env-var contract so
 * a single boolean (`AI_SUMMARY_DISABLED`) or missing key flips both worker
 * paths to noop in lockstep.
 */
export function createAiSummaryProvider(env: ProviderEnv): AiSummaryProvider {
  if (env.AI_SUMMARY_DISABLED?.toLowerCase() === 'true') {
    return new NoopAiSummaryProvider('disabled-by-env');
  }
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    return new NoopAiSummaryProvider('missing-anthropic-api-key');
  }
  return new AnthropicAiSummaryProvider({
    apiKey,
    model: env.AI_SUMMARY_MODEL?.trim() || DEFAULT_AI_SUMMARY_MODEL,
    maxTokens: parsePositiveInt(env.AI_SUMMARY_MAX_TOKENS, DEFAULT_MAX_TOKENS),
    timeoutMs: parsePositiveInt(env.AI_SUMMARY_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
  });
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
