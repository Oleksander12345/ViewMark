# ViewMark

Client review & approval platform for interior design projects.
A designer uploads a 3D model, shares a lightweight link, and the client opens
it in any browser, navigates the scene, and leaves comments pinned in 3D space.

**Positioning:** this is not a 3D editor. Think *Frame.io / Figma comments,
but for 3D interiors*.

---

## Tech stack

- pnpm workspaces monorepo, TypeScript everywhere
- **apps/web** — Next.js (App Router) dashboard + public viewer
- **apps/api** — NestJS modular monolith
- **apps/worker** — BullMQ worker for native GLB/GLTF processing
- **apps/max-converter-worker** — BullMQ worker for `.max` → `.glb` conversion (mock on MacOS, real on Windows). See [docs/max-conversion-pipeline.md](docs/max-conversion-pipeline.md).
- **packages/db** — Prisma schema + client + seed
- **packages/shared** — Zod schemas, enums, plain TS types
- **packages/contracts** — DTOs returned by the API and consumed by the web
- **packages/storage** — pluggable adapter (local FS / S3-compatible)
- **packages/viewer-core** — Babylon.js scene + picking + pin projection helpers
- **packages/max-scripts** — MAXScript files driven by the converter on Windows
- PostgreSQL, Redis, MinIO (S3-compatible) via Docker Compose
- Babylon.js (WebGPU when available, WebGL fallback)
- TailwindCSS

---

## Run locally

Requirements: Node 20+, pnpm 9+, Docker.

> pnpm 9 quirk: root scripts must be invoked with `pnpm -w <script>` from
> inside the workspace root, otherwise pnpm tries a recursive exec.

```bash
# 1. install deps
pnpm install

# 2. start infra (postgres on host:5433, redis on 6379, minio on 9000/9001)
pnpm -w docker:up

# 3. copy env files (all defaults are tuned for local dev — no secrets needed)
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
cp apps/worker/.env.example apps/worker/.env
cp apps/max-converter-worker/.env.example apps/max-converter-worker/.env
cp packages/db/.env.example packages/db/.env

# 4. prisma: generate client + run migrations + seed dev user/workspace
pnpm -w db:generate
pnpm -w db:migrate
pnpm -w db:seed

# 5. (.max mock) drop any small valid .glb at the path below so the mock
#    converter has something to "produce" as the result of a .max conversion.
#    Any .glb works (Khronos sample Box is tiny and perfect for dev).
cp /path/to/your/Box.glb apps/max-converter-worker/fixtures/sample-converted.glb

# 6. run everything (web + api + glb-worker + max-converter-worker)
pnpm -w dev
```

Then open:

- Dashboard: <http://localhost:3000/dashboard>
- API: <http://localhost:4000>
- MinIO console: <http://localhost:9001> (user: `minioadmin`, pass: `minioadmin`)
- MinIO bucket: `viewmark-local` (created automatically by the `minio-init` container, anonymous download enabled)

> By default the **local filesystem** storage adapter is used: files land in
> `<repo>/.storage/` (shared between API and worker — both apps resolve
> `LOCAL_STORAGE_DIR=../../.storage` to the same absolute path). The API also
> serves that dir under `/storage/*` with proper CORS so Babylon on
> `localhost:3000` can fetch from `localhost:4000`. To use MinIO/S3 instead,
> flip `STORAGE_PROVIDER=s3` in `apps/api/.env` and `apps/worker/.env`.

---

## Manual MVP test (the path you must verify after `pnpm -w dev`)

1. Open <http://localhost:3000/dashboard> → click **New project** → enter a name → submit.
2. On the project page click **Upload .glb / .gltf** and pick a model.
   - Status moves `PROCESSING → READY` within a second or two.
   - The active version badge appears next to the latest READY upload.
3. Click **Create share link**. URL is copied to clipboard.
4. Open the share URL in another window (or incognito tab).
5. The viewer loads — orbit with left mouse, pan with right, zoom with wheel.
6. **Click on the model** (single click, not drag). A comment panel appears
   pre-anchored to the picked 3D point. Type a message and post.
7. Reload the viewer. The pin reappears at the same world position and tracks
   the camera/window resize.
8. Back on the dashboard project page the new comment is in the list. Click
   **Resolve** — pin turns green in the viewer (after reload).
9. Upload another model file — the new version becomes active automatically
   once it's READY, and the next share-link visit shows v2.

If you don't have a `.glb` handy, the repo's smoke-test command writes a tiny
one to `/tmp/test-model.gltf` automatically (see "Smoke test" below).

---

## Available scripts

All run from the repo root and must be prefixed with `pnpm -w`.

| Script | What it does |
| --- | --- |
| `pnpm -w dev` | runs web + api + worker in parallel |
| `pnpm -w dev:web` | only the Next.js app |
| `pnpm -w dev:api` | only the NestJS API |
| `pnpm -w dev:worker` | only the GLB/GLTF worker |
| `pnpm -w dev:max` | only the .max converter worker (mock or windows-local) |
| `pnpm -w build` | typescript-build every workspace package |
| `pnpm -w test` | runs vitest in every package that has tests |
| `pnpm -w typecheck` | typechecks every workspace |
| `pnpm -w lint` | lints every workspace |
| `pnpm -w db:migrate` | run `prisma migrate dev` |
| `pnpm -w db:seed` | create the dev user + workspace |
| `pnpm -w db:studio` | open Prisma Studio |
| `pnpm -w db:reset` | drop + remigrate + reseed |
| `pnpm -w docker:up` / `docker:down` | manage local Postgres/Redis/MinIO |

---

## Architecture notes

- **Modular monolith**, not microservices. Modules live under
  `apps/api/src/modules/*` with clear boundaries (`Auth`, `Workspaces`,
  `Projects`, `ModelVersions`, `Files`, `Comments`, `ShareLinks`,
  `Processing`, plus the placeholder `Billing`). They can be extracted later;
  today they share one Nest process and one DB.
- **Auth is a placeholder.** `CurrentUserService` resolves the seeded dev
  user from env vars. The entire codebase depends on this service, so
  swapping in real auth touches one file.
- **Storage is abstracted** behind `StorageAdapter`. The viewer never sees
  storage details — it consumes a single `modelUrl` returned from the share
  resolver (either a public URL or a presigned S3 URL).
- **Viewer code is isolated.** Babylon.js is only imported on
  `/viewer/[shareId]` via `next/dynamic({ ssr: false })`. The dashboard
  bundle does not include it. `packages/viewer-core` is a separate package
  so it can become an embeddable SDK later.
- **State machine for ModelVersion:** `PENDING → UPLOADING → PROCESSING →
  READY | FAILED`. The worker is the single authority that flips a version
  to `READY` and promotes it to the project's active version. The API never
  promotes — it only enqueues the job.
- **Share links never serve a non-READY model.** Resolving a share link for
  a project whose active version is missing/failed returns 404, so the
  public viewer never tries to render an empty payload.
- **Comments are anchored to world-space.** The viewer captures
  `meshName`, `position {x,y,z}`, `normal`, and a camera snapshot at
  click-time; pins are projected back to screen coords every frame
  imperatively (not through React state) so we don't trigger 60 rerenders
  per second.

---

## Audit & fixes applied to the MVP

These are the issues found while running the full vertical slice end-to-end,
and what was changed:

| Area | Was | Now |
| --- | --- | --- |
| Storage path | API and worker each resolved `./.storage` against their own cwd → worker said "Original file missing in storage" | Both default to `../../.storage` (= `<repo>/.storage`) and reach the same files |
| `/storage/*` CORS | Plain `express.static`, browsers refused cross-origin fetch | Adds `Access-Control-Allow-Origin` (echoes allowed origin) + `Cross-Origin-Resource-Policy: cross-origin` |
| API DI | Started with `tsx`; esbuild does not emit `emitDecoratorMetadata`, so Nest could not inject `ConfigService` | API & worker run on `ts-node-dev`, decorators metadata is emitted, DI works |
| Global `ValidationPipe` | Required `class-validator` we don't use (we use Zod everywhere) | Removed; per-route Zod pipe handles validation |
| Worker on retry | Crashed half-way could leave a version stuck in `PROCESSING` with no error trail | Job is now idempotent (skips already-READY versions), persists `errorMessage` on both `ModelVersion` and `ProcessingJob`, only flips to READY after the processed key is verified in storage |
| Active model version | First upload became active immediately, subsequent uploads never became active | Worker promotes the version to active **only after** processing succeeds; the API does not promote |
| Dashboard polling | Polled only the "active" version; a new upload's progress was invisible | Polls the *latest* version, refreshes the project on `READY` so active version + comments reload |
| Failed version UX | Status badge only, no error visible | Shows `errorMessage` inline with a **Retry** button (calls `/reprocess`) |
| Pin overlay performance | Pins re-rendered via React state inside Babylon render loop → 60 rerenders/sec | Pins live in non-React DOM, transforms written imperatively in `onBeforeRenderObservable` |
| `pnpm dev` from root | pnpm 9 attempted recursive exec and failed | Root scripts use explicit `--filter` lists; doc + scripts use `pnpm -w <name>` |
| Postgres port | Default `5432` collided with a local Postgres | Mapped to host `5433`; all envs aligned |

Two test suites added (`pnpm -w test`):

- `apps/worker/test/process-model.test.ts` — happy path, missing original,
  zero-byte original, idempotency on re-enqueue. Uses in-memory fakes.
- `packages/shared/test/schemas.test.ts` — Zod schemas (comment position
  must be finite, project name required, share-link `allowComments`
  defaults to `true`).

---

## Supported upload formats

- `.glb`
- `.gltf`
- `.max`
- `.zip` for `.max` archives, multi-file glTF bundles, and `.obj + .mtl +
  textures` bundles. See `docs/zip-upload.md`.

---

## Smoke test (no UI required)

Quick way to verify the backend independently of the browser:

```bash
# Generate a tiny valid glTF
cat > /tmp/test-model.gltf <<'EOF'
{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[]}]}
EOF

PROJ_ID=$(curl -sS -X POST -H "content-type: application/json" \
  -d '{"name":"smoke"}' http://localhost:4000/projects \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')

MV_ID=$(curl -sS -X POST -F "file=@/tmp/test-model.gltf;type=model/gltf+json" \
  "http://localhost:4000/projects/$PROJ_ID/model-versions/upload" \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')

# Poll until READY
for i in 1 2 3 4 5; do
  curl -sS "http://localhost:4000/model-versions/$MV_ID/status"; echo
  sleep 1
done
```

---

## What's next (suggested order)

1. **Real auth** — replace `CurrentUserService` with session/JWT and add
   workspace CRUD.
2. **Direct-to-S3 presigned uploads** — instead of streaming through the API.
3. **Real model optimization** — `gltf-transform` (prune, dedup, weld),
   meshopt + Draco geometry compression, KTX2 textures. The pipeline slot is
   already prepared in `apps/worker/src/jobs/process-model.ts`.
4. **Live comments** — WebSocket gateway so dashboard and viewer stay in
   sync.
5. **Comment threads** — replies, mentions, email notifications.
6. **More formats** — `.fbx` and `.obj` server-side conversion via
   `FBX2glTF` / Assimp. `.max` requires headless 3ds Max — deferred until
   we add a managed conversion service.
7. **Billing** — flesh out the `BillingModule` placeholder (Stripe, plans,
   project/storage quotas).
8. **Public viewer SDK** — promote `packages/viewer-core` into an
   embeddable script + iframe for client portals.
