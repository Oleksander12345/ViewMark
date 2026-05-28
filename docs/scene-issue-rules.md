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

## Initial rules and thresholds

Thresholds live in `RULE_THRESHOLDS` inside
[`rules.ts`](../packages/scene-analyzer/src/rules.ts). Update them there
and update this table at the same time.

| Rule | Severity | Trigger |
| --- | --- | --- |
| `scene.geometry.no-renderable-meshes` | CRITICAL | `meshCount === 0` OR `renderableMeshCount === 0`. Short-circuits — no other rules run. |
| `scene.geometry.tri-count-heavy` (WARNING) | WARNING | `triangleCount ≥ 1_500_000` |
| `scene.geometry.tri-count-heavy` (CRITICAL) | CRITICAL | `triangleCount ≥ 3_000_000` |
| `scene.geometry.mesh-count-high` | WARNING | `renderableMeshCount ≥ 1200` |
| `scene.performance.mobile-warning` | INFO | `triangleCount ≥ 400_000` OR `renderableMeshCount ≥ 400`, **and** none of the heavier rules above fired. |
| `scene.materials.none` | INFO | `materialCount === 0` |
| `scene.bounds.too-small` | INFO | `bounds.diagonal < 0.05` meters (likely mm/cm export) |
| `scene.bounds.too-large` | INFO | `bounds.diagonal > 500` meters (likely feet/cm export) |
| `scene.analysis.failed` | INFO | Persisted only when the analyzer itself throws. |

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
- The analyzer reads `.glb` natively and `.gltf` JSON without resolving
  external `.bin`/textures. For our pipeline this is fine: native uploads
  are usually `.glb`, and the converter produces `.glb`.
- All rules currently target the **whole model**. Per-mesh checks
  (e.g. "this specific chair has 800k triangles") will need a different
  data flow and are not in scope yet.
- We don't yet inspect material extensions, so V-Ray / Corona /
  Arnold-flavored materials look like the default PBR fallback in the
  count.

## Planned rules

The shapes already exist as `SceneIssueType` identifiers — adding them
is mostly about deciding the analyzer signal and threshold.

| Rule | Producer signal | Status |
| --- | --- | --- |
| `scene.texture.missing` | MAXScript `report.json.missingTextures` (windows-local) + analyzer texture URI resolution | Planned. Producer in place for `.max` conversions; analyzer side needs URI walker. |
| `scene.materials.renderer-specific` | Analyzer flag for material extensions glTF doesn't natively understand (V-Ray, Corona, Arnold) | Planned. Needs a glTF extension parser. |
| `scene.geometry.floating-object` | Per-mesh bounding box vs. floor plane (lowest Y) | Planned. Needs per-mesh analysis. |
| `scene.geometry.below-floor` | Per-mesh AABB y_min < 0 (or below detected floor) | Planned. |
| `scene.geometry.intersections` | Mesh-mesh AABB overlap (coarse). Full BVH later. | Planned. Coarse first pass would be cheap. |
| `scene.geometry.scale-anomaly` | Per-mesh bounding box vs. siblings — flags an item 100× the size of nearby furniture (often a unit-swap mistake on a single mesh) | Planned. |

When a rule lands, add it to this file and to `SCENE_ISSUE_TYPES` in
`packages/shared/src/scene-issues.ts`.

## Test coverage

Unit tests live in `packages/scene-analyzer/test/`:

- `rules.test.ts` — every threshold above is exercised with a baseline
  fixture and small overrides.
- `persist.test.ts` — verifies the dedup contract: `source=RULE` rows
  are replaced, `MANUAL` and `AI` rows survive.

Run with `pnpm --filter @viewmark/scene-analyzer run test`.
