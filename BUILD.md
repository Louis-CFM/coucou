# Coucou — Production Build & Release Guide

Authoritative step-by-step build reference for **Coucou Desktop (`windows/`, v0.6.2)** and **Coucou Mobile (`android/`, v0.6.2 / versionCode 7)**.

Every command in this guide is safe to copy-paste from any PowerShell directory when prefixed with the repository root anchor (`Set-Location`), preventing nested-folder path errors (`windows\android` or `android\android`).

---

## Table of Contents
1. [Toolchain & Prerequisites](#1-toolchain--prerequisites)
2. [Workspace Layout & Golden Rule](#2-workspace-layout--golden-rule)
3. [Part I — Windows Desktop Build (`.exe` & `.msi`)](#3-part-i--windows-desktop-build-exe--msi)
4. [Part II — Mobile Android Build (`.apk`)](#4-part-ii--mobile-android-build-apk)
5. [Full Verification & Live AI Benchmark Commands](#5-full-verification--live-ai-benchmark-commands)
6. [One-Shot Combined Build Script](#6-one-shot-combined-build-script)
7. [Build Output Reference](#7-build-output-reference)
8. [Troubleshooting](#8-troubleshooting)

---

## 1. Toolchain & Prerequisites

Verify installed tools before building:

| Component | Target | Version / Requirement | Verification Command |
| :--- | :--- | :--- | :--- |
| **Node.js & npm** | Windows UI, Sidecars & Android i18n | Node 24+ & npm | `node -v; npm -v` |
| **pnpm** *(recommended)* | Windows Desktop pack | Installed via Corepack / winget / npm | `pnpm -v` |
| **Rust & Cargo** | Windows Desktop & Hook | Stable (`x86_64-pc-windows-msvc`) | `cargo --version` |
| **MSVC Build Tools** | Windows Native / C++ | Visual Studio **Desktop development with C++** | Included with VS Build Tools |
| **WebView2 Runtime** | Windows UI Shell | Pre-installed on Windows 10/11 | Auto-bootstrapped in setup |
| **JDK 17** | Mobile Android (`compileSdk = 35`) | Microsoft / OpenJDK 17 (`C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17`) | `& "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17\bin\java.exe" -version` |
| **Android SDK** | Mobile Android | Platform `android-35` & `buildToolsVersion = "35.0.0"` (`minSdk = 30`, `targetSdk = 35`) | Configured in `android/local.properties` |
| **Ollama** *(optional)* | Local AI voice/agent benchmark | `qwen3:8b` or local tool-capable model | `ollama list` |

---

## 2. Workspace Layout & Golden Rule

```text
coucou\
├── BUILD.md                        # This build reference
├── RUNNING.md                      # Detailed developer setup & running guide
├── android\                        # Coucou Mobile (Kotlin, Jetpack Compose, Material 3)
│   ├── gradlew.bat
│   ├── scripts\gen-strings.mjs     # I18n string generator & sync checker
│   └── app\build\outputs\apk\      # Built debug & release APKs
└── windows\                        # Coucou Desktop (Tauri v2, TypeScript, Vite, Rust)
    ├── hook\                       # Native hook relay (coucou-hook.exe)
    ├── sidecars\coucou-browser-mcp # Node Playwright CDP sidecar
    ├── scripts\build-step.mjs      # Windows PATH / Cargo / pnpm env-safe wrapper
    ├── scripts\pack.mjs            # Stages final .exe / .msi installers
    ├── eval\run-live-benchmark.mjs # Live local-LLM benchmark suite
    └── release\                    # Final packaged Windows installers
```

> **Golden Rule**: Always run root-relative commands from `D:\Madhan Kumar\Web Development Projects\coucou`. Whenever you switch between Windows (`cd windows`) and Android commands, reset your location to the repo root first (`Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"`).

---

## 3. Part I — Windows Desktop Build (`.exe` & `.msi`)

### Step 1: Close Any Running Coucou Instances
Windows locks binaries if `coucou.exe` or `coucou-hook.exe` is active:

```powershell
Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue
```

### Step 2: Install Dependencies *(Fresh Clone or After Lockfile Update)*
Install both the main Windows workspace dependencies and the Node browser sidecar (`playwright-core`):

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
npm --prefix windows ci
npm --prefix windows/sidecars/coucou-browser-mcp ci
```

*(Note: Python `.venv` / `pip install` is **not** required for Desktop builds or Browser/UIA automation.)*

### Step 3: Typecheck & Bundle Production Frontend *(Optional Standalone Check)*
Compiles TypeScript (`tsc --noEmit`) and builds optimized Vite assets into `windows/dist/`:

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
npm --prefix windows run build
```

### Step 4: Build & Package Windows Installers *(Recommended One-Command Pipeline)*
Builds `coucou-hook.exe`, compiles TypeScript + Vite assets, builds the optimized Rust release binary (`coucou.exe`), creates NSIS (`-setup.exe`) and WiX (`.msi`) bundles, and stages clean versioned installers into `windows/release/`:

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
pnpm --dir windows run pack
```

*(If you prefer `npm` instead of `pnpm`, run `npm --prefix windows run pack`.)*

#### What `pack` Executes Internally
1. `node scripts/build-step.mjs build:hook` — Normalizes Windows case-insensitive `Path`/`PATH`, ensures `%USERPROFILE%\.cargo\bin` is included, strips pnpm `npm_config_*` warnings, and builds `hook/Cargo.toml` in release mode (`windows/target/release/coucou-hook.exe`).
2. `tauri build` (`beforeBuildCommand`: `node scripts/build-step.mjs build build:hook`) — Bundles frontend (`tsc --noEmit && vite build`), embeds `coucou-hook.exe`, compiles `src-tauri` with release optimizations, and builds NSIS + MSI installers.
3. `node scripts/pack.mjs` — Copies finished installers from `windows/target/release/bundle/` to `windows/release/`.

### Step 5: Alternative Standalone Release `.exe` or Dev Commands

```powershell
# A. Compile standalone release coucou.exe without creating NSIS/MSI installers:
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
npm --prefix windows run build
powershell -Command "(Get-Item 'windows/src-tauri/src/main.rs').LastWriteTime = Get-Date; cargo build --release --manifest-path windows/hook/Cargo.toml; cargo build --release --manifest-path windows/src-tauri/Cargo.toml"

# Launch compiled standalone release app:
.\windows\target\release\coucou.exe

# B. Launch Tauri full desktop live-reload dev mode:
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou\windows"
npm run tauri dev

# C. Launch browser-only UI preview (Settings UI at http://127.0.0.1:1420/settings.html):
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
npm --prefix windows run test:browser
```

---

## 4. Part II — Mobile Android Build (`.apk`)

> Using Gradle's `-p android` flag runs builds cleanly from the **repo root** without changing directories. Always point `$env:JAVA_HOME` to the intact JDK 17 directory in your PowerShell session before invoking Gradle.

### Step 1: Set JDK 17 & Verify Localized Strings
Ensures `app-strings.json`, the 16 `translations/*.json` files, `strings.xml`, `locales_config.xml`, and `TextIds.kt` are in sync:

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
node android/scripts/gen-strings.mjs --check
```

*(If you edited JSON strings under `android/i18n/`, regenerate Kotlin & XML resources first with `node android/scripts/gen-strings.mjs`.)*

### Step 2: Build Debug APK *(Fastest Installable Mobile Build)*

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
.\android\gradlew.bat -p android assembleDebug
```

- Output: `android\app\build\outputs\apk\debug\app-debug.apk`

### Step 3: Run Full Mobile Unit & UI Tests + Build Debug APK

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
node android/scripts/gen-strings.mjs --check
.\android\gradlew.bat -p android testDebugUnitTest assembleDebug
```

*(Optional — capture dark/light/360dp Robolectric UI verification screenshots only: `.\android\gradlew.bat -p android testDebugUnitTest --tests com.coucou.android.ui.ScreenshotQaTest`.)*

### Step 4: Install Debug APK onto a Connected Android Phone (`USB Debugging` Enabled)

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
.\android\gradlew.bat -p android installDebug
```

If switching from a release build or another machine's signing key (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), uninstall the previous package first *(note: clears stored phone pairing)*:

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
.\android\gradlew.bat -p android uninstallAll installDebug
```

### Step 5: Build Signed Production Release APK *(R8 Minified + Log-Stripped)*
Release builds enable R8 shrinking/obfuscation (`isMinifyEnabled = true`, `isShrinkResources = true`) and validate that debug log tags are stripped (`verifyReleaseNoLogs`). Supply keystore credentials via environment variables (never store keys in the repository):

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
$env:COUCOU_KEYSTORE_FILE = "C:\path\to\your-release.jks"
$env:COUCOU_KEYSTORE_PASSWORD = "<store-password>"
$env:COUCOU_KEY_ALIAS = "<key-alias>"
$env:COUCOU_KEY_PASSWORD = "<key-password>"

.\android\gradlew.bat -p android assembleRelease verifyReleaseNoLogs
```

- Output: `android\app\build\outputs\apk\release\app-release.apk`
- ProGuard/R8 mapping: `android\app\build\outputs\mapping\release\mapping.txt`

---

## 5. Full Verification & Live AI Benchmark Commands

Run individual verification suites cleanly at any time from the repository root:

```powershell
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"

# 1. Windows frontend, i18n, UI, policy, and sidecar Node tests
npm --prefix windows test

# 2. Browser MCP CDP sidecar syntax & initialization check
node windows/sidecars/coucou-browser-mcp/cdp-server.mjs --check

# 3. Rust compile check across all targets (requires coucou-hook.exe built first)
cargo check --manifest-path windows/src-tauri/Cargo.toml --all-targets

# 4. Focused Rust module unit & integration test suites
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib voice:: -- --test-threads=1
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib phone_link::
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib settings::
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib local_chat::

# 5. Live local-LLM (qwen3:8b via Ollama) end-to-end computer-use benchmark
node windows/eval/run-live-benchmark.mjs

# 6. Android string sync & unit tests
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
node android/scripts/gen-strings.mjs --check
.\android\gradlew.bat -p android testDebugUnitTest
```

---

## 6. One-Shot Combined Build Script

To cleanly verify tests, build all **Windows Desktop installers**, and build + test the **Mobile Android APK** in one sequence:

```powershell
$ErrorActionPreference = 'Stop'
Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"

# 1. Stop any running desktop instance
Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue

# 2. Run Windows Node test suite & build NSIS + MSI installers
npm --prefix windows test
pnpm --dir windows run pack

# 3. Verify strings, run Mobile tests, and assemble Android Debug APK
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
node android/scripts/gen-strings.mjs --check
.\android\gradlew.bat -p android testDebugUnitTest assembleDebug

# 4. Print generated deliverable paths & sizes
Get-Item `
  "windows/release/Coucou-Windows-0.6.2-setup.exe", `
  "windows/release/Coucou-Windows-0.6.2.msi", `
  "android/app/build/outputs/apk/debug/app-debug.apk" |
  Select-Object FullName, @{Name='SizeMB';Expression={[Math]::Round($_.Length/1MB, 2)}}, LastWriteTime |
  Format-Table -AutoSize
```

---

## 7. Build Output Reference

| Platform | Artifact Type | Output Path |
| :--- | :--- | :--- |
| **Windows Desktop** | NSIS Installer *(Versioned)* | `windows\release\Coucou-Windows-0.6.2-setup.exe` |
| **Windows Desktop** | NSIS Installer *(Rolling)* | `windows\release\Coucou-Windows-setup.exe` |
| **Windows Desktop** | WiX MSI Installer *(Versioned)* | `windows\release\Coucou-Windows-0.6.2.msi` |
| **Windows Desktop** | WiX MSI Installer *(Rolling)* | `windows\release\Coucou-Windows.msi` |
| **Windows Desktop** | Standalone Executable | `windows\target\release\coucou.exe` |
| **Windows Desktop** | Bundled Hook Relay | `windows\target\release\coucou-hook.exe` |
| **Mobile Android** | Debug APK *(Sideload / ADB)* | `android\app\build\outputs\apk\debug\app-debug.apk` |
| **Mobile Android** | Release APK *(Signed / Unsigned)* | `android\app\build\outputs\apk\release\app-release.apk` |

---

## 8. Troubleshooting

| Symptom / Error | Cause | Resolution |
| :--- | :--- | :--- |
| `Cannot find path '...\windows\android'` or `...\android\android` | Terminal is inside `windows\` or `android\` rather than the repo root. | Run `Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"` first, or use the root-anchored commands in Sections 3–6. |
| `'cargo' is not recognized as an internal or external command` | `%USERPROFILE%\.cargo\bin` missing from shell `PATH` or mixed-case `Path` issue. | `pnpm --dir windows run pack` handles this via `windows/scripts/build-step.mjs`; for direct `cargo` calls, run `$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"`. |
| `resource path '..\target\release\coucou-hook.exe' doesn't exist` | Running `cargo check` or `cargo test` after cleaning `windows/target/release/`. | Build the hook first: `cargo build --release --manifest-path windows/hook/Cargo.toml`. |
| `Access is denied` / file lock during Windows build | Existing `coucou.exe` is running in the system tray. | Run `Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue`. |
| Gradle error about `jrt-fs.jar` / Java 17 toolchain | Wrong or incomplete system JDK active in shell. | Run `$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"` before calling `gradlew.bat`. |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` on Android install | Phone already has an APK signed by a different keystore. | Run `.\android\gradlew.bat -p android uninstallAll installDebug`. |
| Full clean rebuild needed *(Desktop & Mobile)* | Resetting cached intermediate artifacts after major SDK updates. | `cargo clean --manifest-path windows/src-tauri/Cargo.toml` and `.\android\gradlew.bat -p android clean assembleDebug`. |
