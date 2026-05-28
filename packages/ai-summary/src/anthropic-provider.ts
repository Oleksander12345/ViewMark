import Anthropic from '@anthropic-ai/sdk';

import { AI_SUMMARY_SYSTEM_PROMPT, renderUserPayload } from './prompt-builder';
import { NoopAiSummaryProvider } from './noop-provider';
import type { AiProviderName, AiSummaryProvider, ProviderEnv } from './provider';
import { parseAiSummaryText } from './response-parser';
import type { AiSummary, AiSummaryInput } from './types';

export const DEFAULT_AI_SUMMARY_MODEL = 'claude-opus-4-7';
export const DEFAULT_MAX_TOKENS = 1200;
export const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Accept any model string that looks like a current Anthropic model id.
 * We deliberately do NOT hard-code an allow-list of model names — the
 * vendor's model lineup moves; the API itself returns a 404 on a bad name
 * so the worst case (typo) surfaces on the first call. This guard only
 * catches obvious mistakes (empty value, wrong vendor, secret pasted in
 * the wrong env var, etc).
 */
const MODEL_NAME_PATTERN = /^claude-[a-z0-9][a-z0-9.-]{2,63}$/;

export class InvalidAiSummaryModelError extends Error {
  constructor(value: string) {
    super(
      `AI_SUMMARY_MODEL="${value}" is not a recognized Claude model id. ` +
        `Expected something matching ${MODEL_NAME_PATTERN.source}.`,
    );
    this.name = 'InvalidAiSummaryModelError';
  }
}

export function validateAiSummaryModel(value: string): string {
  const trimmed = value.trim();
  if (!MODEL_NAME_PATTERN.test(trimmed)) {
    throw new InvalidAiSummaryModelError(value);
  }
  return trimmed;
}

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
  readonly providerName: AiProviderName = 'anthropic';
  readonly model: string;
  private readonly client: Anthropic;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;

  constructor(opts: AnthropicAiSummaryOptions) {
    this.client = new Anthropic({ apiKey: opts.apiKey });
    this.model = validateAiSummaryModel(opts.model);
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
 * Factory the workers (and the API regenerate endpoint) call at startup.
 * Centralises the env-var contract so a single boolean
 * (`AI_SUMMARY_DISABLED`) or missing key flips every caller to noop in
 * lockstep.
 *
 * Validation policy:
 *  - Missing key / disabled-by-env → Noop (clean skip; the runner reports
 *    `disabledReason` to the caller).
 *  - `AI_SUMMARY_MODEL` present but malformed → throw `InvalidAiSummaryModelError`
 *    at startup. We refuse to silently swap in the default for a value the
 *    operator clearly tried to set — that's how production runs the wrong
 *    model for weeks before anyone notices.
 *  - `AI_SUMMARY_MODEL` absent → use `DEFAULT_AI_SUMMARY_MODEL` but emit
 *    a one-line warning on stderr so it's visible in the worker boot log.
 */
export function createAiSummaryProvider(
  env: ProviderEnv,
  opts: { logger?: (msg: string) => void } = {},
): AiSummaryProvider {
  if (env.AI_SUMMARY_DISABLED?.toLowerCase() === 'true') {
    return new NoopAiSummaryProvider('disabled-by-env');
  }
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    return new NoopAiSummaryProvider('missing-anthropic-api-key');
  }

  let model: string;
  const rawModel = env.AI_SUMMARY_MODEL?.trim();
  if (rawModel) {
    // Explicit value — validate strictly, never fall back.
    model = validateAiSummaryModel(rawModel);
  } else {
    model = DEFAULT_AI_SUMMARY_MODEL;
    const log = opts.logger ?? ((m: string) => console.warn(m));
    log(
      `[ai-summary] AI_SUMMARY_MODEL not set — defaulting to "${DEFAULT_AI_SUMMARY_MODEL}". ` +
        `Set AI_SUMMARY_MODEL explicitly in production to make the model choice auditable.`,
    );
  }

  return new AnthropicAiSummaryProvider({
    apiKey,
    model,
    maxTokens: parsePositiveInt(env.AI_SUMMARY_MAX_TOKENS, DEFAULT_MAX_TOKENS),
    timeoutMs: parsePositiveInt(env.AI_SUMMARY_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
  });
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
