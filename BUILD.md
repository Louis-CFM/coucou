# Coucou — Production Build & Release Guide

Authoritative step-by-step build reference for **Coucou Desktop (`windows/`, v0.7.0)** and **Coucou Mobile (`android/`, v0.6.0 / versionCode 6)**.

> [!IMPORTANT]
> **Always Build & Install From `personal/integrated` (`D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206`)**  
> The main repository folder (`D:\Madhan Kumar\Web Development Projects\coucou`) remains intentionally checked out on preserved fork `main` (`59eec6f7`, which contains legacy Android `0.6.3 / versionCode 8`).  
> Every command below explicitly sets `Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"` so running commands from **any** terminal never accidentally builds or installs `0.6.3`.

---

## Table of Contents
1. [Toolchain & Prerequisites](#1-toolchain--prerequisites)
2. [Workspace Layout & Golden Rule](#2-workspace-layout--golden-rule)
3. [Part I — Windows Desktop Build & Install (v0.7.0)](#3-part-i--windows-desktop-build--install-v070)
4. [Part II — Mobile Android Build & Install (v0.6.0 / versionCode 6)](#4-part-ii--mobile-android-build--install-v060--versioncode-6)
5. [Full Verification & Upstream Sync Commands](#5-full-verification--upstream-sync-commands)
6. [One-Shot Combined Build & Verify Script](#6-one-shot-combined-build--verify-script)
7. [Build Output Reference](#7-build-output-reference)
8. [Troubleshooting](#8-troubleshooting)

---

## 1. Toolchain & Prerequisites

Verify installed tools before building:

| Component | Target | Version / Requirement | Verification Command |
| :--- | :--- | :--- | :--- |
| **Node.js & npm** | Windows UI, Sidecars & Android i18n | Node 24+ & npm | `node -v; npm -v` |
| **pnpm** *(recommended)* | Windows Desktop pack | Installed via `%LOCALAPPDATA%\pnpm` | `pnpm -v` |
| **Rust & Cargo** | Windows Desktop & Hook | Stable (`x86_64-pc-windows-msvc`) | `cargo --version` |
| **MSVC Build Tools** | Windows Native / C++ | Visual Studio **Desktop development with C++** | Included with VS Build Tools |
| **WebView2 Runtime** | Windows UI Shell | Pre-installed on Windows 10/11 | Auto-bootstrapped in setup |
| **JDK 17** | Mobile Android (`compileSdk = 35`) | Microsoft OpenJDK 17 (`$env:USERPROFILE\.gradle\jdks\ms-jdk-17`) | `& "$env:USERPROFILE\.gradle\jdks\ms-jdk-17\bin\java.exe" -version` |
| **Android SDK & ADB** | Mobile Android | `android-35`, `buildToolsVersion = "35.0.0"`, `minSdk = 30`, `targetSdk = 35` (`D:\Madhan Kumar\Web Development Projects\coucou\android\.sdk`) | `& "D:\Madhan Kumar\Web Development Projects\coucou\android\.sdk\platform-tools\adb.exe" devices -l` |
| **Ollama** *(optional)* | Local AI voice/agent benchmark | `coucou-qwen3-8b-agent-v1:latest` / `qwen3:8b` | `ollama list` |

---

## 2. Workspace Layout & Golden Rule

```text
D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206\   (branch: personal/integrated — Desktop v0.7.0, Android v0.6.0 / code 6)
├── scripts\check-upstream-sync.mjs   # Read-only upstream/main diff & version checker
├── android\                          # Coucou Mobile (Kotlin, Jetpack Compose, Material 3)
│   ├── local.properties              # Escaped Windows path: sdk.dir=D\:/Madhan Kumar/Web Development Projects/coucou/android/.sdk
│   ├── gradlew.bat
│   ├── scripts\gen-strings.mjs       # I18n string generator & sync checker (669 strings, 6 plurals, 16 translations)
│   └── app\build\outputs\apk\        # Built debug & release APKs (v0.6.0 / versionCode 6)
└── windows\                          # Coucou Desktop (Tauri v2, TypeScript, Vite, Rust)
    ├── hook\                         # Native hook relay (coucou-hook.exe)
    ├── sidecars\coucou-browser-mcp   # Node Playwright CDP sidecar
    ├── scripts\build-step.mjs        # Windows PATH / Cargo / pnpm env-safe wrapper
    ├── scripts\pack.mjs              # Stages final .exe / .msi installers
    └── release\                      # Final packaged Windows v0.7.0 installers

D:\Madhan Kumar\Web Development Projects\coucou\            (branch: main @ 59eec6f7 — PRESERVED ARCHIVE ONLY)
```

> **Golden Rule:** Always keep `Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"` at the top of build/install scripts. Never run `gradlew installDebug` inside `D:\Madhan Kumar\Web Development Projects\coucou`.

---

## 3. Part I — Windows Desktop Build & Install (v0.7.0)

### Step 1: Close Any Running Coucou Instances
Windows locks binaries if `coucou.exe` or `coucou-hook.exe` is active:

```powershell
Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue
```

### Step 2: Install Dependencies *(Fresh Worktree Only)*
If `windows/node_modules` is missing in `upstream-sync-20261206`:

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
npm --prefix windows ci
npm --prefix windows/sidecars/coucou-browser-mcp ci
```

*(Note: Python `.venv` / `pip install` is **not** required for Desktop builds or Browser/UIA automation.)*

### Step 3: Typecheck & Bundle Production Frontend *(Optional Standalone Check)*
Compiles TypeScript (`tsc --noEmit`) and builds optimized Vite assets into `windows/dist/`:

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
npm --prefix windows run build
```

### Step 4: Build & Package Windows v0.7.0 Installers *(Recommended One-Command Pipeline)*
Builds `coucou-hook.exe`, compiles TypeScript + Vite assets, builds the optimized Rust release binary (`coucou.exe`), creates NSIS (`-setup.exe`) and WiX (`.msi`) bundles, and stages clean `0.7.0` installers into `windows/release/`:

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue
pnpm --dir windows run pack
```

*(Or with `npm`: `npm --prefix windows run pack`.)*

### Step 5: Install Synchronized Windows v0.7.0 Build Safely *(With Cold Backup)*
Back up `%APPDATA%\Coucou` first, then run the silent NSIS installer into `D:\Madhan Kumar\Coucou`:

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue

# Cold backup settings & user data
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
Copy-Item "$env:APPDATA\Coucou" "D:\Madhan Kumar\_backups\Roaming-Coucou-$stamp" -Recurse -Force

# Install/upgrade Coucou Desktop 0.7.0
Start-Process -FilePath ".\windows\release\Coucou-Windows-0.7.0-setup.exe" -ArgumentList "/S" -Wait

# Verify installed binary version
(Get-Item "D:\Madhan Kumar\Coucou\coucou.exe").VersionInfo | Select-Object FileVersion, ProductVersion, FileName
```

### Step 6: Alternative Standalone / Dev Commands

```powershell
# A. Launch installed production Coucou Desktop:
Start-Process "D:\Madhan Kumar\Coucou\coucou.exe"

# B. Compile standalone release coucou.exe without installers:
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
npm --prefix windows run build
cargo build --release --manifest-path windows/hook/Cargo.toml
cargo build --release --manifest-path windows/src-tauri/Cargo.toml

# C. Launch Tauri full desktop live-reload dev mode:
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206\windows"
npm run tauri dev

# D. Launch browser-only UI preview (Settings UI at http://127.0.0.1:1420/settings.html):
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
npm --prefix windows run test:browser
```

---

## 4. Part II — Mobile Android Build & Install (v0.6.0 / versionCode 6)

> Always verify `git branch --show-current` is **`personal/integrated`** and verify the built APK reports **`versionName='0.6.0'` / `versionCode='6'`** before pushing to your phone.

### Step 1: Set JDK 17 & Verify Localized Strings
Ensures `app-strings.json`, all `16` translation JSONs, `strings.xml`, `locales_config.xml`, and `TextIds.kt` match:

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\ms-jdk-17"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
node android/scripts/gen-strings.mjs --check
```

*(If you edited strings under `android/i18n/`, regenerate with `node android/scripts/gen-strings.mjs` and `node android/scripts/gen-strings.mjs --review` first.)*

### Step 2: Build Debug APK (`0.6.0 / versionCode 6`) & Verify Embedded Version

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\ms-jdk-17"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
.\android\gradlew.bat -p android assembleDebug --no-daemon

# Confirm APK is strictly 0.6.0 (versionCode 6)
& "D:\Madhan Kumar\Web Development Projects\coucou\android\.sdk\build-tools\35.0.0\aapt2.exe" dump badging "android\app\build\outputs\apk\debug\app-debug.apk" | Select-String "^package:"
```

Expected output: `package: name='com.coucou.android' versionCode='6' versionName='0.6.0' ...`

### Step 3: Run Full Mobile Unit Tests, Release No-Log Check & Lint + Build Debug APK

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\ms-jdk-17"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
node android/scripts/gen-strings.mjs --check
.\android\gradlew.bat -p android testDebugUnitTest assembleDebug verifyReleaseNoLogs lintDebug --no-daemon
```

*(Optional — run Robolectric Compose UI smoke test only: `.\android\gradlew.bat -p android testDebugUnitTest --tests com.coucou.android.ui.RobolectricSmokeTest --no-daemon`.)*

### Step 4: Install v0.6.0 Debug APK onto Connected Android Phone (`USB Debugging` Enabled)
Realme / ColorOS devices (such as `RMX5003`) require **`--no-streaming`** (`Push Install`) instead of Gradle's default streamed `installDebug`:

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
$adb = "D:\Madhan Kumar\Web Development Projects\coucou\android\.sdk\platform-tools\adb.exe"
$aapt2 = "D:\Madhan Kumar\Web Development Projects\coucou\android\.sdk\build-tools\35.0.0\aapt2.exe"
$apk = "android\app\build\outputs\apk\debug\app-debug.apk"

# 1. Pre-flight check: abort if APK is not 0.6.0 (6)
$badging = (& $aapt2 dump badging $apk | Select-String "^package:").Line
if ($badging -notmatch "versionCode='6'\s+versionName='0\.6\.0'") {
  throw "Wrong APK version detected: $badging"
}

# 2. Verify device attached and install using non-streaming push
& $adb devices -l
& $adb install --no-streaming -r $apk

# 3. Verify installed package version on phone & launch cleanly
& $adb shell dumpsys package com.coucou.android | Select-String "versionCode=|versionName="
& $adb shell am start -W -n com.coucou.android/.MainActivity
```

*(If replacing an older debug build with `versionCode > 6`, first back up app data via `& $adb exec-out run-as com.coucou.android tar -cf - shared_prefs files > coucou-android-data.tar` and pass `-d`: `& $adb install --no-streaming -r -d $apk`.)*

### Step 5: Build Signed Production Release APK *(R8 Minified + Log-Stripped)*
Supply release keystore credentials via environment variables (never store keys in Git):

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\ms-jdk-17"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
$env:COUCOU_KEYSTORE_FILE = "C:\path\to\your-release.jks"
$env:COUCOU_KEYSTORE_PASSWORD = "<store-password>"
$env:COUCOU_KEY_ALIAS = "<key-alias>"
$env:COUCOU_KEY_PASSWORD = "<key-password>"

.\android\gradlew.bat -p android assembleRelease verifyReleaseNoLogs --no-daemon
```

- Output: `android\app\build\outputs\apk\release\app-release.apk`
- ProGuard/R8 mapping: `android\app\build\outputs\mapping\release\mapping.txt`

---

## 5. Full Verification & Upstream Sync Commands

Run verification or check for newer upstream commits safely from `personal/integrated`:

```powershell
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"

# 0. Check for new upstream/main commits or tags without modifying any branch
node scripts/check-upstream-sync.mjs --fetch

# 1. Windows TypeScript & Node tests (926 tests across 18 suites, incl. yandex-music)
.\windows\node_modules\.bin\tsc.cmd -p windows/tsconfig.json --noEmit
npm --prefix windows test

# 2. Browser MCP CDP sidecar syntax & browser discovery check
node windows/sidecars/coucou-browser-mcp/cdp-server.mjs --check

# 3. Build hook & Rust checks (coucou-hook.exe must be built before cargo check/test)
cargo build --release --manifest-path windows/hook/Cargo.toml
cargo check --manifest-path windows/src-tauri/Cargo.toml --all-targets
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib -- --test-threads=1

# 4. Focused Rust module suites
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib yandex_music::
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib voice:: -- --test-threads=1
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib coudrop:: -- --test-threads=1
cargo test --manifest-path windows/src-tauri/Cargo.toml --lib phone_link::

# 5. Android string sync, unit tests, log-strip verification & lint
$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\ms-jdk-17"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
node android/scripts/gen-strings.mjs --check
.\android\gradlew.bat -p android testDebugUnitTest verifyReleaseNoLogs lintDebug --no-daemon
```

---

## 6. One-Shot Combined Build & Verify Script

Verify tests, build **Windows Desktop v0.7.0 installers**, and build + test **Mobile Android v0.6.0 (`versionCode 6`)** in one sequence:

```powershell
$ErrorActionPreference = 'Stop'
Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"
if ((git branch --show-current).Trim() -ne "personal/integrated") {
  throw "Expected personal/integrated branch"
}

# 1. Stop any running desktop instance
Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue

# 2. Run Windows Node test suite & build NSIS + MSI v0.7.0 installers
npm --prefix windows test
pnpm --dir windows run pack

# 3. Verify strings, run Mobile tests, verify release log strip, lint & build Debug APK (0.6.0 / 6)
$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\ms-jdk-17"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
node android/scripts/gen-strings.mjs --check
.\android\gradlew.bat -p android testDebugUnitTest assembleDebug verifyReleaseNoLogs lintDebug --no-daemon

# 4. Print verified artifact versions, sizes & SHA-256 hashes
& "D:\Madhan Kumar\Web Development Projects\coucou\android\.sdk\build-tools\35.0.0\aapt2.exe" dump badging "android/app/build/outputs/apk/debug/app-debug.apk" | Select-String "^package:"
Get-Item `
  "windows/release/Coucou-Windows-0.7.0-setup.exe", `
  "windows/release/Coucou-Windows-0.7.0.msi", `
  "android/app/build/outputs/apk/debug/app-debug.apk" |
  ForEach-Object {
    [PSCustomObject]@{
      Name = $_.Name
      SizeMB = [Math]::Round($_.Length / 1MB, 2)
      SHA256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
      Path = $_.FullName
    }
  } | Format-Table -AutoSize
```

---

## 7. Build Output Reference

All paths below are relative to `D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206\`:

| Platform | Artifact Type | Version | Output Path |
| :--- | :--- | :--- | :--- |
| **Windows Desktop** | NSIS Installer *(Versioned)* | `0.7.0` | `windows\release\Coucou-Windows-0.7.0-setup.exe` |
| **Windows Desktop** | NSIS Installer *(Rolling)* | `0.7.0` | `windows\release\Coucou-Windows-setup.exe` |
| **Windows Desktop** | WiX MSI Installer *(Versioned)* | `0.7.0` | `windows\release\Coucou-Windows-0.7.0.msi` |
| **Windows Desktop** | WiX MSI Installer *(Rolling)* | `0.7.0` | `windows\release\Coucou-Windows.msi` |
| **Windows Desktop** | Standalone Executable | `0.7.0` | `windows\target\release\coucou.exe` |
| **Windows Desktop** | Bundled Hook Relay | `0.7.0` | `windows\target\release\coucou-hook.exe` |
| **Mobile Android** | Debug APK *(ADB / Sideload)* | `0.6.0 (6)` | `android\app\build\outputs\apk\debug\app-debug.apk` |
| **Mobile Android** | Release APK *(Signed / Unsigned)* | `0.6.0 (6)` | `android\app\build\outputs\apk\release\app-release-unsigned.apk` *(or `app-release.apk` when signed)* |

---

## 8. Troubleshooting

| Symptom / Error | Cause | Resolution |
| :--- | :--- | :--- |
| Phone still installs `0.6.3 (versionCode 8)` | Running `gradlew installDebug` inside `D:\Madhan Kumar\Web Development Projects\coucou` (`main` `59eec6f7`) instead of `personal/integrated`. | `Set-Location "D:\Madhan Kumar\coucou-worktrees\upstream-sync-20261206"` and use the `adb install --no-streaming` command in Part II Step 4. |
| `adb.exe: failed to install ...` with blank reason | Realme / ColorOS rejects streamed installs. | Pass `--no-streaming`: `& "D:\Madhan Kumar\Web Development Projects\coucou\android\.sdk\platform-tools\adb.exe" install --no-streaming -r android\app\build\outputs\apk\debug\app-debug.apk`. |
| `PropertyEscape` lint error on `android\local.properties` | Unescaped colon (`D:/...`) or CRLF in `local.properties`. | Keep escaped single line with LF: `sdk.dir=D\:/Madhan Kumar/Web Development Projects/coucou/android/.sdk`. |
| `'cargo' is not recognized` or `Path`/`PATH` collision | `%USERPROFILE%\.cargo\bin` missing or mixed-case `Path`. | Use `pnpm --dir windows run pack` (wraps `windows/scripts/build-step.mjs`), or prepend `$env:USERPROFILE\.cargo\bin`. |
| `resource path '..\target\release\coucou-hook.exe' doesn't exist` | Running `cargo check` or `cargo test` before building `hook`. | Build hook first: `cargo build --release --manifest-path windows/hook/Cargo.toml`. |
| `Access is denied` / file lock during Windows build or setup | `coucou.exe` is still running. | Run `Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue`. |
| Gradle error about `jrt-fs.jar` / Java 17 toolchain | Wrong Java version in shell. | Set `$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\ms-jdk-17"` and prepend `$env:JAVA_HOME\bin` to `$env:PATH`. |
