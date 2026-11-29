.PHONY: lint format-check typecheck test build check mutation coverage load profile
lint:
	pnpm lint
format-check:
	pnpm format:check
typecheck:
	pnpm typecheck
test:
	pnpm test:ci
build:
	pnpm build
check:
	pnpm check:policy
	pnpm test:quality
	pnpm format:check
	pnpm lint
	pnpm typecheck
	pnpm test:ci
	pnpm build
mutation:
	node scripts/run-routing-mutation.mjs
coverage:
	node scripts/run-routing-coverage.mjs

load:
	node scripts/load-http.mjs "$(BASE_URL)" "$(or $(ROUTE),/readiness)" "$(or $(REQUESTS),100)" "$(or $(CONCURRENCY),4)"
profile:
	pnpm --filter @viewmark/worker exec node --expose-gc -r ts-node/register/transpile-only src/scripts/profile-stages.ts "$(abspath $(GLB))" "$(or $(MODE),instance)" "$(or $(INGEST),stream)"
