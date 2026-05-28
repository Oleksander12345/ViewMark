# Persisted scene analysis

Every successful run of `runSceneAnalysis()` writes a structured
snapshot into the `ModelVersion.metadata` JSON column under the
`sceneAnalysis` key. This page describes the shape, the safety
boundaries, and what consumers can expect.

## Why persist at all

We already feed the live analyzer result into the rule engine before
writing issues. Persisting the snapshot gives us:

- **Dashboard Scene Metadata panel** without re-loading the model in
  Babylon.
- **Conversion Report compact summary** (triangle count, mesh count,
  performance verdict, analyzed time).
- **Forensic debugging** when a designer reports "this scene used to
  load fine yesterday".
- **Future spatial rules** that work on a stored `perMesh` array
  without re-reading the GLB.
- **Future AI explanations** (Level 5) — `metadata.sceneAnalysis` is
  the input the LLM step caches against.
- **Future PDF reports** and **future version comparison** —
  same data shape, dashboard-only consumer.

## Persistence point

`apps/worker/src/jobs/process-model.ts` and
`apps/max-converter-worker/src/main.ts` both call `runSceneAnalysis()`
after the model is `READY`. Inside that helper:

1. `analyzeBuffer()` produces a `SceneAnalysisResult` (with the full
   `perMesh` array, no caps).
2. `runRules()` runs against that full result.
3. `persistRuleIssues()` writes the issues in a transaction.
4. `buildPersistableAnalysis()` turns the result into a sanitized,
   versioned, possibly-capped snapshot.
5. `persistSceneAnalysis()` merges that snapshot into
   `ModelVersion.metadata`.

The rule engine **always sees the full analysis**. Only the persisted
snapshot is capped.

## Shape

```ts
metadata.sceneAnalysis = {
  version: 1,                    // bump when shape changes
  analyzedAt: string,            // ISO timestamp
  source: 'scene-analyzer',      // reserved
  summary: {
    meshCount,
    renderableMeshCount,
    materialCount,
    textureCount,
    vertexCount,
    triangleCount,
    rootNodeCount,
    sceneCount,
    fileSize,
    bounds: { min, max, size, diagonal } | null,
    performance: 'good' | 'medium' | 'heavy',
  },
  perMesh: [{ name, vertexCount?, triangleCount?, materialName?, bounds? }],
  perMeshTruncated: boolean,
  originalPerMeshCount: number,
  limit: number,                 // cap echoed back, today 2000
}
```

Identical to the TypeScript shape `PersistedSceneAnalysis` in
[`packages/scene-analyzer/src/persistable.ts`](../packages/scene-analyzer/src/persistable.ts).

## What is intentionally NOT persisted

- **The raw glTF Document.** It's huge, recoverable from storage, and
  we don't want to mirror it in Postgres.
- **`SceneAnalysisResult.fileSize`** as an extra row — it's already
  on the model version row separately. Mirroring it inside the summary
  is intentional (one fetch, one shape).
- **Texture URIs / bitmap paths.** The MAXScript-side missing-texture
  list lives on `ProcessingJob.metadata.notes.missingTextures` and
  surfaces through `SceneIssue.metadata.paths` (dashboard-only). It is
  not duplicated into the persisted scene-analysis snapshot.
- **Anything from `ProcessingJob.metadata`.** That blob stays where it
  is; this page is exclusively about `ModelVersion.metadata`.

## perMesh truncation

Real interior scenes can reach 5,000+ meshes. Persisting all of them
would blow up DB rows and dashboard fetch size for marginal benefit
(operators inspect the top few, not the long tail).

Today's policy, defined in
[`persistable.ts`](../packages/scene-analyzer/src/persistable.ts):

- Hard cap: `SCENE_ANALYSIS_PERMESH_LIMIT = 2_000`.
- When `perMesh.length > limit`:
  - sort by `(triangleCount desc, bounds.diagonal desc)`,
  - keep the top `limit` entries,
  - set `perMeshTruncated: true`,
  - record `originalPerMeshCount` and `limit` so consumers can
    explain the gap.

The heaviest meshes are kept on purpose: they're the ones designers
need to inspect (the rule engine has already flagged them).

To raise/lower the cap, change `SCENE_ANALYSIS_PERMESH_LIMIT`. The
field is a data-shape change — bump `version` if you also change the
sort key or rename fields.

## Privacy and safety

- The persisted snapshot is **dashboard-only**. It's exposed via
  `GET /model-versions/:id/scene-analysis`. The public viewer payload
  never sees it — viewer-side metadata is computed client-side from
  the Babylon scene.
- `mesh.name` values come from the original `.max`/`.glb` node names.
  Designers occasionally name nodes with project codes or client
  initials; we don't redact them but we also don't expose them outside
  the dashboard.
- `sceneAnalysisError.message` is capped at 500 characters before
  persistence to avoid spilling long stack traces or paths into the
  blob.

## Failure handling

If `runSceneAnalysis()` throws or returns `ok: false`:

1. `scene.analysis.failed` INFO issue is still created so the
   dashboard surfaces something.
2. `persistSceneAnalysisError()` records
   `metadata.sceneAnalysisError = { message, analyzedAt }`.
3. **A previously valid `metadata.sceneAnalysis` is NOT overwritten.**
   The dashboard then shows "last successful analysis: X" plus a
   warning that the latest re-run failed — designers can still inspect
   the prior snapshot.

On the next successful run, `persistSceneAnalysis()` clears the
`sceneAnalysisError` key automatically.

## API endpoint

```
GET /model-versions/:modelVersionId/scene-analysis
```

Always returns 200 with:

```ts
{
  modelVersionId: string,
  available: boolean,
  sceneAnalysis: PersistedSceneAnalysisDto | null,
  error: { message: string, analyzedAt: string } | null,
}
```

`available` distinguishes "snapshot present" from "not analyzed yet"
(or stuck at error). The dashboard uses it to render different states.

## Future uses

This is the canonical input we expect to feed:

- **Level 5 — AI explanations.** The snapshot is stable per model
  version, which makes it an ideal Anthropic prompt-cache key.
- **Spatial rules** (below-floor, intersections, floating-object). All
  need per-mesh bounds, all already present.
- **Version comparison** (Level 4+). Diffing two snapshots
  highlights "this revision added 250k triangles to the chair".
- **PDF reports.** A renderer over the same shape; same data feeds
  the dashboard panel today.

When you add a new consumer, treat the shape as a contract — bump
`version` if you need to change it, and keep the old reader working.
