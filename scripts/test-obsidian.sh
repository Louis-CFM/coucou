#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/coucou-obsidian.XXXXXX")"
trap 'rm -rf "$TEST_DIR"' EXIT
swiftc -swift-version 6 -strict-concurrency=complete \
    NotchBuddy/Sources/App/ObsidianVault.swift tests/ObsidianVaultTests.swift -o "$TEST_DIR/obsidian-tests"
"$TEST_DIR/obsidian-tests"
