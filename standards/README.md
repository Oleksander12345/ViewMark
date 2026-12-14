# Engineering checks

Run `make check` (or the corresponding pnpm scripts on Windows). CI uses Node 22.22.1 and pnpm 9.0.0 with the frozen lockfile. Checks run separately so failures remain visible.

- TypeScript strict checking owns type and symbol validation. ESLint recommended correctness rules, adapted for TypeScript, cover source and tests across the workspace. Unused-symbol/style policy is not enforced by this initial lint configuration.
- Prettier checks the application/package TypeScript and configuration files, root configuration, CI and Node scripts. Historical transcript exports are preserved rather than reformatted.
- Unit/HTTP tests run in CI. Existing isolated-stand evidence in `docs/release-evidence.md` is separate from these tests; a passing CI run does not prove Blender, MinIO, PostgreSQL integration or hardware WebGPU behavior.
- New PR titles use Conventional Commits and squash merge. Existing historical commits are retained unchanged. This policy requires squash merging to be configured on GitHub.
- Real environment files must not be tracked. The policy check examines names only. Untracking does not remove sensitive values from old commits; the repository owner must assess history and rotate real credentials separately.

## Definition of Done

Each change has a reviewed requirement, narrow diff, affected checks with fresh results, limits recorded, and a commit reference after authorized commit. Each lab additionally needs its spec, DEFENSE, MADR decision, three discrepancies linked to commits, and reproducible evidence. The student authors decisions/spec/DEFENSE for labs 2 and 4, as required by the course.

## Git gates

A normal pnpm install runs prepare and enables .githooks in the repository's local Git configuration. Run pnpm hooks:install if dependencies were installed with scripts disabled. An existing custom hooks path is preserved. Source archives without Git metadata skip installation. The pre-commit hook checks formatting, lint, and quality tests; pre-push runs the build. GitHub separately requires quality and docker on main.

## Spec and MADR format

A lab spec (maximum one page) states goal, components/contracts, data flow, acceptance and failure cases, and links to evidence. A MADR records status, context, decision drivers, alternatives, decision, consequences, and when to reconsider. DEFENSE states what the student can demonstrate and explain, actual failures/tradeoffs, and evidence links; it must not claim an unperformed run.

## Routing coverage and bounded test execution

Run `make coverage` or `pnpm coverage:routing`. The runner copies only enums.ts, routing.ts and routing.test.ts into a fresh temporary directory, reads no environment files, reuses installed test dependencies and enforces 100% coverage for routing.ts. This module has only one V8-counted branch; retain the mutation evidence rather than treating coverage as proof of behavior. Reports and copied-source hashes remain in the printed sandbox. GitHub uses RUNNER_TEMP and uploads only the reports/manifest.

`pnpm test:ci` and `make test` use one workspace at a time while preserving all tests. `make check` uses the same bounded execution. The separate native Windows crash in the older parallel run remains unexplained; bounded execution is not a root-cause diagnosis.
