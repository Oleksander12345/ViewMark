# Windows .max conversion — pre-flight & test checklist

This is the **setup runbook** for the cross-machine topology (Mac dev
infra + Windows worker) used during the first real `.max` POC. Work
through it top-to-bottom. The converter intentionally fails loud rather
than papering over a bad config.

> **Companion docs.** Pair this with
> [`windows-max-test-ladder.md`](windows-max-test-ladder.md) — the
> rented-server test plan that lists the rungs we climb, the data we
> record per rung, and the readiness gate that says "we're ready to
> spend money on this server."
>
> Use [`demo-smoke-test.md`](demo-smoke-test.md) on the laptop first;
> it gates every box on the ladder.

> The mock pipeline running on the MacOS dev machine has already proven the
> DB schema, queue routing, storage layout, viewer load and 3D comments.
> The only thing this checklist verifies is the real `3dsmaxbatch.exe`
> → `.glb` step.

---

## 0. Prerequisites

| Requirement | Why |
| --- | --- |
| **Windows 10 22H2** or **Windows 11 22H2+** | 3ds Max ships for Windows only; Server 2019+ also works. |
| **Autodesk 3ds Max 2023+** (2024/2025 recommended) | The built-in **glTF Export** add-on landed in 2023. On older installs we'd need the FBX fallback (`packages/max-scripts/export-to-fbx.ms`), which is prepared but not wired. |
| **Node.js 20.x LTS** | matches the rest of the monorepo |
| **pnpm 9.x** | `corepack enable && corepack prepare pnpm@9 --activate` |
| **Git** | clone the repo |
| **Network access to dev infra** | Postgres on `:5433`, Redis on `:6379`, plus the storage backend (MinIO/S3) used by the MacOS dev stack |

> 3ds Max activation must be working — the headless `3dsmaxbatch.exe`
> refuses to run without a valid license. Confirm interactively before
> doing anything else.

---

## 1. Infra topology

The default test setup is split across two machines:

```
┌──────────────────────────────────────────────┐         ┌──────────────────────┐
│ MacOS dev box                                │         │ Windows worker box   │
│                                              │         │                      │
│  apps/web        (Next.js, :3000)            │         │  apps/max-converter- │
│  apps/api        (NestJS,  :4000)            │◄────────│  worker              │
│  apps/worker     (GLB/GLTF pipeline)         │  Redis  │                      │
│                                              │         │  3ds Max + 3dsmax-   │
│  Postgres        (5433/tcp)                  │  S3     │  batch.exe           │
│  Redis           (6379/tcp)                  │◄────────│                      │
│  MinIO           (9000/tcp, 9001/tcp console)│         │                      │
└──────────────────────────────────────────────┘         └──────────────────────┘
```

Both machines must agree on **three** things:

| Concern | Source of truth | What Windows uses |
| --- | --- | --- |
| Database | Postgres on MacOS | `DATABASE_URL=postgresql://…@<MAC_LAN_IP>:5433/viewmark` |
| Job queue | Redis on MacOS | `REDIS_HOST=<MAC_LAN_IP>` |
| Object storage | MinIO on MacOS, bucket `viewmark-local` | `STORAGE_PROVIDER=s3`, `S3_ENDPOINT=http://<MAC_LAN_IP>:9000`, `S3_BUCKET=viewmark-local` |

> **`localhost` on Windows points at Windows itself, not at the Mac.**
> Always substitute the MacOS LAN IP (`ipconfig getifaddr en0` on MacOS).
> The repo's compose file binds all three services to `0.0.0.0`, so once
> the MacOS firewall allows the ports, the Windows worker can reach them.

**Alternative: self-contained Windows stack.** Install Docker Desktop on
Windows and bring up `docker-compose.yml` locally on Windows. Then every
env var stays `localhost`. Use this once we want CI-style reproducibility.
The rest of this checklist assumes the split topology.

### Make MacOS infra reachable from the Windows machine

If both machines are on the same LAN/VPN, on the MacOS side find the local
IP (`ipconfig getifaddr en0`) and verify the ports are exposed:

```bash
# On MacOS
nc -zv $(ipconfig getifaddr en0) 5433   # Postgres
nc -zv $(ipconfig getifaddr en0) 6379   # Redis
nc -zv $(ipconfig getifaddr en0) 9000   # MinIO (if used)
```

Then on Windows, in PowerShell:

```powershell
Test-NetConnection <MAC_IP> -Port 5433
Test-NetConnection <MAC_IP> -Port 6379
Test-NetConnection <MAC_IP> -Port 9000
```

If anything fails, it's the MacOS firewall or the Docker port binding
(`0.0.0.0` vs `127.0.0.1`). The repo's `docker-compose.yml` already binds
to `0.0.0.0`, so the firewall is the usual culprit.

> For a quick demo over a hostile network use an SSH tunnel:
> `ssh -L 5433:localhost:5433 -L 6379:localhost:6379 -L 9000:localhost:9000 user@macbook`
> and point the Windows worker at `localhost`.

---

## 2. Clone the repo on Windows

```powershell
git clone <repo-url>
cd ViewMark
pnpm install
```

The Babylon native bindings and Prisma engines used elsewhere in the
monorepo are not exercised by the converter worker — `pnpm install` only
needs to succeed for the workspaces the worker depends on. If a heavy
package fails to build, run with `--filter` to install just what we need:

```powershell
pnpm --filter @viewmark/max-converter-worker... install
```

---

## 3. Copy the MAXScript

Pick a stable path **outside** the repo so 3ds Max can find it from any
service shell:

```powershell
New-Item -ItemType Directory -Force -Path 'C:\viewmark\scripts'
Copy-Item packages\max-scripts\export-to-glb.ms 'C:\viewmark\scripts\export-to-glb.ms'
# (Also copy export-to-fbx.ms if you're testing the fallback later.)
```

---

## 4. Fill the env file

```powershell
Copy-Item apps\max-converter-worker\.env.example apps\max-converter-worker\.env
notepad apps\max-converter-worker\.env
```

Set at minimum (replace `10.0.0.5` with the actual MacOS LAN IP):

```ini
NODE_ENV=development
MAX_CONVERTER_MODE=windows-local

# DB / queue — MacOS infra.
DATABASE_URL=postgresql://viewmark:viewmark@10.0.0.5:5433/viewmark
REDIS_HOST=10.0.0.5
REDIS_PORT=6379

# Storage — MinIO over LAN. Local-fs does NOT work cross-machine.
STORAGE_PROVIDER=s3
S3_ENDPOINT=http://10.0.0.5:9000
S3_REGION=us-east-1
S3_BUCKET=viewmark-local
S3_ACCESS_KEY_ID=minioadmin
S3_SECRET_ACCESS_KEY=minioadmin
S3_FORCE_PATH_STYLE=true
S3_PUBLIC_BASE_URL=http://10.0.0.5:9000/viewmark-local

# 3ds Max paths
MAX_3DSMAX_BATCH_PATH=C:\Program Files\Autodesk\3ds Max 2026\3dsmaxbatch.exe
MAX_CONVERTER_SCRIPT_PATH=C:\viewmark\scripts\export-to-glb.ms
MAX_CONVERTER_TEMP_DIR=C:\viewmark\tmp
MAX_CONVERTER_TIMEOUT_MS=900000
MAX_CONVERTER_KEEP_FAILED_TEMP=true
MAX_CONVERTER_CONCURRENCY=1
```

The env file can use normal Windows paths. The worker converts temp
`input`/`output` paths to `C:/...` only when passing them through
`-mxsString` to `3dsmaxbatch.exe`, because MAXScript can treat backslash
escapes such as `\t` as control characters.

> **Do not use the local-fs storage adapter cross-machine.** The Windows
> worker would write `processed.glb` to its own disk; the MacOS API would
> have nothing to serve. The MacOS API + worker must also be in s3 mode
> pointing at the same `viewmark-local` bucket. The `.env.example` files
> default to s3 — that's intentional.

---

## 5. Run the doctor

```powershell
pnpm --filter @viewmark/max-converter-worker run doctor
```

Expected output on a healthy Windows host, abbreviated:

```
[ OK ] mode                         MAX_CONVERTER_MODE=windows-local
[ OK ] platform                     process.platform=win32
[ OK ] platform-mode-match          mode "windows-local" matches platform "win32"
[ OK ] storage                      s3: region=us-east-1 bucket=viewmark-local endpoint=http://10.0.0.5:9000
[ OK ] s3.client                    adapter constructed
[ OK ] s3.put                       wrote _doctor-probe/… (15 bytes)
[ OK ] s3.exists                    _doctor-probe/… reachable via HEAD
[ OK ] s3.publicUrl                 unsigned: http://10.0.0.5:9000/viewmark-local/_doctor-probe/…
[ OK ] s3.delete                    _doctor-probe/… removed
[ OK ] windows.exe                  MAX_3DSMAX_BATCH_PATH=C:\Program Files\Autodesk\3ds Max 2026\3dsmaxbatch.exe
[ OK ] windows.script               C:\viewmark\scripts\export-to-glb.ms (… bytes)
[ OK ] windows.tempDir              C:\viewmark\tmp (writable)
[ OK ] windows.timeout              MAX_CONVERTER_TIMEOUT_MS=900000
[ OK ] database                     connected to postgresql://viewmark:***@10.0.0.5:5433/viewmark
[ OK ] redis                        connected to 10.0.0.5:6379
```

Resolve any `FAIL` line before continuing. `WARN`s are non-blocking but
worth a look.

---

## 6. Verify each external dependency by hand

### Redis (queue)

```powershell
# Optional: install ioredis-cli or just hit the port.
Test-NetConnection <MAC_IP> -Port 6379
```

If the doctor's Redis check passes, this is already verified.

### Database

```powershell
# Quick prisma sanity check — runs the same SELECT 1 the doctor uses.
pnpm --filter @viewmark/max-converter-worker run doctor | Select-String database
```

### Storage (S3/MinIO)

If MinIO has the `viewmark-local` bucket exposed, this should return XML
or JSON without auth (read-only is fine for the bucket policy we set in
docker-compose):

```powershell
curl http://<MAC_IP>:9000/viewmark-local?list-type=2
```

---

## 7. Start the converter worker

```powershell
pnpm --filter @viewmark/max-converter-worker run dev
```

You should see:

```
[max-converter] started in mode="windows-local", waiting for jobs...
```

Leave this window open.

---

## 8. Trigger a real conversion

On the MacOS dashboard:

1. Open the project page.
2. Click **Upload .glb / .gltf / .max** → pick a small `.max` from
   [`docs/test-assets.md`](test-assets.md).
3. The version row flips to `queued for conversion`.
4. Within a few seconds you should see a `job.start` log line on the
   Windows worker:

   ```json
   {"ts":"...","tag":"max-converter","event":"job.start","modelVersionId":"...","sourceFormat":"MAX","mode":"windows-local",...}
   ```

5. The worker writes the `.max` into `C:\viewmark\tmp\<id>-<ts>\in.max`,
   spawns 3dsmaxbatch, and waits.
6. On success: `job.success` line, processed `.glb` uploaded to storage,
   `ModelVersion.status=READY`, `conversionProvider=MAXSCRIPT_3DSMAXBATCH`.
7. The dashboard refreshes (it polls). The "Create share link" button
   becomes available.
8. Open the share link in a browser. The viewer loads the produced GLB.
9. Click on the mesh → leave a 3D comment → reload → pin reappears.

If the conversion fails:

- `MAX_CONVERTER_KEEP_FAILED_TEMP=true` keeps the temp dir on disk for
  forensic inspection (`stdout.log`, `stderr.log`, partial outputs).
- `ModelVersion.errorMessage` and `ProcessingJob.errorMessage` carry the
  short reason.
- `ProcessingJob.metadata` carries the structured context (mode, platform,
  command, tempDir, script path, durations).
- The dashboard surfaces the message inline with a **Retry** button that
  hits the same `/reprocess` endpoint used by the GLB pipeline.

---

## 9. Record results

Update [`docs/test-assets.md`](test-assets.md) for every file you tested —
even (especially) the ones that failed. The table is the artifact we'll
use to triage materials, plugins, and Max-version coverage.

---

## 10. What to do on failure

| Symptom | First place to look |
| --- | --- |
| Worker prints `windows-local mode requires Windows` | Wrong host. Move it to the Windows box. |
| Doctor `windows.exe` FAIL | Wrong path or 3ds Max not installed for this user. |
| Doctor `windows.script` FAIL | `export-to-glb.ms` not copied to the path the env var points at. |
| Doctor `database` FAIL | Firewall on the MacOS host, or `DATABASE_URL` wrong. Use a redacted hostInfo from the doctor output to compare. |
| Doctor `redis` FAIL | Same as DB — usually firewall. |
| `ViewMark export: missing input/output arguments` | The MAXScript is stale or does not read `maxOps.mxsCmdLineArgs[#input]` / `[#output]`. Copy the current `packages/max-scripts/export-to-glb.ms` to `C:\viewmark\scripts\export-to-glb.ms`. |
| Batch path looks like `C:\viewmark    mp` or `C:\viewmark    est-assets` | Raw backslashes leaked into `-mxsString`; pass batch CLI `input`/`output` paths as `C:/...`. |
| `MAXScript finished but no .glb was produced` | Open the .max in 3ds Max manually. Look at the bottom-of-screen log for missing plugins, V-Ray/Corona issues, or unsupported features. |
| `3ds Max exceeded NNNms timeout` | Scene is too heavy or Max is showing a modal dialog. Increase `MAX_CONVERTER_TIMEOUT_MS` and check `stderr.log` in the kept temp dir. |
| Job stuck in `queued for conversion` forever | The Windows worker isn't running or can't reach Redis. Doctor will tell you which. |
