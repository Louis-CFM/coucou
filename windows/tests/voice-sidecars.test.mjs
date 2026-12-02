// Verification tests for OK Coucou hardened Python MCP sidecars (browser-use & Windows UIA/COM).
// Confirms security invariants, closed dispatch tables, telemetry opt-out, path/URL guards,
// and lightweight dependencies without requiring live Python/GUI runtime installation.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const WINDOWS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const browserPy = readFileSync(join(WINDOWS_DIR, "sidecars/coucou-browser-mcp/server.py"), "utf8");
const browserToml = readFileSync(join(WINDOWS_DIR, "sidecars/coucou-browser-mcp/pyproject.toml"), "utf8");
const desktopPy = readFileSync(join(WINDOWS_DIR, "sidecars/coucou-desktop-mcp/server.py"), "utf8");
const desktopToml = readFileSync(join(WINDOWS_DIR, "sidecars/coucou-desktop-mcp/pyproject.toml"), "utf8");

test("browser MCP sidecar forces telemetry opt-out before importing browser_use and forbids arbitrary exec", () => {
  const telemetryIdx = browserPy.indexOf('os.environ["ANONYMIZED_TELEMETRY"] = "false"');
  const doNotTrackIdx = browserPy.indexOf('os.environ["DO_NOT_TRACK"] = "1"');
  const importIdx = browserPy.indexOf("from browser_use import Browser");
  assert.ok(telemetryIdx >= 0, "ANONYMIZED_TELEMETRY=false must be set");
  assert.ok(doNotTrackIdx >= 0, "DO_NOT_TRACK=1 must be set");
  assert.ok(importIdx > telemetryIdx, "telemetry env vars must be set before importing browser_use");

  // Structured tool surface only — no arbitrary code execution tool.
  for (const name of ["browser_open", "browser_state", "browser_act", "browser_screenshot", "browser_login_pause"]) {
    assert.ok(browserPy.includes(`name="${name}"`), `missing structured tool ${name}`);
  }
  assert.doesNotMatch(browserPy, /browser_exec|execute_python|run_script/);
  assert.match(browserPy, /block_ip_addresses=True/);
  assert.match(browserPy, /parsed\.scheme\.lower\(\) not in \{"http", "https"\}/);
  assert.match(browserPy, /_is_non_public_host/);
  assert.match(browserToml, /browser-use==1\.0\.10/);
});

test("desktop UIA/Office sidecar enforces pyautogui failsafe, closed static dispatch, and sensitive target blocks", () => {
  assert.match(desktopPy, /pyautogui\.FAILSAFE = True/);
  assert.doesNotMatch(desktopPy, /getattr\(\s*(?:ctrl|self|receiver)\b/);
  assert.match(desktopPy, /dispatch = \{/);
  assert.match(desktopPy, /handler = dispatch\.get\(name\)/);

  // Self-referential and credential/admin windows must remain blocked.
  for (const token of ["coucou", "regedit", "taskmgr", "1password", "bitwarden", "keepass", "credential", "consent.exe"]) {
    assert.ok(desktopPy.includes(`"${token}"`), `missing blocked window token: ${token}`);
  }

  // Office save guard blocks traversal, ADS, reserved devices, and protected OS prefixes.
  assert.match(desktopPy, /validate_office_save_path/);
  assert.match(desktopPy, /BLOCKED_OS_PREFIXES/);
  assert.match(desktopPy, /RESERVED_DEVICE_RE/);

  // Mutating desktop/office actions emit read-back / before-after evidence fields.
  assert.ok(desktopPy.includes('"beforeText"'));
  assert.ok(desktopPy.includes('"afterText"'));
  assert.ok(desktopPy.includes('"expected"'));
  assert.ok(desktopPy.includes('"observed"'));

  // Zero bloated UFO neural/orchestration dependencies in sidecar packaging.
  for (const banned of ["langchain", "faiss", "torch", "sentence-transformers", "azure"]) {
    assert.ok(!desktopToml.toLowerCase().includes(banned), `unexpected heavy dep in desktop sidecar: ${banned}`);
    assert.ok(!browserToml.toLowerCase().includes(banned), `unexpected heavy dep in browser sidecar: ${banned}`);
  }
});
