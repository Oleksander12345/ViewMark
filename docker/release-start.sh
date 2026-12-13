#!/bin/sh
set -eu

action=${1:-check}
revision=${VIEWMARK_RELEASE_SHA:-}

case "$action" in
    check) ;;
    apply)
        case "$revision" in
            ''|*[!0-9a-f]*) echo 'Invalid image revision.' >&2; exit 64 ;;
        esac
        if [ "${#revision}" -ne 40 ] || [ "$revision" != "${VIEWMARK_APPROVED_SCHEMA_SHA:-}" ]; then
            echo 'Schema apply requires approval for this exact image revision.' >&2
            exit 64
        fi
        ;;
    *) echo 'Invalid release-start schema action.' >&2; exit 64 ;;
esac

printf 'Schema gate started: action=%s sha=%s\n' "$action" "$revision"
if [ "$action" = apply ]; then
    if pnpm db:migrate:deploy; then
        :
    else
        result=$?
        printf 'Schema apply failed: sha=%s exit=%s\n' "$revision" "$result" >&2
        exit "$result"
    fi
fi

if pnpm --filter @viewmark/db exec prisma migrate status; then
    printf 'Schema gate passed: action=%s sha=%s\n' "$action" "$revision"
else
    result=$?
    printf 'Schema status failed: sha=%s exit=%s\n' "$revision" "$result" >&2
    exit "$result"
fi
