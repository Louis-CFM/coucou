#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/coucou-nvm-brain.XXXXXX")"
trap 'rm -rf "$TEST_DIR"' EXIT
swiftc -swift-version 6 -strict-concurrency=complete \
    NotchBuddy/Sources/App/NvmBinaryLocator.swift \
    NotchBuddy/Sources/App/FnmBinaryLocator.swift \
    tests/NvmBinaryLocatorTests.swift -o "$TEST_DIR/nvm-brain-tests"
"$TEST_DIR/nvm-brain-tests"
