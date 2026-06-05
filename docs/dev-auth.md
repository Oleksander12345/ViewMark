# Dev auth — local credentials & overrides

ViewMark uses a real session-cookie auth flow (no third-party identity
provider yet). For local development the seed script provisions a
deterministic user and workspace so the dashboard works the moment
`pnpm db:seed` finishes.

## Default credentials

| Field | Value |
| --- | --- |
| Email | `dev@viewmark.local` |
| Password | `viewmark-dev` |
| Workspace | `Dev Studio` (`dev-studio`) |
| Role | `OWNER` |

Override the password before seeding by setting `DEV_USER_PASSWORD` —
useful when the default would collide with a password manager test
record:

```bash
DEV_USER_PASSWORD=letmein pnpm db:seed
```

Re-running `pnpm db:seed` is idempotent; existing projects, model
versions, and comments are preserved.

## Role naming

The Prisma `WorkspaceRole` enum is `OWNER | ADMIN | EDITOR | VIEWER`.
The task spec used the name `MEMBER`; in this codebase **`EDITOR` is the
"team member" role** — same intent, different historical name. We keep
the enum stable to avoid a data-migrating rename in production.

## Sessions

The login endpoint sets `vm_session` — an HTTP-only, SameSite=Lax cookie
that holds an opaque random token. The token's SHA-256 hash is stored on
`UserSession.tokenHash`; the raw token never lives on disk. A successful
session lasts 30 days; the row's `lastSeenAt` is bumped at most once per
minute per request.

To invalidate every session for a user (e.g. lost device), delete their
`UserSession` rows in Prisma Studio.

## Dev-only fallback

The previous placeholder resolver (`DEV_USER_ID` env var) is kept behind
two safety latches:

```bash
NODE_ENV=development                # never set in prod by deploy tooling
ENABLE_DEV_AUTH_FALLBACK=true       # opt-in, off by default
```

When both are set, any request that arrives without a session cookie is
treated as the seeded dev user. This is meant for quick CLI scripts and
test fixtures — never use it in any environment that's exposed to the
internet.

## Logout / "stuck in a tab"

Cookies persist across browser restarts. To force-clear your session,
either click the **Sign out** button in the dashboard header (clears the
cookie and revokes the row), or open dev tools and delete the `vm_session`
cookie. The next refresh redirects to `/login`.
