# .max conversion pipeline

## Why .max requires Windows / 3ds Max

`.max` is the proprietary scene format of Autodesk 3ds Max. There is no
open-source library that can read it — the only supported way to extract
geometry, materials, and scene structure is to drive 3ds Max itself with
MAXScript. 3ds Max ships for **Windows only** (also macOS via cloud rendering
services in some packages, but not as a self-hostable runtime). It cannot
be run inside Docker.

The main developer machine is MacOS, so the pipeline runs in **mock mode**
locally and will be flipped to **windows-local mode** on a Windows host once
one is available.

The first real Windows POC has been validated on a local Windows stack with
Autodesk 3ds Max 2027.1: `doctor` passed, standalone `.max` -> `.glb`
export passed, the `MAX_CONVERSION` job completed, `ModelVersion` became
`READY`, and the viewer opened without browser console errors.

We do not use Autodesk Platform Services (APS) yet. Going through APS would
solve the OS problem at the cost of a per-conversion fee and an additional
external dependency. We may revisit that after the self-hosted flow is
proven.

## High-level flow

```
designer uploads .max
    │
    ▼
API: ModelVersion(sourceFormat=MAX, status=UPLOADING → QUEUED)
      ProcessingJob(type=MAX_CONVERSION, status=QUEUED)
      → enqueued on bullmq queue "max-conversion"
    │
    ▼
apps/max-converter-worker picks the job
    │
    ├─ MAX_CONVERTER_MODE=mock  ────────► copies sample GLB to processedKey
    │                                     conversionProvider=MOCK
    │
    └─ MAX_CONVERTER_MODE=windows-local ► downloads .max → temp dir
                                          spawns 3dsmaxbatch.exe + MAXScript
                                          uploads produced .glb to processedKey
                                          conversionProvider=MAXSCRIPT_3DSMAXBATCH
    │
    ▼
ModelVersion.status → READY
Project.activeModelVersionId → this version
    │
    ▼
share link → /viewer/<shareId> loads the processed GLB
3D comments work exactly like for native GLB/GLTF uploads
```

## Pipeline state machine

```
UPLOADING  ──API stream──►  QUEUED  ──worker picks──►  CONVERTING (MAX)
                                                          │
                                                          ▼
                                                       READY  ◄── upload processed.glb succeeds
                                                          │
                                                          ▼
                                                       FAILED (with errorMessage)
```

For native GLB/GLTF the pipeline is shorter:
`UPLOADING → QUEUED → OPTIMIZING → READY` (or `FAILED`).

## Modes

### `mock` (default for MacOS / Linux dev)

The worker pretends to convert by **copying a configured sample GLB** as the
"converted" output. Pipeline state transitions and storage layout are
identical to the real path, which means UI, viewer, share links, and
comment flows are fully testable on MacOS.

Env vars:

```bash
MAX_CONVERTER_MODE=mock
MAX_CONVERTER_MOCK_GLB_PATH=./fixtures/sample-converted.glb
```

If the sample file is missing or empty, the worker writes a useful error to
`ModelVersion.errorMessage` and marks the job FAILED.

### `windows-local` (real conversion, runs on Windows)

The worker:

1. Downloads `mv.originalKey` into a unique temp dir under
   `MAX_CONVERTER_TEMP_DIR`.
2. Spawns `3dsmaxbatch.exe <MAX_CONVERTER_SCRIPT_PATH>
   -mxsString "input:..." -mxsString "output:..."`.
3. Applies `MAX_CONVERTER_TIMEOUT_MS` (default 15 min).
4. On success, uploads `out.glb` to `processedKey` and (optionally) the
   captured `stdout`/`stderr` to `conversion-logs.txt`.
5. Cleans the temp dir, unless `MAX_CONVERTER_KEEP_FAILED_TEMP=true` and
   the run failed.

Env vars:

```bash
MAX_CONVERTER_MODE=windows-local
MAX_3DSMAX_BATCH_PATH="C:\Program Files\Autodesk\3ds Max 2026\3dsmaxbatch.exe"
MAX_3DSMAX_EXE_PATH="C:\Program Files\Autodesk\3ds Max 2026\3dsmax.exe"  # fallback
MAX_CONVERTER_SCRIPT_PATH="C:\viewmark\scripts\export-to-glb.ms"
MAX_CONVERTER_TEMP_DIR="C:\viewmark\tmp"
MAX_CONVERTER_TIMEOUT_MS=900000
MAX_CONVERTER_KEEP_FAILED_TEMP=true
```

The worker refuses to start a windows-local job on a non-win32 platform —
the job is marked FAILED with a clear message instead of crashing the
worker.

When invoking `3dsmaxbatch.exe`, the worker passes `input` and `output`
paths with forward slashes (`C:/...`). Do not pass raw Windows backslashes
inside `-mxsString`; MAXScript can interpret escape sequences such as `\t`
and corrupt paths like `C:\viewmark\tmp`.

## How to run on MacOS in mock mode

```bash
# 1. Make sure the rest of the stack is up:
pnpm -w docker:up

# 2. .env files (defaults are fine):
cp apps/max-converter-worker/.env.example apps/max-converter-worker/.env

# 3. Drop a small .glb into the fixtures folder. Anything valid works:
#    https://github.com/KhronosGroup/glTF-Sample-Models has tiny ones.
cp /path/to/Box.glb apps/max-converter-worker/fixtures/sample-converted.glb

# 4. Start the converter alongside web/api/worker:
pnpm -w dev:max
# (or `pnpm -w dev` once you've added the converter to the parallel set)
```

Then in the dashboard upload any `.max` file (size > 0; the conversion is
mocked, so the content of the .max is ignored on MacOS). Within a few
seconds the project flips to READY and the share link works.

## Manual smoke tests

### MacOS mock test (run today after every meaningful change)

1. Bring up infra and the dev stack:
   ```bash
   pnpm -w docker:up
   pnpm -w dev    # web + api + glb worker + max-converter (mock)
   ```
2. Run the doctor first — it catches sample-GLB issues, DB/Redis
   misconfigurations, and writable-tempdir problems before you find out
   the slow way:
   ```bash
   pnpm --filter @viewmark/max-converter-worker run doctor
   ```
   Expect every check to be `[ OK ]` (warnings are fine).
3. Open <http://localhost:3000/dashboard> → create a project.
4. Click **Upload .glb / .gltf / .max** → pick any `.max` file. The mock
   ignores the file's contents; size > 0 is enough.
5. Watch the row flip through `queued for conversion → converting .max →
   ready` (usually under a second).
6. Open the `viewmark-worker.log` / terminal for the max-converter — you
   should see two JSON log lines for this job:
   ```json
   {"event":"job.start","modelVersionId":"…","sourceFormat":"MAX","mode":"mock", …}
   {"event":"job.success","conversionProvider":"MOCK","durationMs":…,"processedKey":"…/processed.glb", …}
   ```
7. **Create share link** → open the URL → the viewer loads the sample GLB.
8. Click on the mesh → leave a 3D comment → reload → pin reappears at the
   same world position.
9. **Resolve** from the dashboard → pin turns green on the next viewer load.

The project page shows a *"Mock conversion result is used in local
development."* notice while the active version's `conversionProvider` is
`MOCK`.

### Future Windows real test (run once on the Windows machine)

Follow [`windows-max-testing-checklist.md`](windows-max-testing-checklist.md)
top-to-bottom. Short version:

1. Keep the MacOS stack running (`pnpm -w dev` + Docker infra), but switch
   `STORAGE_PROVIDER=s3` (MinIO) so the Windows host can read/write the same
   bucket.
2. On Windows: clone repo, copy `export-to-glb.ms` to `C:\viewmark\scripts`,
   fill `apps/max-converter-worker/.env` with `windows-local` mode and the
   MacOS host's IP for DB/Redis/S3.
3. `pnpm --filter @viewmark/max-converter-worker run doctor` → must be all OK.
4. `pnpm --filter @viewmark/max-converter-worker run dev`. Leave it open.
5. Upload a real `.max` from the MacOS dashboard; expect on Windows:
   `job.start → job.success`, processed GLB uploaded, viewer loads it.
6. Record outcome in [`test-assets.md`](test-assets.md).

## How to run later on Windows

On the Windows machine with 3ds Max installed:

```powershell
# 1. Install Node 20+, pnpm, and Docker (or point the worker at remote infra).
# 2. Clone the repo.
# 3. Copy packages/max-scripts/export-to-glb.ms to a stable path, e.g.
#    C:\viewmark\scripts\export-to-glb.ms
# 4. Fill apps/max-converter-worker/.env (windows-local mode + paths).
# 5. The worker only needs Postgres + Redis + storage access. It does
#    not need the API/web on the same machine. Either run a full stack
#    locally, or point DATABASE_URL / REDIS_HOST / S3_* at the dev infra.
pnpm install
pnpm --filter @viewmark/max-converter-worker run dev
```

Upload a `.max` from the MacOS dashboard; the Windows worker picks it up
because both connect to the same `max-conversion` Redis queue.

## Known limitations / sharp edges

- **Renderer-specific materials** (V-Ray, Corona, Arnold) often don't
  survive a glTF round-trip; the exporter will silently substitute the
  diffuse/base color. We surface the list of materials in
  `metadata.report.materials` to make this visible in the dashboard later.
- **Missing plugins** during scene load can corrupt geometry or trigger
  modal dialogs that hang the batch process. The 15-minute timeout
  catches the hang.
- **Missing textures** are detected by the MAXScript and reported as
  `missingTextures` in `report.json`. They don't cause failure but do
  degrade output quality.
- **Older 3ds Max versions** (pre-2023) ship without the built-in glTF
  exporter. The repo already contains `packages/max-scripts/export-to-fbx.ms`
  as a fallback path: convert .max → .fbx in 3ds Max, then run FBX2glTF
  separately. The fallback wiring is not in the converter worker yet —
  see "What's next" below.
- **Autodesk Platform Services (APS)** is not used. Using APS would
  remove the Windows dependency at the cost of per-conversion charges.
- **Texture collection / packaging.** The current MAXScript exports just
  the .glb. For scenes with external textures we'll need to either
  collect them and embed them, or upload them as siblings of the .glb
  and ensure the viewer can fetch them.

## What's next

1. Continue the Windows test ladder beyond the cube POC: simple room,
   textured room, furniture scene, then renderer-specific scenes.
2. Wire the FBX fallback so older 3ds Max installs are usable.
3. Surface conversion warnings in the dashboard:
   `report.json` is already persisted to `ModelVersion.metadata`.
4. Run gltf-transform (meshopt / Draco / KTX2) **after** conversion to
   shrink the produced .glb. Today the mock path skips this and the
   windows-local path doesn't run it.
5. Add a "Re-run conversion" button for FAILED .max versions — already
   wired via the existing `Retry` button + `/reprocess` endpoint.

## File layout reference

| Where | What |
| --- | --- |
| `apps/max-converter-worker/src/main.ts` | Worker bootstrap, mode selection, queue subscribe |
| `apps/max-converter-worker/src/converters/mock.ts` | Mock implementation |
| `apps/max-converter-worker/src/converters/windows-local.ts` | Real 3ds Max driver |
| `apps/max-converter-worker/src/converters/state.ts` | Shared DB transitions (CONVERTING / READY / FAILED) |
| `apps/max-converter-worker/fixtures/` | Local sample GLB used by mock mode |
| `packages/max-scripts/export-to-glb.ms` | MAXScript that runs inside 3dsmaxbatch.exe |
| `packages/max-scripts/export-to-fbx.ms` | Fallback MAXScript for older Max installs |
