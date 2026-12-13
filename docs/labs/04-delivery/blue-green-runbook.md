# ViewMark blue-green rollout

The Windows controller watches the current `main` commit and looks for a completed push run of `ci.yml` with successful `quality` and `docker` jobs. It builds that Git commit and checks the image revision before preparing the inactive slot. The candidate must expose its own SHA and readiness directly and through the web proxy. The controller rechecks GitHub before changing the Nginx route. Once the public version endpoint, readiness and the guest page pass, it starts the new worker and retires the previous worker. If the post-switch check or worker startup fails, the controller restores the previous route and verifies it.

## Startup schema gate

The `staging` and `production` image targets share the same release startup command. A one-shot container runs it before the controller starts API, web, or worker for a candidate. By default it checks the current schema. If the candidate changes the migration tree, the watcher reports `MigrationReviewRequired` and waits. An operator reviews compatibility with the old slot and authorizes a one-shot invocation with `-ApprovedSchemaSha <full-sha>`. The release startup command checks that SHA against the candidate image, runs `prisma migrate deploy`, then checks migration status. A failed command exits before startup of the candidate. The controller records the attempt before invoking the command, so a second invocation cannot blindly repeat an uncertain schema operation. Evaluate failed migrations in PostgreSQL before taking recovery action.

Migration SQL used by both slots must be compatible with the previous application version. Seed, data backfills, and separately scheduled index jobs have their own release procedures. Neither slot switch nor Nginx reload reverses applied migrations.

## Verification steps

In the isolated project, start only its PostgreSQL and Redis first. Use the same state directory for all invocations and initialize a slot with `-BootstrapSha <green-main-sha>` from a release containing the startup gate. An empty database requires explicit approval of that bootstrap SHA. With an existing healthy slot and a different green revision, use `-InjectReadinessFailure` for one rollout attempt. During the test, repeatedly record `http://127.0.0.1:25300/api/version` and `/api/readiness` through the gateway. Look for `CandidateRejected` and the old SHA in samples. Then run normally and look for `Promoted` and the new SHA.

For the existing Funnel setup, configure the controller with `-FunnelDirectory <absolute-path>`, `-GuestPath /viewer/<public-test-model>`, and a dedicated `-StateDirectory <absolute-path>`. Run with `-Watch` in a Windows session with Docker Desktop Linux and GitHub CLI access. The controller polls once per minute by default. Capture `Promoted`, the successful main CI run ID, and a request to the public `/api/version` returning the exact same SHA. A second poll should log `AlreadyServing`. The controller requires the existing Funnel gateway and checks that its on-disk route matches the serving slot before it changes anything.

`deployments.jsonl` records the selected SHA, CI run ID on rollout, and outcome. The schema events point to the matching Prisma output file. The GitHub `docker` job exercises the same image and command with disposable PostgreSQL, including rejection before migrations, a failed apply attempt, successful apply, and an up-to-date check.

This runbook describes the procedure. Live rollout evidence belongs in the lab verification report once captured.
