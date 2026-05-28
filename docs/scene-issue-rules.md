# Scene-issue rules

Deterministic checks that run after every `ModelVersion` becomes `READY`.
No AI yet — this is Level 4 of the ViewMark Intelligence roadmap.

The analyzer that produces the input lives in
[`packages/scene-analyzer`](../packages/scene-analyzer/). The rule engine
(`runRules`) is a pure function — `SceneAnalysisResult` in, list of
`RuleIssueCandidate` out — so it's straightforward to unit-test and to
tweak thresholds without touching the call sites.

## How rules run

1. A worker (`apps/worker` for native GLB, `apps/max-converter-worker`
   for `.max`) finishes processing and marks the version `READY`.
2. The worker calls `runSceneAnalysis()` with the processed storage key.
3. The analyzer pulls bytes from storage, passes them to
   `@gltf-transform/core`, and produces a `SceneAnalysisResult`.
4. `runRules()` evaluates the result against the thresholds below.
5. `persistRuleIssues()` deletes the model version's existing
   `source=RULE` issues and inserts the new batch in a transaction.
   `MANUAL` and `AI` issues are untouched.
6. If anything in steps 3-5 throws, a single
   `scene.analysis.failed` INFO issue is persisted instead. The
   `ModelVersion` stays `READY`.

## Scene-level vs object-level

There are two kinds of rules:

- **Scene-level** — derived from aggregate counts on the whole model
  (total triangles, total meshes, scene bounding box, etc.). These never
  carry `meshName` or `position`, so they appear in the dashboard list
  and the viewer's Issues panel but never as a pin in 3D.
- **Object-level** — derived from the per-node-instance `perMesh`
  entries. These carry `meshName` and `position` (mesh bounding-box
  center), so the viewer renders them as a coloured square pin next to
  the offending object.

The current set:

## Rules and thresholds

Thresholds live in `RULE_THRESHOLDS` inside
[`rules.ts`](../packages/scene-analyzer/src/rules.ts). Update them
there and update this table at the same time.

### Scene-level

| Rule | Severity | Trigger |
| --- | --- | --- |
| `scene.geometry.no-renderable-meshes` | CRITICAL | `meshCount === 0` OR `renderableMeshCount === 0`. Short-circuits — no other rules run. |
| `scene.geometry.tri-count-heavy` (WARNING) | WARNING | total `triangleCount ≥ 1_500_000` |
| `scene.geometry.tri-count-heavy` (CRITICAL) | CRITICAL | total `triangleCount ≥ 3_000_000` |
| `scene.geometry.mesh-count-high` | WARNING | `renderableMeshCount ≥ 1200` |
| `scene.performance.mobile-warning` | INFO | total `triangleCount ≥ 400_000` OR `renderableMeshCount ≥ 400`, **and** none of the heavier rules above fired. |
| `scene.materials.none` | INFO | `materialCount === 0` |
| `scene.bounds.too-small` | INFO | `bounds.diagonal < 0.05` meters (likely mm/cm export) |
| `scene.bounds.too-large` | INFO | `bounds.diagonal > 500` meters (likely feet/cm export) |
| `scene.geometry.tiny-object-anomaly` | INFO | ≥ 20 meshes are smaller than 0.05 m **and** at least 25% of bounded meshes are tiny |
| `scene.texture.missing` | WARNING | `ProcessingJob.metadata.notes.missingTextures` (or `metadata.report.missingTextures`) is a non-empty array. Paths live in `metadata.paths` (dashboard-only) — never in the description (which flows to the public viewer). |
| `scene.analysis.failed` | INFO | Persisted only when the analyzer itself throws. |

### Object-level (per `perMesh` entry)

| Rule | Severity | Trigger |
| --- | --- | --- |
| `scene.geometry.mesh-tri-count-heavy` | WARNING | a single mesh has `triangleCount ≥ 300_000` |
| `scene.geometry.mesh-tri-count-heavy` | CRITICAL | a single mesh has `triangleCount ≥ 750_000` |
| `scene.geometry.scale-anomaly` | WARNING | bounded meshes ≥ 5, one mesh's bounding-box diagonal is **≥ 20×** the median and itself **> 10 m**. |
| `scene.geometry.scale-anomaly` | CRITICAL | bounded meshes ≥ 5, one mesh's bounding-box diagonal is **≥ 50×** the median (size guard not applied — at 50× we trust it's a real outlier). |

Dedup behavior:

- `mesh-tri-count-heavy` dedupes by `name`, so an instanced chair
  appearing 50× emits one issue, not 50.
- `scale-anomaly` also dedupes by `name`.
- Both use the mesh's world-space bounding-box `center` as `position`,
  so the viewer pin lands on (or near) the offending object.

Severity scale:

- **INFO** — worth knowing, doesn't block sharing.
- **WARNING** — likely to bite some clients (perf, missing assets).
- **CRITICAL** — blocks the viewer or makes the scene unusable.

## Limitations (today)

- Bounds are computed by walking the glTF node graph and projecting each
  primitive's accessor min/max through the accumulated matrix. Skinned
  and morphed meshes report rest-pose bounds — close enough for the
  bounds-too-large / bounds-too-small sanity checks, but you should not
  trust the number to the millimeter.
- Per-mesh entries record one row per **node-instance**. A glTF mesh
  referenced by multiple nodes contributes multiple `perMesh` entries
  with identical counts but different bounds — that's intentional, it's
  what lets `scene.geometry.scale-anomaly` flag a single mis-scaled
  copy of an otherwise normal mesh.
- The analyzer reads `.glb` natively and `.gltf` JSON without resolving
  external `.bin`/textures. For our pipeline this is fine: native uploads
  are usually `.glb`, and the converter produces `.glb`.
- We don't yet inspect material extensions, so V-Ray / Corona /
  Arnold-flavored materials look like the default PBR fallback in the
  count.
- `scene.texture.missing` depends on the MAXScript export emitting a
  `missingTextures` array under `ProcessingJob.metadata.notes` (or
  `.report`). It currently only fires for `.max` jobs that ran through
  the windows-local converter. Native GLB/GLTF uploads won't trip it.
- Missing-texture **paths** are kept in `issue.metadata.paths`
  (dashboard-only). The `description` only mentions the count, so the
  public viewer payload never leaks file paths from the converter host.

## Planned rules

The shapes already exist as `SceneIssueType` identifiers — adding them
is mostly about deciding the analyzer signal and threshold.

| Rule | Producer signal | Status |
| --- | --- | --- |
| `scene.materials.renderer-specific` | Analyzer flag for material extensions glTF doesn't natively understand (V-Ray, Corona, Arnold) | Planned. Needs a glTF extension parser. |
| `scene.geometry.floating-object` | Per-mesh bounding box vs. floor plane (lowest Y) | Planned. Per-mesh data is in place; needs floor detection. |
| `scene.geometry.below-floor` | Per-mesh AABB y_min < 0 (or below detected floor) | Planned. Per-mesh data is in place. |
| `scene.geometry.intersections` | Mesh-mesh AABB overlap (coarse). Full BVH later. | Planned. Coarse first pass would be cheap on top of `perMesh`. |

When a rule lands, add it to this file and to `SCENE_ISSUE_TYPES` in
`packages/shared/src/scene-issues.ts`.

## Test coverage

Unit tests live in `packages/scene-analyzer/test/`:

- `rules.test.ts` — every threshold above is exercised with a baseline
  fixture and small overrides. Includes object-level rules and the
  missing-textures side-channel.
- `persist.test.ts` — verifies the dedup contract: `source=RULE` rows
  are replaced, `MANUAL` and `AI` rows survive.
- `perMesh.test.ts` — builds tiny glTF documents in-memory with
  `@gltf-transform/core` and asserts perMesh counts + bounds + materials
  + determinism on identical inputs.

Run with `pnpm --filter @viewmark/scene-analyzer run test`.
