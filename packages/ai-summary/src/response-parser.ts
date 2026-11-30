import { AiSummarySchema, type AiSummary } from './types';

/**
 * Defensive parser used when a provider returns a raw text blob instead of
 * a structured-output object (`messages.parse()` returns parsed JSON for us;
 * a mock or older SDK path may return a string). Strips common markdown
 * fences, validates with Zod, applies length caps.
 *
 * Throws when the response is unrecoverable so the runner records it as a
 * single `aiSummaryError` rather than persisting half-truthful data.
 */
export function parseAiSummaryText(raw: string): AiSummary {
  const stripped = stripCodeFence(raw).trim();
  if (!stripped) {
    throw new Error('AI summary response was empty');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`AI summary response was not valid JSON: ${msg}`, { cause: err });
  }
  return validateAiSummary(parsed);
}

/**
 * Zod-backed validator. Trims, caps recommendations/riskAreas to 6 each,
 * caps each string to its schema max. Useful even when `messages.parse()`
 * gave us a typed object — we still want to bound array length / trim
 * whitespace before persisting.
 */
export function validateAiSummary(raw: unknown): AiSummary {
  const result = AiSummarySchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.errors
      .map((e) => `${e.path.join('.') || '<root>'}: ${e.message}`)
      .slice(0, 6)
      .join('; ');
    throw new Error(`AI summary response failed schema validation: ${issues}`);
  }
  const v = result.data;
  return {
    title: v.title.trim(),
    summary: v.summary.trim(),
    priority: v.priority,
    recommendations: v.recommendations.slice(0, 6).map((s) => s.trim()),
    riskAreas: v.riskAreas.slice(0, 6).map((s) => s.trim()),
    clientFriendlySummary: v.clientFriendlySummary.trim(),
  };
}

function stripCodeFence(input: string): string {
  // ```json\n...\n``` or ```\n...\n```
  const fence = input.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/);
  if (fence?.[1]) return fence[1];
  return input;
}
