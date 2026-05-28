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

### Spatial (uses detected floor + per-mesh AABB overlap)

| Rule | Severity | Trigger |
| --- | --- | --- |
| `scene.geometry.below-floor` | WARNING | mesh `bounds.min.y` is **> 0.05 m** below the detected floor and the mesh isn't itself the detected floor. |
| `scene.geometry.floating-object` | INFO | mesh sits **> 0.5 m** above the floor *and* either has a furniture-like name, or has diagonal in `[0.2, 5]` m (generic medium-size guard). |
| `scene.geometry.floating-object` | WARNING | furniture-named mesh sits **> 1 m** above the floor. |
| `scene.geometry.intersections` | WARNING | two bounded meshes share an AABB overlap whose largest axis dimension is **> 0.05 m**. Detected floor and `wall/floor/ceiling/room/baseboard/molding/envelope` names are excluded from candidates. Issues capped at **50 per model version**; participating meshes capped at top **2,000** by volume. |

Dedup behavior:

- `mesh-tri-count-heavy`, `scale-anomaly`, `below-floor`, and
  `floating-object` all dedupe by `meshName`, so an instanced chair
  appearing 50× emits one issue, not 50.
- `intersections` dedupes by **alphabetical pair key** (`A-B` and `B-A`
  produce a single issue with `meshA <= meshB`). It also skips pairs
  where both entries share the same name (instanced meshes can't
  meaningfully intersect themselves for the dashboard).
- All four spatial-aware rules use the mesh's world-space bounding-box
  `center` (intersections: the *overlap* center) as `position`, so the
  viewer pin lands on (or near) the offending object.

### Floor detection heuristic

`scene.geometry.below-floor`, `floating-object`, and `intersections`
all share a single floor-detection pass run once per analysis:

1. Filter `perMesh` for entries with:
   - `bounds.size.y ≤ 0.2 m` (flat),
   - `bounds.size.x * bounds.size.z ≥ 4 m²` (large XZ footprint),
   - `bounds.min.y - sceneMinY ≤ 0.5 m` (near scene bottom).
2. Pick the lowest, then the largest XZ-area tie-breaker.
3. If the chosen mesh's `name` contains `floor` / `ground` / `base` →
   `confidence = 'high'`; otherwise `confidence = 'medium'`.
4. No flat candidate → fall back to `scene.bounds.min.y` with
   `confidence = 'low'` and `source = 'scene-min-y'`.

The `confidence` and `floorMeshName` ride into each spatial issue's
`metadata`, so the dashboard can show *which* mesh ViewMark thought was
the floor when a result looks wrong.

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
- **Spatial false positives.** The three spatial rules are intentionally
  coarse — they read AABBs only, not actual geometry. Expect:
  - **below-floor** to fire on rugs that are exactly co-planar with the
    floor (tolerance is 5 cm, but extreme cases can slip through);
    fixable by raising `RULE_THRESHOLDS.belowFloor.tolerance`.
  - **floating-object** to occasionally flag wall-mounted shelves /
    pictures named something generic. Adding the offending name
    substring to `RULE_THRESHOLDS.floating.excludeKeywords` resolves it.
  - **intersections** to flag objects that *visibly* overlap but
    don't actually intersect at mesh level (e.g. a chair's bounding box
    overlaps a table because of its tilted back). Mesh-level
    intersection testing is out of scope today.
- **Floor mis-detection.** When `confidence == 'low'`, the floor is just
  the scene's `min.y` — spatial rules will fire correctly for clearly
  underground objects but anything within a meter of the bottom is
  effectively un-checked. The `floorDetectionConfidence` field on each
  spatial issue makes this visible in the dashboard.

## Planned rules

The shapes already exist as `SceneIssueType` identifiers — adding them
is mostly about deciding the analyzer signal and threshold.

| Rule | Producer signal | Status |
| --- | --- | --- |
| `scene.materials.renderer-specific` | Analyzer flag for material extensions glTF doesn't natively understand (V-Ray, Corona, Arnold) | Planned. Needs a glTF extension parser. |

Future spatial extensions:

- **Mesh-level intersection** — replace AABB-only overlap with a
  triangle-vs-triangle test (or a coarse BVH pass) for high-confidence
  intersection issues.
- **Floor detection: multi-floor / split-level** — today we assume a
  single floor plane. A real two-storey scene needs cluster detection on
  the flat candidates.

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
- `persistable.test.ts` — versioned snapshot shape + perMesh truncation
  + performance verdict thresholds.
- `analysis-store.test.ts` — safe-merge persistence + error-path
  contract (failure never clobbers a previously valid snapshot).
- `floor.test.ts` — floor detection across the four branches (high /
  medium / low / fallback) plus tie-breaks.
- `spatial-rules.test.ts` — below-floor / floating / intersections
  covering severities, dedup (A-B vs B-A), tolerances, the per-version
  cap on intersection issues, and name-based exclusions.

Run with `pnpm --filter @viewmark/scene-analyzer run test`.
