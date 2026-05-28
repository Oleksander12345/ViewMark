# ViewMark — local demo smoke-test

A grounded, command-by-command checklist for verifying that every product
surface still works on a developer laptop before a demo (or before
spending money on a remote Windows test server). 15 minutes end-to-end
on a clean checkout. Pair this with `docs/demo-flow.md` (the script for
the demo itself) — this doc is the **pre-demo dress rehearsal**.

> This is the GLB / GLTF / mock-MAX path. The real `.max → 3ds Max batch`
> step needs Windows and is covered in
> [`windows-max-test-ladder.md`](windows-max-test-ladder.md) and
> [`windows-max-testing-checklist.md`](windows-max-testing-checklist.md).

## What "smoke-test green" looks like

When this checklist is fully green, ViewMark is **demo-ready**:

- `pnpm -r typecheck` — 10 packages clean.
- `pnpm -r test` — 135/135 passing.
- `pnpm --filter @viewmark/max-converter-worker run doctor` — 13 OK / 0 warn / 0 fail in mock mode against the local docker stack.
- The 17 manual steps in §3 of this file pass with the expected UI states.
- No console errors in browser devtools on dashboard or viewer.

A `WARN` on doctor's `mock.sample.size` or any `FAIL` anywhere blocks the
demo. Resolve before continuing.

---

## 0. Prerequisites

| Tool | Why |
| --- | --- |
| Docker Desktop (or `docker compose` v2) | brings up Postgres / Redis / MinIO |
| Node 20.x LTS | matches the rest of the monorepo |
| pnpm 9.x (`corepack enable && corepack prepare pnpm@9 --activate`) | workspace runner |
| A working browser (Chrome / Safari / Firefox) | WebGL + ES2022 required for the viewer |
| Optional: `ANTHROPIC_API_KEY` | only needed for the live-AI variant of step 8 |

A small sample `.glb` (≤ 10 MB) you can re-upload. The repo ships
`apps/max-converter-worker/fixtures/sample-converted.glb` — it works as
both the mock-MAX fixture and a smoke-test upload.

---

## 1. Start the local stack

```sh
# Repo root
pnpm install
pnpm -w docker:up
```

Verify containers are healthy:

```sh
docker ps --format 'table {{.Names}}\t{{.Status}}'
```

Expect at least:

```
viewmark-postgres   Up X minutes (healthy)
viewmark-redis      Up X minutes (healthy)
viewmark-minio      Up X minutes (healthy)
```

Apply migrations + seed the dev workspace/user:

```sh
pnpm db:migrate:deploy
pnpm db:seed
# → Seed completed.
# → { user: 'dev@viewmark.local', workspace: 'dev-studio' }
```

Run the converter doctor in mock mode to confirm the dev stack is
reachable from this host:

```sh
pnpm --filter @viewmark/max-converter-worker run doctor
```

Expected: `Summary: 13 OK, 0 warning(s), 0 failure(s)` (with `STORAGE_PROVIDER=s3` defaults from the worker `.env`).

Type-checks + tests last (these gate every other check):

```sh
pnpm -r typecheck    # all 10 packages must be clean
pnpm -r test         # 135/135 must pass
```

Boot the app processes — leave each in its own terminal:

```sh
pnpm dev:api
pnpm dev:worker
pnpm dev:max
pnpm dev:web
```

Verify URLs respond:

| URL | Expected |
| --- | --- |
| http://localhost:4000/projects | JSON `[]` or `[{…}]` (whatever's seeded) |
| http://localhost:3000/dashboard | "Projects" page renders |
| http://localhost:9001 | MinIO console (`minioadmin / minioadmin`) |
| http://localhost:9000/viewmark-local | `<ListBucketResult …>` XML |

If any of these fail, stop and fix before moving on. The 17-step
walk-through assumes all four green.

---

## 2. AI summary — pick the variant you want to demo

Three valid configurations. Pick one **before** step 8.

| Variant | `ANTHROPIC_API_KEY` | `AI_SUMMARY_DISABLED` | Expected card state |
| --- | --- | --- | --- |
| **A — Disabled** (default, no key) | unset | unset | Overview chip "AI: Not generated"; card shows "AI is offline: missing-anthropic-api-key" on regenerate |
| **B — Explicitly disabled** | (any) | `true` | Same UI as A, but `disabledReason=disabled-by-env` |
| **C — Live AI** | a real key | unset (or `false`) | Card lights up after regenerate; Overview chip "AI: Generated" |

The key must be set in **both** `apps/worker/.env` (for upload-time
generation) and `apps/api/.env` (for the dashboard's regenerate button).
Restart the affected processes after editing — provider is built once at
boot. Full surface in [`ai-summary.md`](ai-summary.md).

Variants A and B are safe to demo without an API key. Variant C is the
flashy one but costs ~$0.01–0.05 per call.

---

## 3. The 17-step walk-through

For every step, note the expected UI state. Anything else is a regression
to investigate before the demo.

### 3.1 Start local stack (verified in §1)

Already done above. Skip unless the dashboard URL does not load.

### 3.2 Create project

1. Open <http://localhost:3000/dashboard>.
2. Click **New project**.
3. Enter a name (`Demo — Smoke Test`), optional description, **Create**.
4. Land on `/dashboard/projects/<id>`.

**Expected:** Project detail page renders with header eyebrow "Project
review", title in 3xl, "No active model yet" pill, Intelligence Overview
showing all chips in muted state.

### 3.3 Upload a GLB

1. Click **Upload model**.
2. Pick a small `.glb` (`apps/max-converter-worker/fixtures/sample-converted.glb` works).
3. Watch the version row appear at the top.

**Expected:** Row shows `v1 · GLB · <file> · ~X KB · Uploading → Optimizing → Ready` over 2-3 polling ticks. Header status pill animates with a yellow dot during processing.

### 3.4 Verify ModelVersion READY

After the polling tick that flips the status:

**Expected:**
- Active version pill flips to green `Ready` with a steady dot.
- Header `Active v1 · GLB · Ready`.
- Intelligence Overview's **Conversion** chip flips to green "Ready" with `via native glb passthrough` subtext.

### 3.5 Verify Conversion Report

1. Click the **Conversion Report** collapsible to expand.

**Expected:**
- Status chip `READY`.
- Provider chip `Native GLB passthrough`.
- Byte sizes and duration populated (duration may be 0–10ms for native GLB).
- No `errorMessage`, no `stderr.log` block.

### 3.6 Verify Scene Metadata

1. Expand **Scene Metadata** collapsible.

**Expected:**
- Tier chip — for the sample cube this should be **Good**.
- Counts populated: meshes, materials, textures, triangles, bounds.
- Top heavy meshes list rendered when `perMesh` is non-empty.

### 3.7 Verify Design QA issues

**Expected (sample cube):**
- Overview's **Design QA** chip shows `0 / 0 / 0` muted (no critical/warning/info).
- Design QA section's empty state: "No scene issues detected yet."

For a richer fixture (any real model with missing textures or heavy geo), you'll see grouped rows under Critical / Warning / Info with left-border severity colors.

### 3.8 Verify AI summary states

#### Variant A or B (disabled)

1. Click **Generate AI summary** on the AI Review Summary card.

**Expected:**
- Yellow warning banner: "AI summary is offline: missing-anthropic-api-key" (or `disabled-by-env`).
- Overview chip stays "AI: Not generated yet".
- Card body shows the empty state "No AI review yet" with the CTA.
- Network: `POST /model-versions/.../ai-summary/regenerate` returned **503**.

#### Variant C (live AI)

1. Click **Generate AI summary**.

**Expected:**
- Spinning dot in button ("Generating…") for 5–15 s.
- Green success banner: "AI summary regenerated (`claude-opus-4-7`, prompt v1)".
- Card body fills: priority chip, designer paragraph, Recommendations + Risk areas in two columns, italic "For the client" quote.
- Overview chip flips to violet "Generated" with a green dot.
- Network: `POST .../regenerate` returned **200**.

#### Failure injection (Variant C only, optional)

Stop the worker, set `AI_SUMMARY_TIMEOUT_MS=100` in `apps/api/.env`, restart the API, click **Regenerate**.

**Expected:**
- Red error banner: "AI summary failed: ... timed out ...".
- Previous summary preserved underneath with header "Showing previous summary (preserved on failure)".
- Overview chip flips to red "Last attempt failed".
- `metadata.aiSummaryError` populated on the version.

### 3.9 Generate / regenerate AI summary (covered in 3.8)

The regenerate path is the same — clicking the button when a summary
already exists changes the label to **Regenerate**, and on success the
banner reports the new run details.

### 3.10 Create the Client Review Link

1. Click **Create Client Review Link** in the project header (top-right) OR in the Client Review Link section near the bottom.

**Expected:**
- Status-ready (green) callout appears with the share URL.
- "(copied to clipboard)" hint shown.
- Pasting in a new tab opens the viewer route.

### 3.11 Open the viewer

1. Cmd/Ctrl-click the share link to open in a new tab.

**Expected:**
- Loading overlay with pulsing dot and `Loading 3D scene 0–100%`.
- Model renders, camera frames it.
- HUD top-left: dark-glass capsule with "Client Review" eyebrow + project name + `v1 · GLB`.
- HUD top-right: white pill bar with **Reset**, **Comments (0)**, **Issues (N if any)**.
- Bottom-right: Scene Health card with tier chip and monospace counts.

### 3.12 Verify viewer HUD

Check each HUD element:

- Click **Reset** → camera re-frames the scene.
- The dark-glass project capsule does **not** block click-through to the model behind it (pointer-events-none).
- Scene Health card is decorative — should not block clicks either.
- On macOS the focus ring should be a soft violet on the Reset button when tabbed.

### 3.13 Comments tab (empty state)

1. Click **Comments** in HUD.

**Expected:**
- Side panel opens on the right with two tabs, Comments active.
- Empty state: "No comments yet" + "Click anywhere on the model to leave a comment."
- Close button (×) closes the panel.

### 3.14 Issues tab

1. Click **Issues** in HUD (visible only if `issues.length > 0`).

**Expected (sample cube):**
- Tab probably hidden because the cube has 0 viewer-eligible issues.
- For a richer model: each row shows the severity badge + title + 2-line description, clicking opens an issue popover (dark-glass, severity-colored chip).

### 3.15 Add a comment

1. Click anywhere on the visible mesh.
2. **New comment** panel appears at the bottom center.
3. Optionally type a name; type a comment body; click **Post comment**.

**Expected:**
- A round pin (amber for unresolved) appears at the click point.
- Pin position survives camera rotation.
- Comments tab counter increments to 1.

### 3.16 Resolve the comment

1. Open the Comments side panel, click the new comment.
2. Comment popover opens with the body and timestamp.
3. **In the dashboard tab**, scroll to **Client comments**, click **Resolve**.

**Expected:**
- Comment row gets green "resolved" chip.
- Viewer pin colour flips to green (status-ready) on next viewer reload.

### 3.17 Resolve / ignore / reopen an issue

> Requires a model with at least one Design QA issue. Skip if using the sample cube.

In the dashboard's Design QA section, on any open issue row:

1. Click **Resolve**.

**Expected:** Row status flips to `Resolved`, action buttons change to a single **Reopen**.

2. Click **Reopen**.

**Expected:** Row returns to `Open`, both **Resolve** and **Ignore** buttons return.

3. Click **Ignore**.

**Expected:** Row status flips to `Ignored`, only **Reopen** remains.

4. Switch the **Status** filter to `All` to confirm ignored/resolved rows are visible; switch back to `Open` to confirm they're filtered out.

---

## 4. Tearing down

```sh
pnpm -w docker:down
```

Stops Postgres / Redis / MinIO. Volumes (`postgres-data`, `redis-data`,
`minio-data`) persist — re-run `docker:up` to resume the same dev DB.

To start from a blank database next time:

```sh
pnpm -w docker:up
pnpm db:reset      # drops + remigrates + reseeds
```

---

## 5. Smoke-test result template

Paste at the bottom of your demo prep notes:

```
ViewMark smoke-test — <date>, <git sha>

docker:up                  ✅ / ❌
db:migrate:deploy + seed   ✅ / ❌
doctor (mock)              ✅ 13 OK / ❌
typecheck                  ✅ 10/10 / ❌
tests                      ✅ 135/135 / ❌
dashboard renders          ✅ / ❌
upload → READY             ✅ / ❌
AI variant (A / B / C)     <variant>
client review link works   ✅ / ❌
viewer comments work       ✅ / ❌
issue actions work         ✅ / ❌  (n/a if cube)

Notes:
```

If every line is `✅`, ViewMark is demo-ready on this laptop. Anything red blocks the demo.
