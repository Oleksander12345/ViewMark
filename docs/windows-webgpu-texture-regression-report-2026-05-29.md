# ViewMark Windows WebGPU + Texture Regression Report

Date: 2026-05-29

## Environment

- OS: Windows 11 Home, 10.0.26200
- Branch: `main`
- Commit hash: `c65e2d0922dde74fb0ebe912954aed28c654265b`
- 3ds Max version: Autodesk 3ds Max 2027.1 (`29.1.0.11426`)
- 3dsmaxbatch path: `D:\3ds_Max\3ds Max 2027\3dsmaxbatch.exe`
- Docker services: `viewmark-postgres`, `viewmark-redis`, `viewmark-minio` healthy
- AI disabled: yes, `AI_SUMMARY_DISABLED=true`; `ANTHROPIC_API_KEY` empty/not added

## Validation

- `pnpm -r run typecheck`: passed
- `pnpm -r run test`: passed
- `pnpm --filter @viewmark/max-converter-worker run doctor`: passed, `15 OK, 0 warning(s), 0 failure(s)`

## Baseline .max Results

| File | Conversion status | Duration | WebGPU viewer | Issues | Notes |
| --- | --- | ---: | --- | ---: | --- |
| `viewmark-cube.max` | READY | 51.4s | Opened, renderer `webgpu`, console errors 0 | 0 | Scene Package created; 1 mesh, 12 triangles, 0 textures |
| `viewmark-simple-room.max` | READY | 51.9s | Opened, console errors 0 | 21 | Scene Package created; 10 meshes, 120 triangles, 0 textures |
| `viewmark-qa-scene.max` | READY | 51.2s | Opened, console errors 0 | 6 | Scene Package created; 6 meshes, 72 triangles, 0 textures |

## Textured .max Result

- File name: `modern chair 01 max.max`
- Source path: `D:\СИСТЕМНЕ\Завантаження\29-modern-chair-01-max\modern chair 01 max.max`
- Conversion status: READY
- Duration: 161.7s
- ModelVersion status: READY
- ModelVersion ID: `cmpr3ptdu000r13xikdir2a19`
- processed.glb key: `projects/cmpr3pt9h000p13xi6apz90kq/versions/cmpr3ptdu000r13xikdir2a19/processed.glb`
- viewerAsset manifest: `http://localhost:9000/viewmark-local/projects/cmpr3pt9h000p13xi6apz90kq/versions/cmpr3ptdu000r13xikdir2a19/scene/manifest.json`
- WebGPU viewer opens: yes
- Textures visible: no
- Browser console errors: 0
- Visual quality: 2/5
- Notes: geometry converted correctly, but model is dark/untextured because no images/textures made it into `processed.glb` or the Scene Package.

## Texture Pipeline

- 3ds Max viewport has textures: not confirmed interactively in this run
- External texture files: yes
- Texture files available during batch export: no
- Missing source texture paths from `MAXFILES.TXT`:
  - `D:\max tutorials\best texture\cloth\0027.jpg`
  - `D:\Barsav\01, Mr.Karubian\01.04.97\textures\unrawp text.jpg`
- `bitmapTextureCount`: not exposed in API report for this conversion
- `existingBitmapCount`: 0 by filesystem check
- `missingTextureCount`: 2 by `MAXFILES.TXT` check
- `missingTextureBasenames`: `0027.jpg`, `unrawp text.jpg`
- `unsupportedMaterialClasses`: not exposed
- `textureEmbeddingAttempted`: not exposed in API report for this conversion
- `textureEmbeddingMode`: not exposed in API report for this conversion
- `scenePackage.extractedTextures`: 0
- `scenePackage.skippedTextures`: 0
- GLB Images count: 0
- GLB Textures count: 0
- GLB Materials count: 2

## WebGPU Metrics

For `viewmark-cube.max` with `?dev=1`:

- renderer: `webgpu`
- manifestLoadMs: 12
- chunksLoadMs: 5
- gpuUploadMs: visible in overlay, exact value not captured
- timeToFirstFrameMs: not separately exposed/captured
- FPS: 143
- draw calls: 1
- vertices: 24
- triangles: 12
- chunks visible/total: 1/1
- texture load failures: none shown

For `modern chair 01 max.max`:

- WebGPU viewer opened with canvas
- Browser console warnings/errors: 0
- vertices: 57,307 from Scene Package/API
- triangles: 100,824 from Scene Package/API
- chunks visible/total: not captured from overlay
- textures: 0 from Scene Package and GLB

## Comparison

- WebGPU result: opens and renders geometry, but no textures are visible because the converted asset has no embedded images/textures.
- Babylon fallback with `?engine=babylon`: opens without console errors; it also cannot show textures because the GLB has `images: 0` and `textures: 0`.

## Verdict

TEXTURE SOURCE FAIL

Exact failure stage:

`.max` references external bitmap textures, but the referenced files are missing on this machine during batch export. The texture loss happens before WebGPU rendering: `processed.glb` already contains `images: 0` and `textures: 0`, and the Scene Package contains `textureCount: 0`.

Additional blocker found and locally fixed:

The latest pulled MAXScript had a 3ds Max 2027 syntax issue around anonymous `fn () = ...` usage in texture embedding attempts. Before the local fix, baseline conversions failed with `3ds Max exited with code 4294967166`. After replacing that with `execute`/INI helper functions, all baseline conversions and the textured conversion passed.

Recommended next fixes:

1. Commit the MAXScript syntax fix in `packages/max-scripts/export-to-glb.ms`.
2. Re-test `modern chair 01 max.max` with the actual texture files copied next to the source asset or relinked in 3ds Max.
3. Improve report persistence so `textureDiagnostics` is reliably exposed in the Conversion Report for successful conversions.

## Local Changes During Test

- Modified locally: `apps/api/.env`
- Modified locally: `apps/worker/.env`
- Modified locally: `apps/max-converter-worker/.env`
- Modified locally: `packages/max-scripts/export-to-glb.ms`
- Added report: `docs/windows-webgpu-texture-regression-report-2026-05-29.md`

No `.env`, generated `.max`, generated `.glb`, temp files, logs, `node_modules`, or secrets were committed.
