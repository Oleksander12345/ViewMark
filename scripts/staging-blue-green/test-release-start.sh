#!/bin/sh
set -eu

gate=$(cd "$(dirname "$0")/../.." && pwd)/docker/release-start.sh
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export CALLS="$temp/calls" APPLY_EXIT=0 STATUS_EXIT=0
export VIEWMARK_RELEASE_SHA=0123456789012345678901234567890123456789
export VIEWMARK_APPROVED_SCHEMA_SHA="$VIEWMARK_RELEASE_SHA"
export PATH="$temp:$PATH"

cat >"$temp/pnpm" <<'MOCK'
#!/bin/sh
printf '%s\n' "$*" >>"$CALLS"
case "$*" in
    db:migrate:deploy) exit "$APPLY_EXIT" ;;
    '--filter @viewmark/db exec prisma migrate status') exit "$STATUS_EXIT" ;;
    *) exit 99 ;;
esac
MOCK
chmod +x "$temp/pnpm"

check='--filter @viewmark/db exec prisma migrate status'
apply='db:migrate:deploy'

assert_gate() {
    mode=$1 expected_exit=$2 expected_calls=$3 expected_log=$4
    : >"$CALLS"
    actual_exit=0
    sh "$gate" "$mode" >"$temp/output" 2>&1 || actual_exit=$?
    if [ "$actual_exit" -ne "$expected_exit" ] || [ "$(cat "$CALLS")" != "$expected_calls" ] ||
        ! grep -Fq "$expected_log" "$temp/output"; then
        cat "$temp/output" >&2
        printf 'Unexpected gate behavior for %s, exit=%s\n' "$mode" "$actual_exit" >&2
        exit 1
    fi
}

assert_gate check 0 "$check" 'Schema gate passed'
assert_gate apply 0 "$(printf '%s\n%s' "$apply" "$check")" 'Schema gate passed'
export APPLY_EXIT=42
assert_gate apply 42 "$apply" 'Schema apply failed'
export STATUS_EXIT=43
assert_gate check 43 "$check" 'Schema status failed'
export VIEWMARK_APPROVED_SCHEMA_SHA=wrong
assert_gate apply 64 '' 'requires approval for this exact image revision'
assert_gate invalid 64 '' 'Invalid release-start schema action'
printf '%s\n' 'Release startup gate: six checks passed.'
