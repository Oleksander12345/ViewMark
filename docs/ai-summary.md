# AI summary of scene issues (Level 5)

`packages/ai-summary` generates a short, structured, designer-facing
summary on top of the deterministic rule output produced by
`packages/scene-analyzer`. It is intentionally optional, isolated, and
disabled by default.

---

## Quick links

- **Enable it locally:** [Enable AI locally](#enable-ai-locally)
- **Disable it:** [Disable AI](#disable-ai)
- **Run a one-off summary:** [Manually regenerate](#manually-regenerate-an-ai-summary)
- **Diagnose a failure:** [Troubleshooting](#troubleshooting)
- **Real-key smoke test:** [Smoke-test with a real API key](#smoke-test-with-a-real-anthropic_api_key)

---

## Surface

- `runAiSummary({ prisma, provider, modelVersionId, sourceFormat, conversionProvider, conversionErrorMessage, analysis, issues, missingTextureSamples, missingTextureCount, onEvent? })`
  - Never throws.
  - Returns `{ ok: 'skipped' }`, `{ ok: 'persisted' }`, or `{ ok: 'failed' }`.
- `createAiSummaryProvider(process.env, opts?)` builds either:
  - `AnthropicAiSummaryProvider` — when `ANTHROPIC_API_KEY` is set and
    `AI_SUMMARY_DISABLED` is not `true`. `AI_SUMMARY_MODEL` is validated
    strictly; an invalid value **throws at startup** rather than silently
    swapping in the default.
  - `NoopAiSummaryProvider` — otherwise. `enabled === false` and
    `disabledReason` describes why (e.g. `missing-anthropic-api-key`).

Both workers (`apps/worker` for native GLB/GLTF, `apps/max-converter-worker`
for converted `.max`) and the API build a single provider at startup and
share it. The AI step always runs **after** scene analysis returns
successfully — never instead of it, never in parallel with it.

## Env vars

| Variable                | Default                | Meaning                                                                                                                        |
| ----------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ANTHROPIC_API_KEY`     | _(unset)_              | Required to actually call Claude. Without it, every process runs with the noop provider.                                       |
| `AI_SUMMARY_DISABLED`   | `false`                | Set to `true` to force noop even when the key is set. Use this in CI or to quickly silence AI during an incident.              |
| `AI_SUMMARY_MODEL`      | `claude-opus-4-7`      | **Set this explicitly in production.** Validated as `^claude-[a-z0-9][a-z0-9.-]{2,63}$`. Absent → default + visible warning.    |
| `AI_SUMMARY_MAX_TOKENS` | `1200`                 | Cap on the AI response. Higher = more cost per call.                                                                           |
| `AI_SUMMARY_TIMEOUT_MS` | `60000`                | Per-call timeout passed to the Anthropic SDK. Failures land in `metadata.aiSummaryError`.                                       |

> **Cost note.** Each AI call costs ~$0.01–0.05 at default settings on
> `claude-opus-4-7`. There is no built-in per-tenant rate limit yet; the
> only spend controls today are the env vars above and the dashboard's
> manual "Regenerate" action. Set `AI_SUMMARY_MAX_TOKENS` lower if you
> need a tighter ceiling. Anthropic's published per-million-token rates
> are the source of truth.

## Enable AI locally

1. Drop a key in the relevant `.env` files (workers + api):

   ```dotenv
   ANTHROPIC_API_KEY=sk-ant-...
   AI_SUMMARY_MODEL=claude-opus-4-7
   ```

2. Restart the affected processes — provider is built once at boot:

   ```sh
   pnpm --filter @viewmark/worker dev
   pnpm --filter @viewmark/max-converter-worker dev
   pnpm --filter @viewmark/api dev
   ```

3. Boot logs print one line per process: `provider=anthropic enabled=true model=…`.

## Disable AI

Any of the following puts every process into noop mode for the AI step:

- Remove `ANTHROPIC_API_KEY` from the env files.
- Or set `AI_SUMMARY_DISABLED=true` and restart.

Disable does **not** disrupt scene analysis or conversion — only the AI
post-step is skipped.

## Manually regenerate an AI summary

### From the dashboard

The Issues panel exposes a **Regenerate AI summary** button (label is
**Generate AI summary** when none exists yet). Disabled state, loading
state, and the last AI error are surfaced inline.

### Via the API

```sh
curl -X POST "http://localhost:4000/model-versions/<modelVersionId>/ai-summary/regenerate"
```

Responses:

- `200 OK` — `{status:'persisted', issueId, model, promptVersion, issueCountUsed, perMeshCountUsed}`
- `503 Service Unavailable` — `{status:'skipped', reason}` — provider is disabled.
- `502 Bad Gateway` — `{status:'failed', error}` — AI call failed. Previous valid summary preserved on the version.
- `404 Not Found` — model version does not exist.
- `409 Conflict` — `metadata.sceneAnalysis` not on this version yet; let processing finish first.

### From a one-off worker script

```sh
pnpm --filter @viewmark/worker ai:summary -- --modelVersionId=<id>
```

- Requires `ANTHROPIC_API_KEY` in `apps/worker/.env`.
- Honors `AI_SUMMARY_DISABLED`.
- Prints the discriminated result as JSON on stdout.

The script is **never** run from vitest — it's the only path in the
codebase that may dial the real Anthropic API.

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
- `title` / `description` mirror the AI fields.
- `metadata` carries the **structured outputs + run provenance**:

  ```json
  {
    "priority": "low | medium | high",
    "recommendations": ["…"],
    "riskAreas": ["…"],
    "clientFriendlySummary": "…",
    "model": "claude-opus-4-7",
    "provider": "anthropic",
    "promptVersion": 1,
    "issueCountUsed": 12,
    "perMeshCountUsed": 30,
    "generatedAt": "2026-05-28T20:45:00.000Z"
  }
  ```

**What we explicitly do NOT store on the issue:**

- The rendered prompt or any user-message text.
- The system prompt body.
- The Anthropic API key, base URL, or any provider secret.
- Absolute host paths.
- Raw exception traces or logs.

## Prompt versioning

`AI_SUMMARY_PROMPT_VERSION` (exported from `@viewmark/ai-summary`) is the
single source of truth for the current prompt + input shape. Bump it
whenever the system prompt or the JSON payload sent to the model changes
in a way a reader of the persisted issue couldn't reproduce from the
issue alone. The version is stored on every `ai.summary` issue's
metadata as `promptVersion`, so future A/B comparisons can filter rows
by version.

History:

- **v1** — initial. Forbids legal/compliance language, "approved/rejected"
  verdicts, host paths, internal tooling names; demands JSON-only output;
  injects safe rule metadata only.

## Safety properties

1. **Failure isolation.** `runAiSummary` never throws. Provider errors,
   parser errors, and DB errors all become `metadata.aiSummaryError`
   on `ModelVersion` and the worker continues. The model version's
   `READY` status is never affected.

2. **Dedup, not clobber.** `persistAiSummary` deletes only rows with
   `source='AI' AND type='ai.summary'` for this model version. `RULE`
   and `MANUAL` issues survive, and other `AI` issue types survive too.

3. **Previous valid summary preserved on failure.** The replace happens
   inside a single Prisma transaction; the delete only commits if the
   subsequent create commits. If the AI call fails *before* the
   transaction starts, the old row is untouched. Verified by
   `runner.test.ts` and `apps/api/test/ai-summary.service.test.ts`.

4. **No verdicts.** The system prompt explicitly forbids
   "approved / rejected / passed / failed / ready to ship" and any
   claim of legal compliance — the AI produces review notes, not a
   verdict. Verified by `prompt-builder.test.ts`.

5. **No path leakage.** `buildAiSummaryInput`:
   - Whitelists issue-metadata keys (no `paths`, `command`, `scriptPath`,
     `tempDir`, etc.).
   - Limits missing-texture samples to 8 basenames.
   - Redacts host paths from conversion error messages.
   - Caps `perMesh` to top 30 by triangle count.

6. **Public viewer is excluded.** `apps/api/share-links.service.ts`
   filters `type: { not: 'ai.summary' }` from the viewer payload. The
   summary is designer-only until the designer has reviewed it.

7. **Model validation at startup.** A bad `AI_SUMMARY_MODEL` value
   throws `InvalidAiSummaryModelError` at provider construction. Missing
   `AI_SUMMARY_MODEL` logs a one-line warning so silent defaulting in
   production is visible in boot logs.

## Limitations

- AI is **not required** anywhere. Conversion and rule-based scene
  analysis must work in noop mode.
- We do **not** stream the response — output is small (≤ 1200 tokens by
  default), latency is dominated by network and model.
- No per-tenant cost cap yet. Sized via env (`AI_SUMMARY_MAX_TOKENS`)
  and gated by the dashboard's manual regenerate.
- The dashboard surfaces the AI summary; the public viewer does not.

## Smoke-test with a real `ANTHROPIC_API_KEY`

1. Drop your key into `apps/worker/.env`:

   ```dotenv
   ANTHROPIC_API_KEY=sk-ant-...
   AI_SUMMARY_MODEL=claude-opus-4-7
   ```

2. Make sure a `ModelVersion` exists with a populated
   `metadata.sceneAnalysis` (any uploaded + processed model works).

3. Run the smoke-test script with that model version id:

   ```sh
   pnpm --filter @viewmark/worker ai:summary -- --modelVersionId=<id>
   ```

4. Expected output: structured `{ok:'persisted', summary:{…}}` on
   stdout, structured event logs on stderr. Verify the new
   `SceneIssue` (type `ai.summary`) lands in the DB with `promptVersion`,
   `provider`, `model`, `issueCountUsed`, `perMeshCountUsed` populated.

5. Verify the dashboard: the Issues panel shows the AI badge and the
   structured panel; the public viewer (share link) does **not** include
   the AI summary.

## Troubleshooting

| Symptom | Most likely cause | Fix |
|---|---|---|
| `provider=noop reason=missing-anthropic-api-key` at boot | `ANTHROPIC_API_KEY` not set in the relevant process env. | Add the key to `.env`; restart the process. |
| `provider=noop reason=disabled-by-env` at boot | `AI_SUMMARY_DISABLED=true` | Remove the flag or set it to `false`; restart. |
| API responds `503` with `{status:'skipped'}` | Same as above — provider in noop mode. | See above. |
| API responds `502` with `{status:'failed', error:'... timed out ...'}` | `AI_SUMMARY_TIMEOUT_MS` too low, or Anthropic upstream is slow. | Raise the timeout; or wait + retry. Previous summary is preserved. |
| Startup throws `InvalidAiSummaryModelError: AI_SUMMARY_MODEL="…"` | Bad model name in env (typo, wrong vendor, API key pasted in the wrong field). | Set `AI_SUMMARY_MODEL` to a valid `claude-…` id (or unset to use the default). |
| Dashboard banner: `Last AI summary error: AI summary response failed schema validation: …` | The model returned something the parser rejected. Rare — strict prompt + Zod should prevent it. | Run the smoke-test script to see the raw error; if persistent, reduce input by tightening `AI_SUMMARY_MAX_TOKENS` or escalate. |
| Dashboard banner: `Last AI summary error: AI summary response was not valid JSON` | Model wrapped output in prose despite the prompt's instructions. | The parser strips markdown fences automatically; if this still appears, regenerate. |
| Boot log: `AI_SUMMARY_MODEL not set — defaulting to "claude-opus-4-7"` | Production env didn't pin the model. | Set `AI_SUMMARY_MODEL` explicitly so the choice is auditable. |
| AI summary never appears in the public viewer | **Working as intended.** AI summaries are dashboard-only. | n/a |

## Tests

- `packages/ai-summary/test/` — prompt safety, parser, noop, persist
  dedup + metadata privacy, model validation, runner skip / success /
  failure-preserves-previous.
- `apps/api/test/ai-summary.service.test.ts` — regenerate endpoint
  disabled (503), 404 / 409 paths, success-DTO contents, and the
  failure-preserves-previous-summary property at the HTTP edge.

Neither suite calls the real Anthropic API; the runner uses an
in-memory `StubProvider`, and the API test uses the same pattern.
