#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/coucou-open-sessions.XXXXXX")"
trap 'rm -rf "$TEST_DIR"' EXIT
swiftc -swift-version 6 -strict-concurrency=complete \
    NotchBuddy/Sources/App/OpenSession.swift tests/OpenSessionTests.swift -o "$TEST_DIR/open-sessions-tests"
"$TEST_DIR/open-sessions-tests"
