#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/coucou-dropped-file.XXXXXX")"
trap 'rm -rf "$TEST_DIR"' EXIT
swiftc NotchBuddy/Sources/App/DroppedFile.swift \
    tests/DroppedFileTests.swift -o "$TEST_DIR/dropped-file-tests"
"$TEST_DIR/dropped-file-tests"
