# ViewMark Intelligence — roadmap

ViewMark Intelligence is the umbrella for everything we layer on top of a
loaded model to make the review session smarter: explaining what the
converter did, surfacing issues, and eventually proposing fixes.

This is staged so each level ships standalone and is useful on its own —
we don't gate the dashboard polish work behind any AI step.

---

## Level 1 — Conversion ✅

Shipped. Designers upload `.max`, the windows-local converter runs
`3dsmaxbatch.exe` + our MAXScript, processed `.glb` lands in storage,
viewer opens it. See
[`max-conversion-pipeline.md`](max-conversion-pipeline.md) and
[`max-conversion-test-results.md`](max-conversion-test-results.md).

## Level 2 — Conversion report ✅ (this milestone)

A dashboard panel that explains **what happened** to a given model
version: source format, who converted it, when, how long it took, input
vs output size, error message, operator details (script path, temp dir,
command). Read straight from `ModelVersion` + the latest
`ProcessingJob` via `GET /model-versions/:id/conversion-report`.

UI lives in `apps/web/src/app/dashboard/projects/[projectId]/conversion-report.tsx`.

## Level 3 — Scene metadata ✅ (this milestone, foundation)

After model load, the viewer extracts a typed snapshot of the scene
(meshes, materials, textures, vertex/triangle counts, bounding box) via
`packages/viewer-core/src/metadata.ts`. The viewer renders a small
**Scene Health** panel (good / medium / heavy) using deterministic
thresholds defined in `scorePerformance()`.

Metadata is currently extracted client-side per session. Persisting it
on `ModelVersion.metadata` is the natural next step so the dashboard can
show health without opening the viewer.

## Level 4 — Rule-based issues ✅ (this milestone)

Deterministic checks runnable without an LLM. The first set:

- `scene.geometry.no-renderable-meshes`
- `scene.geometry.tri-count-heavy` (WARNING + CRITICAL escalation)
- `scene.geometry.mesh-count-high`
- `scene.performance.mobile-warning`
- `scene.materials.none`
- `scene.bounds.too-small` / `scene.bounds.too-large`
- `scene.analysis.failed` (only when the analyzer itself throws)

Thresholds, severities, and planned rules live in
[`scene-issue-rules.md`](scene-issue-rules.md).

### Architecture as shipped

- **Producer:** `packages/scene-analyzer` reads the processed `.glb` via
  `@gltf-transform/core`, returns a typed `SceneAnalysisResult`. A pure
  `runRules()` consumes that and emits `RuleIssueCandidate[]`.
- **Persistence:** Prisma model `SceneIssue` with `SceneIssueSeverity`,
  `SceneIssueSource`, `SceneIssueStatus` enums and
  `(modelVersionId, status)`, `(modelVersionId, type)`, `(severity)`
  indexes. `persistRuleIssues()` does a delete-then-create inside a
  single transaction so a reprocess is idempotent and never loses
  MANUAL / AI issues.
- **Trigger:** both workers (`apps/worker` for native GLB,
  `apps/max-converter-worker` for `.max`) call `runSceneAnalysis()`
  after a successful `READY` transition. Analyzer failures are
  non-fatal — the version stays `READY` and a single `scene.analysis.failed`
  INFO issue is persisted.
- **API:** `GET /model-versions/:id/issues` (full list, dashboard) and
  `…/issues/summary` (counts), plus `PATCH /scene-issues/:id/resolve|ignore|reopen`.
- **Viewer:** the share-link payload now ships an `issues` array
  (OPEN issues only, trimmed shape). The HUD shows an Issues counter
  button; positioned issues become a square ring-pin in a colour
  matched to severity. Comments and issue pins are tracked in
  separate maps so they cannot collide.
- **Dashboard:** new Issues section with severity badges + resolve /
  ignore / reopen buttons. Conversion Report now shows critical /
  warning / info counts directly under the timing summary.

## Level 5 — AI explanations ✅

Single targeted Anthropic call per `ModelVersion` after rule-based
analysis completes. Implemented in `packages/ai-summary`; full surface
documented in `docs/ai-summary.md`.

- Both workers (`apps/worker`, `apps/max-converter-worker`) build a
  single provider at startup via `createAiSummaryProvider(process.env)`
  and invoke `runAiSummary` after `runSceneAnalysis` returns
  successfully. The AI step never blocks `READY`.
- Disabled by default. Requires `ANTHROPIC_API_KEY` and the absence of
  `AI_SUMMARY_DISABLED=true`; otherwise a `NoopAiSummaryProvider`
  short-circuits the runner cleanly.
- Stored as a single `SceneIssue` row with `source='AI'`,
  `type='ai.summary'`, `severity='INFO'`. Dedup deletes only previous
  AI summary rows for the same `ModelVersion` — RULE / MANUAL / other AI
  issue types are untouched.
- Failures are non-fatal: recorded as `ModelVersion.metadata.aiSummaryError`
  with a truncated message, cleared on the next successful run.
- Public viewer payload (`apps/api/share-links.service.ts`) explicitly
  excludes `ai.summary` to keep designer-only context out of share links.
- Prompt-caching the stable system prompt via Anthropic's `ephemeral`
  cache_control so repeat calls within ~5 minutes reuse the prefix.
- Path-leakage guardrails: metadata whitelist, missing-texture basenames
  only (≤ 8), perMesh capped to top 30 by triangle count, host-path
  redaction on conversion error messages.
- Dashboard renders the summary with a violet **AI** badge and a
  dedicated structured panel — priority chip, recommendations,
  risk areas, client-friendly summary.

## Level 6 — Pre-compliance checks

A library of project-type-specific rule packs. Initial targets:

- Hospitality interior packs (door widths, ADA-style clearances,
  emergency exit visibility).
- Residential packs (egress, ceiling heights, stair rise/run).

Same `SceneIssue` shape; different rule producer module. Likely shipped
as a separate package `@viewmark/compliance-rules` so designers can opt
in per-project.

---

## What lands today (Level 4)

- `packages/scene-analyzer` — GLB analyzer (via `@gltf-transform/core`),
  pure rule engine, idempotent persistence helper.
- Prisma `SceneIssue` model + migration `scene_issues`.
- API endpoints: list / summary / resolve / ignore / reopen.
- Both workers automatically run scene analysis after `READY`.
- Dashboard Issues section + Conversion Report integration with
  critical / warning / info counts.
- Viewer HUD Issues badge, side panel, and per-issue popovers; pins
  for issues that carry a 3D anchor.
- Unit tests for the rule engine thresholds and the dedup contract.
- Docs: [`scene-issue-rules.md`](scene-issue-rules.md) describes the
  full rule catalog + planned ones.

## Level 4 increment ✅ — per-mesh + missing textures

Object-level analysis lights up real issues for designers:

- `SceneAnalysisResult.perMesh` — one entry per node-instance (name,
  triangle count, vertex count, material name, world-space bounds with
  center used as the viewer pin anchor).
- New object-level rules: `scene.geometry.mesh-tri-count-heavy`
  (WARN→CRITICAL escalation), `scene.geometry.scale-anomaly` (median +
  ratio), `scene.geometry.tiny-object-anomaly` (unit-scale slip
  detector).
- `scene.texture.missing` — pulled out of the MAXScript export report
  via `ProcessingJob.metadata.notes.missingTextures`. Paths stay in
  `issue.metadata` (dashboard-only); the public viewer description
  carries only the count.
- `SceneIssueDto` now exposes `metadata` to the dashboard. The viewer
  payload (`ViewerSceneIssueDto`) is unchanged — paths and other
  potentially-sensitive bits never reach the public viewer.
- Dashboard renders `meshName` as a prominent chip on each issue and a
  collapsible **Details** block for the `metadata`. Missing-texture
  issues get their own collapsed path list.
- Tests: 21 in `scene-analyzer` (was 10) — adds per-mesh extraction on
  an in-memory glTF document, all four new rules, and the
  missing-texture side-channel contract.

## Level 4 increment ✅ — persistent scene intelligence snapshot

The analysis result is now durable on `ModelVersion.metadata.sceneAnalysis`,
so the dashboard, future reports, and future AI consumers all read the
same versioned shape. See
[`scene-analysis-metadata.md`](scene-analysis-metadata.md) for the full
contract.

- `buildPersistableAnalysis()` + `persistSceneAnalysis()` /
  `persistSceneAnalysisError()` in `@viewmark/scene-analyzer` —
  versioned snapshot, safe merge (`metadata` keys are preserved),
  truncation policy.
- **perMesh cap:** `SCENE_ANALYSIS_PERMESH_LIMIT = 2_000`. The rule
  engine always sees the **full** in-memory `perMesh`; only the
  persisted snapshot is capped. Truncation rank is
  `(triangleCount desc, bounds.diagonal desc)` so heavy meshes always
  survive.
- `GET /model-versions/:id/scene-analysis` (dashboard-only) returns
  `{ available, sceneAnalysis, error }`.
- Dashboard **Scene metadata** panel: summary numbers, performance
  badge, analyzed timestamp, perMesh count with truncation note, and a
  collapsible "Top heavy meshes" table (sorted by triangle count).
- Conversion Report shows a compact `Scene metadata: ~ N tris · N
  meshes · <tier> · analyzed X` line directly under the scene-checks
  summary.
- **Error policy:** a failed re-run records `sceneAnalysisError`
  *without* clobbering a previously valid snapshot — the dashboard
  shows both side by side. The next successful run clears the marker.
- This is the canonical input for:
  - **Level 5 — AI explanations** (snapshot is stable per
    `ModelVersion`, ideal Anthropic prompt-cache key);
  - **spatial rules** (below-floor, intersections, floating-object —
    all need persisted per-mesh bounds);
  - **version comparison** (diff two snapshots);
  - **PDF reports**.
- Tests: scene-analyzer up to **33** (was 21) — adds
  `persistable.test.ts` (truncation, performance verdict) and
  `analysis-store.test.ts` (merge preserves keys, success clears prior
  error, failure does NOT overwrite a valid snapshot, error message is
  truncated for safety).

## Level 4 increment ✅ — spatial-relation rules

The first geometry-aware rules light up after the per-mesh snapshot
already produced by previous increments:

- **Floor detection** — `detectFloor(analysis)` picks a low + flat +
  large mesh as the floor candidate, returns `{ floorY, confidence,
  source, floorMeshName }`. Falls back to scene `min.y` with
  `confidence: 'low'` when no flat candidate exists. Confidence rises
  to `high` when the chosen mesh's name contains `floor` / `ground` /
  `base`.
- **`scene.geometry.below-floor`** — flags any bounded mesh whose
  `min.y` is more than 5 cm below the detected floor (excludes the
  floor itself). Position is `bounds.center`; metadata carries the
  floor it was compared against and the floor-detection confidence.
- **`scene.geometry.floating-object`** — flags meshes sitting
  more than 50 cm above the detected floor. Furniture-named objects
  always trigger; generic objects must also be medium-sized
  (`0.2 m ≤ diagonal ≤ 5 m`). Severity escalates from INFO → WARNING
  when a furniture-named object is more than 1 m above the floor.
  Excludes wall/ceiling/light/curtain-style names completely.
- **`scene.geometry.intersections`** — coarse AABB-overlap between
  bounded meshes. Excludes the detected floor and room-envelope names
  (wall/floor/ceiling/room/baseboard/molding/envelope). Dedupes
  alphabetically by name pair (`A-B == B-A`). Capped at 50 issues per
  model version; the inner loop is bounded by sampling top-2,000
  meshes by AABB volume when more qualify.
- All three rules share a single floor-detection pass; thresholds live
  in `RULE_THRESHOLDS.{ belowFloor, floating, intersection }` and the
  name keyword lists.
- **No UI changes were necessary** — the existing dashboard renders
  `meshName`, position-anchored issues, and metadata generically, and
  the viewer already projects per-issue pins for positioned issues.
- Tests: scene-analyzer up to **55** (was 33) — adds `floor.test.ts`
  (5 floor-detection tests) and `spatial-rules.test.ts` (13 spatial
  rule tests).
- Docs: full table + heuristic explanation + limitations in
  [`scene-issue-rules.md`](scene-issue-rules.md).
