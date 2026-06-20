# Heavy worker — scoped OS memory limits (C3 Phase 7)

The heavy worker (`apps/worker/src/heavy-main.ts`, queue `model-processing-heavy`,
concurrency 1) runs bounded-memory External Merge. On the single shared server it
co-exists with PostgreSQL, Redis, MinIO, the API and the normal worker, so it
must be capped at the OS level — an in-process watchdog alone cannot stop a fast
off-heap (Buffer/Uint8Array) spike before the kernel OOM-killer fires and picks an
arbitrary victim (possibly PostgreSQL).

> **Important:** an OS-level kill is a hard `SIGKILL`. It is only *safe* because
> the **C1 reconciler + heartbeat** convert a dead heavy worker (RUNNING row,
> stale heartbeat, no live BullMQ job) into `REQUIRES_ATTENTION`. Do not deploy
> the memory limit without the reconciler running.

These are **examples**, not applied to any production config in this repo. Tune
`MemoryMax`/`mem_limit` from the soak results (see `docs/c3-soak-plan.md`).

## systemd (bare-metal / VPS)

`/etc/systemd/system/viewmark-heavy-worker.service`:

```ini
[Unit]
Description=ViewMark heavy model-processing worker
After=network.target

[Service]
WorkingDirectory=/opt/viewmark/apps/worker
ExecStart=/usr/bin/node --max-old-space-size=8192 dist/heavy-main.js
EnvironmentFile=/opt/viewmark/apps/worker/.env
Restart=on-failure

# --- Memory isolation (cgroup v2) ---
# Soft cap: kernel reclaims/throttles above this before killing.
MemoryHigh=64G
# Hard cap: cgroup OOM-kills ONLY this unit's processes above this — never
# PostgreSQL/Redis/MinIO. Sized so the rest of the box keeps its reserved floor.
MemoryMax=72G

[Install]
WantedBy=multi-user.target
```

Reserve the remainder for OS + PG + Redis + MinIO + API + normal worker (the
`VIEWMARK_SYSTEM_MEMORY_FLOOR_MB` the analyzer already subtracts).

## Docker Compose (containerized)

```yaml
services:
  heavy-worker:
    build: { context: ., dockerfile: apps/worker/Dockerfile }
    command: ["node", "--max-old-space-size=8192", "dist/heavy-main.js"]
    env_file: apps/worker/.env
    environment:
      VIEWMARK_HEAVY_LANE_ENABLED: "true"
      VIEWMARK_EXTERNAL_MERGE_ENABLED: "true"
      VIEWMARK_HEAVY_WORKER_CONCURRENCY: "1"
    mem_limit: 72g          # hard cap (cgroup OOM-kills the container only)
    mem_reservation: 48g
    restart: on-failure
```

`mem_limit` triggers a container OOM-kill (SIGKILL), so the reconciler is again
the piece that turns that into a clean `REQUIRES_ATTENTION`.

## Enabling the lane

1. Start the heavy process: `pnpm --filter @viewmark/worker dev:heavy` (or the
   built `start:heavy`), under one of the limits above.
2. Set on the API + workers: `VIEWMARK_EXTERNAL_MERGE_ENABLED=true` and
   `VIEWMARK_HEAVY_LANE_ENABLED=true`.
3. With both off (default), nothing is handed to the heavy queue and behavior is
   identical to Phase 6 (External Merge runs inline / external→requires-attention).
