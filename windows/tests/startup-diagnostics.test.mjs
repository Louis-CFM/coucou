// Packaging, startup diagnostic, and clean-PC compatibility checks for Coucou Windows.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const winRoot = resolve(__dirname, "..");

test("tauri.conf.json embeds WebView2 bootstrapper and wires WiX cleanup + hook build", () => {
  const conf = JSON.parse(readFileSync(resolve(winRoot, "src-tauri/tauri.conf.json"), "utf8"));
  assert.match(conf.build.beforeBuildCommand, /build:hook/);
  assert.deepEqual(conf.bundle.windows.webviewInstallMode, { type: "embedBootstrapper" });
  assert.deepEqual(conf.bundle.windows.wix.fragmentPaths, ["wix/startup-cleanup.wxs"]);
  assert.deepEqual(conf.bundle.windows.wix.componentGroupRefs, ["CoucouCleanup"]);
});

test("Cargo config enforces static MSVC CRT so clean Windows PCs do not need VCRUNTIME140.dll", () => {
  const cfg = readFileSync(resolve(winRoot, ".cargo/config.toml"), "utf8");
  assert.match(cfg, /target\.x86_64-pc-windows-msvc/);
  assert.match(cfg, /\+crt-static/);
});

test("src-tauri Cargo.toml drops unused cdylib to prevent bundling coucou_lib.dll", () => {
  const cargo = readFileSync(resolve(winRoot, "src-tauri/Cargo.toml"), "utf8");
  assert.match(cargo, /crate-type\s*=\s*\["rlib"\]/);
});

test("NSIS hooks preserve settings on updates and remove StartupApproved on uninstall", () => {
  const hooks = readFileSync(resolve(winRoot, "src-tauri/nsis/hooks.nsh"), "utf8");
  assert.match(hooks, /NSIS_HOOK_PREUNINSTALL/);
  assert.match(hooks, /NSIS_HOOK_POSTUNINSTALL/);
  assert.match(hooks, /StartupApproved\\Run/);
  assert.match(hooks, /coucou\.log\.1/);
  assert.match(hooks, /\$UpdateMode <> 1/);
});

test("frontend main entry logs fatal boot errors and calls islandReady fallback", () => {
  const mainTs = readFileSync(resolve(winRoot, "src/main.ts"), "utf8");
  assert.match(mainTs, /logClientError\("island-boot"/);
  assert.match(mainTs, /window\.addEventListener\("error"/);
  assert.match(mainTs, /window\.addEventListener\("unhandledrejection"/);
  assert.match(mainTs, /void Bridge\.islandReady\(\)/);
});
