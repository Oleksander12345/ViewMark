# .max conversion — test results

Running log of real `.max → .glb` test runs. Update after every Windows run,
even (especially) the ones that fail. The tracking table in
[`test-assets.md`](test-assets.md) holds the per-file ladder; this page
records pipeline-level results and the things we learned about the
end-to-end flow.

## 2026-05-27 — First successful real conversion

**Headline:** the cube POC ran end-to-end on a local Windows stack with
3ds Max 2027.1. `doctor` came back clean, the standalone `.max → .glb`
export worked, and the ViewMark job carried the result through to the
viewer.

| Step | Outcome |
| --- | --- |
| `pnpm --filter @viewmark/max-converter-worker run doctor` | **15 OK**, 0 warnings, 0 failures |
| Standalone export: `3dsmaxbatch.exe export-to-glb.ms input:cube.max output:out.glb` | succeeded, `out.glb` produced |
| ViewMark MAX_CONVERSION job | status `READY`, `conversionProvider = MAXSCRIPT_3DSMAXBATCH` |
| End-to-end duration | ~50.9 s (includes download from MinIO, 3ds Max boot, export, upload back) |
| Viewer load | opened without browser console errors |

### Two real bugs found and fixed in this run

(Both shipped in commit `ea2885d`.)

1. **Backslashes in `-mxsString` corrupted Windows paths.** MAXScript
   interprets escape sequences such as `\t` inside string literals, so
   `C:\viewmark\tmp` was reaching the script as
   `C:\viewmark<TAB>mp`. **Fix:** `windows-local.ts` now passes
   `input:`/`output:` paths with forward slashes (`C:/viewmark/tmp/...`)
   via a `toMaxCliPath()` helper. The `.env` can still hold ordinary
   Windows paths — conversion happens only at the spawn boundary.
2. **`export-to-glb.ms` read CLI args from the wrong place.** The first
   draft assumed `3dsmaxbatch.exe` injected `-mxsString` pairs into the
   global scope as identifiers (`input`, `output`). It doesn't.
   **Fix:** the script now reads
   `maxOps.mxsCmdLineArgs[#input]` / `[#output]`, with a fallback to the
   global identifiers for compatibility with older invocation patterns.

### Why the result wasn't visually impressive yet

The first converted cube looked like a flat coloured square in the
browser. Root cause: the orbit camera defaulted to a fixed radius/angle
that worked for our seed asset but framed the small primitive head-on
without depth cues. Tracked separately under the Task 1 / viewer
improvements landing alongside this milestone.

## What this proves

- The `.max → max-conversion → 3dsmaxbatch.exe → upload → READY` path is
  real, not just architected. We can iterate on the test asset ladder
  knowing the pipeline plumbing holds.
- The doctor's pre-flight is comprehensive enough that "doctor green +
  cube green" was a sufficient signal — no infra-level surprises
  appeared during the actual run.
- Cross-machine storage (MinIO on Mac, worker on Windows) ran cleanly:
  the Mac API minted `modelUrl` against `localhost:9000` and the Mac
  browser fetched the produced `.glb` directly from MinIO with no API
  hop, matching the architecture described in
  [`max-conversion-pipeline.md`](max-conversion-pipeline.md).

## Open questions for the next run

- Textured scene: does the bundled glTF exporter emit a self-contained
  `.glb` with embedded textures, or do we need a sibling-asset
  collection step?
- Renderer-specific materials (V-Ray, Corona): how degraded is the
  output, and at what threshold do we start surfacing warnings?
- Scenes saved in a different 3ds Max version than the host: does
  `loadMaxFile` quietly auto-upgrade, or does it pop a modal that the
  batch process can't dismiss?

Continue the test-asset ladder in [`test-assets.md`](test-assets.md) and
record per-file outcomes there.
