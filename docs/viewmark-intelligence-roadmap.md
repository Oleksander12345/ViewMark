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

## Level 4 — Rule-based issues 🔜

Deterministic checks runnable without an LLM. Examples:

- `rule.geometry.tri-count-heavy` — over the heavy threshold.
- `rule.geometry.mesh-count-high` — over the heavy mesh threshold.
- `rule.texture.missing` — MAXScript already collects this; we'll surface
  the list from `ProcessingJob.metadata.notes`.
- `rule.materials.renderer-specific` — flag V-Ray / Corona / Arnold
  materials that won't survive glTF round-trip.

The shape is already defined: `SceneIssue` in
`packages/shared/src/scene-issues.ts`. **Persistence not yet added** —
when we wire this up:

1. Prisma model `SceneIssue` mirroring the type, indexed by
   `(modelVersionId, status)`.
2. Producer side: rules run in `apps/worker` after each `READY`
   transition (or after Level 5 metadata extraction). Idempotent
   upsert keyed by `(modelVersionId, type, meshName ?? '')`.
3. Consumer side: dashboard adds an "Issues" tab next to the conversion
   report; viewer overlays a numbered badge per issue with a 3D anchor.

## Level 5 — AI explanations

A single targeted LLM call per `ModelVersion` that ingests the typed
scene metadata + the list of rule-based issues and emits an `ai.summary`
SceneIssue plus higher-confidence interpretations (e.g. "this scene has
8 duplicated copies of the same chair mesh — consider instancing").

Out of scope for this task. When we add it:

- `apps/worker` runs the call asynchronously so the viewer never waits.
- Cache aggressively on Anthropic's prompt cache; the scene metadata
  blob is stable per model version, which makes it an ideal cache key.
- Token caps in env so a runaway scene can't bankrupt us.

## Level 6 — Pre-compliance checks

A library of project-type-specific rule packs. Initial targets:

- Hospitality interior packs (door widths, ADA-style clearances,
  emergency exit visibility).
- Residential packs (egress, ceiling heights, stair rise/run).

Same `SceneIssue` shape; different rule producer module. Likely shipped
as a separate package `@viewmark/compliance-rules` so designers can opt
in per-project.

---

## What lands today (Level 2 + Level 3 + Level 4 prep)

- Conversion report API endpoint + dashboard panel.
- Scene metadata extraction + Scene Health panel in the viewer.
- `SceneIssue` shared type, ready to be wired to rules in the next step.
- `viewer-core` framing/lighting/helpers split so the camera reset and
  dev helpers don't bloat the dashboard bundle.
