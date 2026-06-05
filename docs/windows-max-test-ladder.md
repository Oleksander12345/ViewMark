# Windows .max — remote-server test ladder

Plan for running the real `.max → .glb` pipeline on a rented Windows
server (or a fresh Windows test VM). Captures the exact rung-by-rung
coverage we'll buy with the rental, the per-rung data we'll record, the
regressions we already know about, and the readiness gate that says
**"we're ready to spend money on this server."**

Pair with:

- [`windows-max-testing-checklist.md`](windows-max-testing-checklist.md) — the **setup runbook** for the cross-machine topology (Mac dev infra + Windows worker). Read once for the prereqs and env vars.
- [`test-assets.md`](test-assets.md) — the **per-file tracking table** we update after each rung.
- [`max-conversion-pipeline.md`](max-conversion-pipeline.md) — the architecture, queue flow, and storage layout.
- [`max-conversion-test-results.md`](max-conversion-test-results.md) — the running log of pipeline-level findings, including the first cube POC result.
- [`demo-smoke-test.md`](demo-smoke-test.md) — the local checklist that gates this work.

---

## 1. Readiness gate — when to rent the Windows server

Spend the money **only** when every box below is ticked. Each one cuts a
class of failure that's much cheaper to find on a laptop than on a
billed-by-the-hour VM.

- [ ] **Local GLB / GLTF flow works** — laptop upload → READY → viewer load with no console errors. Run [`demo-smoke-test.md`](demo-smoke-test.md) §3.2–3.4 and 3.10–3.11.
- [ ] **Dashboard demo flow works** — Intelligence Overview, AI Review Summary, Design QA, Conversion Report, Scene Metadata, Client Review Link all render with the polished tokens. Run §3.5–3.10 of the smoke-test.
- [ ] **Viewer demo flow works** — HUD pill bar, side panel tabs, comment pins, issue pins, empty states. Run §3.11–3.17.
- [ ] **`pnpm -r typecheck` green** across all 10 packages.
- [ ] **`pnpm -r test` green** — 135/135 (or whatever the current full count is). No skipped, no expected-fail.
- [ ] **`pnpm --filter @viewmark/max-converter-worker run doctor` green in mock mode** — 13 OK / 0 fail against the local docker stack. Last verified on `darwin` 2026-05-29.
- [ ] **No known blocking UI regression** — open browser console on `/dashboard` and on a viewer URL; no red errors.
- [ ] **This document exists and the rungs are populated through at least rung 1 (cube)** locally with the mock provider. (The cube POC has run live on Windows once — see `max-conversion-test-results.md` 2026-05-27.)

If any box is unchecked, fix it on the laptop. The Windows VM is for
problems that **need** Windows; everything else burns rental time.

---

## 2. Environment — Windows all-in-one topology

The default in [`windows-max-testing-checklist.md`](windows-max-testing-checklist.md)
is the **split topology** (Mac dev infra + Windows worker). For a clean
rented Windows server, the simpler model is **all-in-one Windows** — every
service runs on the rented host:

```
┌──────────────────────────────────────────────────────────┐
│ Windows 11 server (rented)                               │
│                                                          │
│  apps/web                     :3000                      │
│  apps/api                     :4000                      │
│  apps/worker                  (GLB pipeline)             │
│  apps/max-converter-worker    (windows-local mode)       │
│                                                          │
│  Postgres                     :5433  (via Docker Desktop)│
│  Redis                        :6379  (via Docker Desktop)│
│  MinIO                        :9000  (via Docker Desktop)│
│  MinIO Console                :9001  (via Docker Desktop)│
│                                                          │
│  3ds Max + 3dsmaxbatch.exe    (native)                   │
└──────────────────────────────────────────────────────────┘
```

Pros: zero LAN/firewall risk, every env var stays `localhost`, identical
to local mac dev except for `MAX_CONVERTER_MODE=windows-local` and the
3ds Max paths.

Cons: 3ds Max licensing must work on the rented host (offline activation
not always available).

### Prerequisites checklist

Tick on the rented host:

- [ ] **Windows 11 22H2+** (or Server 2022).
- [ ] **Docker Desktop** with Linux containers, Hyper-V or WSL2 backend.
- [ ] **Node 20.x LTS** (`winget install OpenJS.NodeJS.LTS`).
- [ ] **pnpm 9.x** (`corepack enable; corepack prepare pnpm@9 --activate`).
- [ ] **Git for Windows**.
- [ ] **3ds Max 2023+** installed and **activated** for the user that will run the worker — open the GUI once manually and confirm the splash screen does not block. Activation often fails silently on first launch; an interactive boot resolves it.
- [ ] **`3dsmaxbatch.exe` path known.** Default: `C:\Program Files\Autodesk\3ds Max 2026\3dsmaxbatch.exe`. The exact major version doesn't matter; copy the path.
- [ ] **ViewMark repo cloned** to a path without spaces (`C:\src\ViewMark` works; `C:\Users\<name>\OneDrive\…` will cause headaches).

### Local URLs on the rented host

After `pnpm -w docker:up` and `pnpm dev`:

| Service | URL | Purpose |
| --- | --- | --- |
| web | http://localhost:3000 | dashboard + viewer |
| api | http://localhost:4000 | REST + share-link route |
| postgres | postgresql://viewmark:viewmark@localhost:5433/viewmark | Prisma |
| redis | redis://localhost:6379 | BullMQ |
| minio | http://localhost:9000 | object storage HTTP |
| minio console | http://localhost:9001 | bucket browser (`minioadmin / minioadmin`) |
| converter | (no port) | windows-local mode |

### Env file edits

```ini
# apps/max-converter-worker/.env
MAX_CONVERTER_MODE=windows-local
MAX_3DSMAX_BATCH_PATH=C:\Program Files\Autodesk\3ds Max 2026\3dsmaxbatch.exe
MAX_CONVERTER_SCRIPT_PATH=C:\viewmark\scripts\export-to-glb.ms
MAX_CONVERTER_TEMP_DIR=C:\viewmark\tmp
MAX_CONVERTER_TIMEOUT_MS=900000
MAX_CONVERTER_KEEP_FAILED_TEMP=true
MAX_CONVERTER_CONCURRENCY=1
```

Storage / DB / Redis stay at `localhost:*`. Copy `export-to-glb.ms` from
`packages/max-scripts/` to `C:\viewmark\scripts\` (see the runbook).

### Pre-flight

```powershell
pnpm install
pnpm -w docker:up
pnpm db:migrate:deploy
pnpm db:seed
pnpm --filter @viewmark/max-converter-worker run doctor
```

The doctor on Windows should report `13 OK` plus `windows.exe`,
`windows.script`, `windows.tempDir`, `windows.timeout` — all PASS.
Anything else is a runbook-§5 problem.

---

## 3. The test ladder

Climb in order. Don't skip ahead. Each rung either passes (record the row
and move on) or fails (diagnose with §5 before continuing — the next
rung is harder, and you won't be able to distinguish "the script is
broken" from "this scene is broken" if you advance with an open failure).

| # | Rung | Goal | Where the file comes from |
| --- | --- | --- | --- |
| 1 | **Cube primitive** | Pipeline plumbing | 3ds Max → File → Reset → Create → Box → Save |
| 2 | **Simple room, no textures** | Multi-mesh geometry; bounds | Simple boxes + walls; save |
| 3 | **Simple room, standard materials** | Standard material → PBR mapping; multi-material | Add Standard materials, no bitmaps |
| 4 | **Room with bitmap textures** | Texture path resolution; missing-texture detection | One bitmap per material; test once with a deleted bitmap |
| 5 | **Interior scene with furniture** | Real scene complexity; perMesh counts | Designer file ≤ ~50 MB |
| 6 | **Heavy scene** | Timeout behavior; Scene Health tier `heavy` | Designer file ≥ ~500 MB or > 1M tris |
| 7 | **V-Ray scene** | Renderer-specific material degradation | Designer file using V-Ray ≥ 6 |
| 8 | **Corona scene** | Renderer-specific material degradation | Designer file using Corona ≥ 11 |

### Per-rung capture row

Copy this template into [`test-assets.md`](test-assets.md) (or paste
into your demo prep notes) and fill it in **at the time of the test**.
The columns are deliberately granular so a later regression in any
single dimension can be triangulated.

```
Rung               # / 8
File name          ___.max
Source             (created in 3ds Max, designer file, etc.)
File size          ___ KB / MB
3ds Max version    ____ (host) / ____ (file saved with)
Uses plugins       none | V-Ray X | Corona X | other
Has textures       no | yes (count: __)

Conversion success OK | OK (degraded) | FAIL | BLOCKED
Duration           ___ s (job.start → job.success / job.failed)
Output GLB size    ___ KB / MB
Viewer loads       yes | yes (slow) | no | n/a
Visual quality     1 - 5  (1 = unrecognizable, 5 = matches source render)
Issues generated   <count> total — Critical __ / Warning __ / Info __
AI summary quality 1 - 5 (n/a if AI disabled) — does it call out the right things?

Failure stage      (mark the first one that broke)
  □ doctor
  □ upload to storage
  □ download to temp dir
  □ 3dsmaxbatch boot
  □ MAXScript parse
  □ MAXScript export
  □ GLB read-back / upload
  □ scene analysis
  □ AI summary
  □ viewer load
  □ visual quality

Notes              short prose
```

### Per-rung texture pipeline capture

The texture pipeline crosses four surfaces (3ds Max → GLB → Scene Package
→ Viewer) and any one of them can silently fail. Record this row on
every textured rung (4–8) so a later regression points at the right
hop. Pull the values from the Conversion Report → "Texture pipeline"
block on the dashboard.

```
Viewport shows textures?           yes | no | partial   (open in 3ds Max GUI before exporting)
Bitmaps external to .max file?     yes | no | unknown   (external = bitmap not packed into .max)
Reachable to 3dsmaxbatch?          yes | no | partial   (paths resolved by the worker user)

report.json bitmapTextureCount     ___
report.json existingBitmapCount    ___
report.json missingTextureCount    ___
report.json textureEmbeddingMode   attempted-embed | exporter-default | unknown
report.json unsupportedMaterials   [list]

processed.glb has embedded images? yes | no | partial
  (heuristic: opening processed.glb in any external glTF viewer should show textures)

Scene Package extractedTextures    ___
Scene Package skippedTextures      ___
Scene Package warnings             [list of `texture.*` codes]

WebGPU viewer renders textures?    yes | no | partial
WebGPU dev-overlay textureFailures ___ (count) — see ?dev=1
```

A textured rung "passes" only when **all four** dashboard surfaces agree:
report.json says bitmaps exist + embedding-mode is `attempted-embed` +
Scene Package extracted N > 0 + the viewer dev overlay shows
`textureFailures: 0`.

A common failure pattern on real designer scenes is "viewport shows
textures + bitmaps reachable + report.json missingTextureCount = 0
+ processed.glb has NO embedded images" — that means the Autodesk
glTF Exporter ignored our `embedImages` attempts. Workarounds:

- Open `processed.glb` in any external glTF viewer to confirm.
- On the Windows host, open 3ds Max GUI → File → Export → glTF, tick
  "Copy images" once. The setting persists to
  `{3dsmax}\plugcfg\GLTFExporter.ini` and subsequent batch runs use it.
- Document the host's 3ds Max version in `test-assets.md` so we can
  build the embedding-mode-by-version table over time.

A rung "passes" when `Conversion success` is `OK` or `OK (degraded)`
**and** `Viewer loads` is `yes`. `OK (degraded)` on rungs 7/8 is
acceptable — we expect V-Ray/Corona materials to drop fidelity in glTF.

### Stop conditions

Pause the ladder and triage if:

- **Any rung 1–4 FAILs.** The pipeline doesn't work yet; debug before
  spending designer time finding rich scenes.
- **Two consecutive rungs FAIL with different errors.** The configuration
  is unstable; re-run the doctor.
- **Rung 6 hits the timeout.** Either raise `MAX_CONVERTER_TIMEOUT_MS` or
  decide the scene is out of scope (record it as `BLOCKED — timeout`).

---

## 4. Known regressions — fixes already shipped

These already landed on `main` (commit `ea2885d` and follow-ups). If you
see them on the rented host, the worker code is stale or the MAXScript
on the Windows side is out of date.

| Symptom | Root cause | Fix |
| --- | --- | --- |
| `3dsmaxbatch.exe` complains about a path like `C:\viewmark<TAB>mp` | MAXScript treats `\t`, `\n`, `\r` inside `-mxsString` literals as escapes. Raw Windows backslashes leak into the script. | Worker now calls `toMaxCliPath()` in `apps/max-converter-worker/src/converters/windows-local.ts` to rewrite `input:` / `output:` paths to `C:/…` before spawning. `.env` keeps ordinary backslash paths. |
| MAXScript exits with `missing input/output arguments` | First-draft `export-to-glb.ms` assumed `3dsmaxbatch.exe` injected `-mxsString` pairs as globals. It doesn't. | `packages/max-scripts/export-to-glb.ms` reads `maxOps.mxsCmdLineArgs[#input]` and `maxOps.mxsCmdLineArgs[#output]`, with a fallback to the global identifier for older invocation styles. |
| `3dsmaxbatch.exe` boots, then sits at the splash screen forever | First-run activation modal. | Open 3ds Max **interactively** as the worker's user once; sign in / activate / dismiss the welcome modal; close. From then on the batch path runs unattended. |
| ADP (Autodesk Desktop Platform) "Failed to start" | Autodesk service is corrupt — common on rented VMs that came with 3ds Max pre-installed by a sloppy template. | Run Autodesk's **Install** UI → **Repair** on 3ds Max. Reboot. The doctor's `windows.exe` PASS does not catch this; it only checks the file path. |
| Worker says "doctor green" but the first real job stalls | Doctor isn't a job runner — it doesn't spawn 3ds Max. The first job is the first time `3dsmaxbatch.exe` is invoked. | Always run rung 1 (cube) before any rich scene. If rung 1 stalls, return to the activation step above. |
| `MAXScript finished but no .glb was produced` | A scene-specific export failure that doesn't surface as an error code. Usually a modal dialog the batch process couldn't dismiss. | Inspect the kept temp dir (`MAX_CONVERTER_KEEP_FAILED_TEMP=true`): `stdout.log`, `stderr.log`, partial outputs. Then open the .max in 3ds Max GUI and watch the listener log at the bottom of the screen — missing plugins, asset-pack prompts, V-Ray/Corona license popups, etc. |
| Job stuck in `queued for conversion` forever | Worker isn't running, or BullMQ can't reach Redis. | `pnpm --filter @viewmark/max-converter-worker run doctor` will tell you which. The `redis` check is the source of truth. |

`max-conversion-test-results.md` is the canonical log of "what we
learned from each run". Append, never edit older entries.

---

## 4b. New ladder rungs for the archive-relink milestone (added 2026-06)

After rungs 1-8 above, add these to validate the .zip + texture-relink
+ split-export pipeline:

| # | Rung | Goal | Where the file comes from |
| --- | --- | --- | --- |
| 9 | **MAX archive (cube)** | Pipeline plumbing through `.zip` | Re-pack rung 1's `viewmark-cube.max` as `viewmark-cube.zip`. |
| 10 | **MAX archive with textures present** | Texture relink happy path | Re-pack a textured scene + sibling textures folder into `controlled-textured.zip`. Expect Conversion Report → Texture pipeline → `Relinked by basename: N of N`, `Missing after relink: 0`. |
| 11 | **MAX archive with textures missing** | Failure surfacing | Re-pack a textured `.max` without its textures. Expect `Missing after relink: N`, missing basenames listed. |
| 12 | **Split-export `selected`** | RAM bounding on a real scene | Same source as rung 6 (heavy). Set `MAX_SPLIT_STRATEGY=selected`, `MAX_SPLIT_BATCH_NODES=2000`. Expect parts > 1, per-part durations in Conversion Report. |
| 13 | **Split-export `auto`** | Auto-threshold selection | Set `MAX_SPLIT_STRATEGY=auto`, `MAX_SPLIT_AUTO_THRESHOLD_BYTES=500000000`. Re-run rungs 5 and 6 — rung 5 should stay `off`, rung 6 should flip to `selected`. |
| 14 | **Split-export `merge` (optional, fragile)** | Bounds-baseline RAM win | Same as rung 12 with `MAX_SPLIT_STRATEGY=merge`. Verify world transforms didn't shift by eyeballing the viewer. |
| 15 | **Streaming viewer** | M12 priority-loader UX | (Requires M12 wiring beyond the priority skeleton.) Capture `timeToFirstVisibleMs`, `timeToFirstFrameMs`, browser memory profile. |

### Per-rung capture additions

On rungs 9-15, also record the new Conversion Report sections:

```
Archive
  Files                __
  Compressed           __ MB
  Uncompressed         __ MB
  Max file             ___.max
  Texture candidates   __
  Asset roots          __
  Rejected entries     __

Texture pipeline
  Relinked by basename  __ of __
  Missing after relink  __
  Relinked basenames    [list]

Split export
  Strategy              off | selected | merge | auto-selected | auto-off
  Parts                 __
  Per-part durations    [list, ms]
  Per-part sizes        [list, bytes]
  Merge status          not-applicable | pending | merged | failed

Material normalization (when MAX_NORMALIZE_MATERIALS=true)
  Normalized materials  __
  Source classes        [list]
  Risk tag              low | medium | high
```

## 5. After the rental — what to publish

When the ladder is climbed (whatever rungs we can hit), update three
docs **before tearing down the rental**:

1. [`test-assets.md`](test-assets.md) — one row per file tested, even
   failures.
2. [`max-conversion-test-results.md`](max-conversion-test-results.md) —
   one dated entry summarizing the run, root causes of any new failures,
   and which scenes proved degraded-but-shippable.
3. This file — tick the readiness gate boxes for the next rental, and
   add any new "known regression" rows to §4.

Once those are merged, the next person running a Windows test has the
full ladder context without re-discovering it.
