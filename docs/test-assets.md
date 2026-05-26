# Test assets for the .max conversion pipeline

We build confidence in the Windows converter by walking up a coverage
ladder of progressively harder scenes. Don't try a V-Ray-heavy production
scene first — it will fail and you won't know whether it's the script, the
plugin set, the materials, or the geometry. Cover the simple cases first.

This document is **the source of truth for what we've tested**. Update it
after every Windows test run; the table below is what we'll use to triage
materials, plugins, and Max-version coverage when conversion fails.

## Suggested progression

1. **Cube primitive.** Open 3ds Max, create a single box, save as .max.
   No materials, no textures, no plugins. If this fails, the pipeline is
   broken — not the scene.
2. **Single textured object.** A teapot or chair with one standard
   material and one bitmap texture. Verifies texture path resolution and
   bitmap embedding behavior.
3. **Interior scene, standard materials.** A small room with several
   objects, all using standard 3ds Max materials. Verifies multi-material
   handling.
4. **Interior scene, missing textures.** Same scene with one bitmap
   intentionally removed. Verifies the MAXScript's `missingTextures`
   detection.
5. **V-Ray scene.** A V-Ray-rendered scene with V-Ray materials. Expect
   degraded visual quality — V-Ray materials don't map cleanly to glTF
   PBR; document what survives and what doesn't.
6. **Corona scene.** Same exercise for Corona Renderer. Materials, lights,
   and procedural maps will be the failure modes.
7. **Real production interior.** Pick a recent designer file. This is
   what success ultimately looks like.

Where to source files:

- 3ds Max → File → Reset, then save the result as a known-empty baseline.
- Autodesk forums and educational repos have small `.max` test scenes.
- Khronos Group's glTF Sample Models repo has equivalents for cross-check
  but they're already `.glb`, so they're only useful as visual diff
  baselines after conversion.
- Designer files we get explicit permission to use — please don't commit
  these to the repo. Drop them in `~/Desktop/ViewMark-test-assets/` and
  reference by name in the table below.

## How to test a single file

1. Save the .max somewhere outside the repo.
2. On the MacOS dashboard, upload it to a dedicated project named after
   the file (`testfile-vraychair`, etc.).
3. Watch the Windows worker logs and dashboard status.
4. On success: open the share link and **look at the model**. A textbook
   "READY" status means nothing if the viewer renders an empty scene.
5. Add a row to the table below.

## Tracking table (fill in as we go)

| File name | Source | 3ds Max version | File size | Has textures | Uses plugins | Conversion success | Duration | Output GLB size | Viewer loads | Visual quality | Error message |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| _box-baseline.max_ | created in 3ds Max 2026 | 2026 | ~150 KB | no | none | _pending Windows_ | — | — | — | — | — |
| _teapot-textured.max_ | created in 3ds Max 2026 | 2026 | — | 1 bitmap | none | _pending Windows_ | — | — | — | — | — |
| _interior-standard.max_ | designer file | 2024 | — | yes | none | _pending Windows_ | — | — | — | — | — |
| _interior-vray.max_ | designer file | 2024 | — | yes | V-Ray 6 | _pending Windows_ | — | — | — | — | — |
| _interior-corona.max_ | designer file | 2024 | — | yes | Corona 11 | _pending Windows_ | — | — | — | — | — |

**Conversion success** column values:

- `OK` — `ModelVersion.status=READY`, viewer renders the scene roughly
  matching the source.
- `OK (degraded)` — converted but visual quality dropped significantly
  (typical V-Ray/Corona outcome).
- `FAIL` — `ModelVersion.status=FAILED`. Paste the
  `ModelVersion.errorMessage` into the table.
- `BLOCKED` — could not test (e.g. plugin missing).

**Visual quality** is a subjective 1–5; 1 = "I can't tell what this is",
5 = "indistinguishable from the source render". Write a sentence too.

## What to do when a file fails

1. Don't try a different file yet — diagnose this one first.
2. `ProcessingJob.metadata` has the command we ran, the temp dir, and
   sizes. Find it in Prisma Studio:
   ```bash
   pnpm -w db:studio
   ```
3. If `MAX_CONVERTER_KEEP_FAILED_TEMP=true` (recommended on Windows), the
   `C:\viewmark\tmp\<job>\` dir holds `stdout.log`, `stderr.log` and any
   partial output.
4. Open the .max in 3ds Max manually. Watch for modal dialogs that the
   batch process can't dismiss (missing plugin prompts, "Save changes?",
   asset-pack warnings).
5. If it's V-Ray/Corona related, that's expected — capture the specific
   material types in the table so we know what to support later.
