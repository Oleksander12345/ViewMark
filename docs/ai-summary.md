# AI summary of scene issues (Level 5)

`packages/ai-summary` generates a short, structured, designer-facing
summary on top of the deterministic rule output produced by
`packages/scene-analyzer`. It is intentionally optional, isolated, and
disabled by default.

## Surface

- `runAiSummary({ prisma, provider, modelVersionId, sourceFormat, conversionProvider, analysis, issues, missingTextureSamples, missingTextureCount, onEvent? })`
  - Never throws.
  - Returns `{ ok: 'skipped' }`, `{ ok: 'persisted' }`, or `{ ok: 'failed' }`.
- `createAiSummaryProvider(process.env)` builds either:
  - `AnthropicAiSummaryProvider` when `ANTHROPIC_API_KEY` is set and
    `AI_SUMMARY_DISABLED` is not `true`, or
  - `NoopAiSummaryProvider` otherwise.

Both workers (`apps/worker` for native GLB/GLTF, `apps/max-converter-worker`
for converted `.max`) build a single provider at startup and pass it into
the job handler. The AI step always runs **after** scene analysis returns
successfully — never instead of it, never in parallel with it.

## Env vars

| Variable                | Default                | Meaning                                                                                |
| ----------------------- | ---------------------- | -------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`     | _(unset)_              | Required to actually call Claude. Without it, both workers run with the noop provider. |
| `AI_SUMMARY_DISABLED`   | _(unset)_              | Set to `true` to force noop even when the key is set.                                  |
| `AI_SUMMARY_MODEL`      | `claude-opus-4-7`      | Override the model.                                                                    |
| `AI_SUMMARY_MAX_TOKENS` | `1200`                 | Cap on the AI response.                                                                |
| `AI_SUMMARY_TIMEOUT_MS` | `60000`                | Per-call timeout passed to the Anthropic SDK.                                          |

## Output shape

Strictly validated by Zod (`AiSummarySchema`):

```json
{
  "title": "string (≤120)",
  "summary": "string (≤800)",
  "priority": "low | medium | high",
  "recommendations": ["string (≤300)", "…"], // ≤6
  "riskAreas": ["string (≤300)", "…"],       // ≤6
  "clientFriendlySummary": "string (≤500)"
}
```

Persisted as a single `SceneIssue` row:

- `source = 'AI'`
- `type = 'ai.summary'`
- `severity = 'INFO'`
- `status = 'OPEN'`
- `title` / `description` mirror the AI fields
- `metadata` carries `priority`, `recommendations`, `riskAreas`,
  `clientFriendlySummary`, `model`, `generatedAt`.

The dashboard renders this with a violet **AI** badge, a coloured
priority chip, and dedicated lists for `recommendations` / `riskAreas` /
`clientFriendlySummary` — never the generic key/value renderer.

## Safety properties

1. **Failure isolation.** `runAiSummary` never throws. Provider errors,
   parser errors, and DB errors all become `metadata.aiSummaryError`
   on `ModelVersion` and the worker continues. The model version's
   `READY` status is never affected.

2. **Dedup, not clobber.** `persistAiSummary` deletes only rows with
   `source='AI' AND type='ai.summary'` for this model version. `RULE`
   and `MANUAL` issues survive, and other `AI` issue types (if we add
   them later, e.g. `ai.compliance-hint`) survive too.

3. **No path leakage.** `buildAiSummaryInput`:
   - Whitelists issue-metadata keys (no `paths`, `command`, `scriptPath`,
     `tempDir`, etc.).
   - Limits missing-texture samples to 8 basenames.
   - Redacts host paths from conversion error messages.
   - Caps `perMesh` to top 30 by triangle count.

4. **Public viewer is excluded.** `apps/api/share-links.service.ts`
   filters `type: { not: 'ai.summary' }` from the viewer payload. The
   summary is designer-only until the designer has reviewed it.

5. **No injection of rule findings.** The system prompt explicitly
   forbids the AI from inventing detected issues. The prompt also
   forbids legal/code-compliance claims and naming internal tooling.

## Prompt caching

The system prompt is marked with `cache_control: { type: 'ephemeral' }`,
so successive calls within the 5-minute TTL re-use the cached prefix.
The volatile per-model-version payload is in the user message, after
the cached system block. Caching only kicks in once the system prompt
crosses the model-specific minimum (4096 tokens on Opus 4.7 / 4.6) —
below that the breakpoint is a no-op rather than an error.

## Tests

`packages/ai-summary/test/` covers:

- `prompt-builder.test.ts` — perMesh cap & sort, issue severity sort,
  metadata whitelist, missing-texture cap, path redaction in error
  messages, deterministic JSON regardless of input order, system-prompt
  guardrail strings.
- `response-parser.test.ts` — JSON parsing, fence stripping, Zod
  validation, length caps, whitespace trim, empty / invalid handling.
- `provider.test.ts` — `createAiSummaryProvider` env-var contract, Noop
  provider behaviour, model override.
- `persist.test.ts` — dedup contract: RULE / MANUAL / other-AI rows
  preserved, only `ai.summary` replaced; metadata shape.
- `runner.test.ts` — skip on disabled provider, success path clears the
  error marker, failure path records `metadata.aiSummaryError` without
  throwing.

The Anthropic SDK is never called in tests — the runner test uses an
in-memory `StubProvider`, and the provider test only inspects the
factory's branching.
