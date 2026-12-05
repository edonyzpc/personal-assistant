#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECKER="${SCRIPT_DIR}/check-platform-guards.mjs"
FIXTURES="${SCRIPT_DIR}/fixtures/platform-guards"

node "${CHECKER}" "${FIXTURES}/safe" >/dev/null

expect_failure() {
    local fixture="$1"
    local rule="$2"
    local output status=0
    output=$(node "${CHECKER}" "${FIXTURES}/${fixture}" 2>&1) || status=$?
    if [[ "$status" -ne 1 || "$output" != *"[$rule]"* ]]; then
        printf 'ERROR: expected %s to fail with [%s] and exit 1, got exit %s\n%s\n' \
            "$fixture" "$rule" "$status" "$output" >&2
        exit 1
    fi
}

expect_failure "unsafe-desktop" "desktop-window"
expect_failure "unsafe-conjunctive-exit" "desktop-window"
expect_failure "unsafe-partial-exit" "desktop-window"
expect_failure "unsafe-secret" "settings-secret-render"

echo "Platform guard self-test passed: safe fixture accepted; desktop, conjunctive/partial-exit, and same-line secret violations rejected."
