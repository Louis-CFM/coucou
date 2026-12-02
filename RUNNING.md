# Coucou — Desktop & Mobile Development and Build Guide

This guide provides step-by-step commands with inline explanations to develop, test, and build both **Coucou Desktop (Windows `.exe` / `.msi`)** and **Coucou Mobile (Android `.apk`)**.

---

## 📋 Table of Contents
1. [Prerequisites & System Setup](#1-prerequisites--system-setup)
2. [Running Desktop UI in the Browser (Fast Frontend Dev)](#2-running-in-the-browser-fast-frontend-dev)
3. [Running Desktop App in Dev Mode (Tauri Shell)](#3-running-as-desktop-app-in-dev-mode-tauri-shell)
4. [Converting & Packaging into a Windows App (.exe / .msi)](#4-converting--packaging-into-a-windows-app-exe--msi)
5. [Installation & First Run on Your PC](#5-installation--first-run-on-your-pc)
6. [Building, Testing & Installing Coucou Mobile (Android .apk)](#6-building-testing--installing-coucou-mobile-android-apk)
7. [Troubleshooting & Pro Tips](#7-troubleshooting--pro-tips)
8. [Commands Cheatsheet](#8-commands-cheatsheet)

---

## 1. Prerequisites & System Setup

Ensure you have the following installed on your Windows PC:

| Requirement | Target | Verification Command | Notes |
| :--- | :--- | :--- | :--- |
| **Node.js & npm** | Windows & Android i18n | `node -v`, `npm -v` | Required for Vite build and `gen-strings.mjs` |
| **Rust & Cargo** | Windows Desktop | `cargo --version` | Stable 1.80+ via [rustup.rs](https://rustup.rs) (`x86_64-pc-windows-msvc`) |
| **Visual Studio Build Tools** | Windows Desktop | Visual Studio Installer | Workload: **Desktop development with C++** |
| **WebView2 Runtime** | Windows Desktop | Pre-installed | Bundled by default on Windows 10 & 11 |
| **JDK 17** | Android Mobile | `java -version` | Use intact JDK 17 (e.g. `C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17`) |
| **Android SDK (API 35)** | Android Mobile | Android Studio SDK Manager | Requires `compileSdk = 35` and `buildToolsVersion = "35.0.0"` |

### Install Dependencies
Before running or building, install the Node dependencies:
```powershell
# From the project root
npm --prefix windows ci

# Or navigate directly into windows/
cd windows
npm ci
```

---

## 2. Running in the Browser (Fast Frontend Dev)

Running Coucou in the browser is the fastest way to tweak and inspect UI components (Liquid Glass styling, Motion spring animations, Inter typography, and custom dropdowns) with **instant Hot Module Replacement (HMR)** without compiling Rust every time.

### 🚀 Quick Command: Test Only in the Browser

To immediately launch and test the Coucou Settings UI in your default web browser without any Rust or desktop overhead:

```powershell
# From the project root:
npm --prefix windows run test:browser

# Or if you are inside the windows/ folder:
npm run test:browser
```

> **What this command does**:
> - Starts the Vite development server in pure frontend mode.
> - Automatically launches your default web browser pointing directly to [`http://127.0.0.1:1420/settings.html`](http://127.0.0.1:1420/settings.html).
> - Zero Rust, zero Cargo compilation, and zero C++ dependencies required.
> - Supports full hot reload: any change you save in CSS or TypeScript updates live in your browser in milliseconds.

### Other Browser Dev Options

```powershell
# Start Vite dev server without opening browser automatically:
npm --prefix windows run dev

# Start Vite and open the default root view (Island Notch):
npm --prefix windows run dev:browser
```

### Accessing App Pages in the Browser
Once Vite starts, it listens at **`http://127.0.0.1:1420/`**. Open any of the following URLs in your browser:

| View | Browser URL | Description |
| :--- | :--- | :--- |
| **Settings Hub** | [`http://127.0.0.1:1420/settings.html`](http://127.0.0.1:1420/settings.html) | Full Settings window with sidebar navigation, Liquid Glass cards, spring physics, and dropdowns |
| **Island Notch** | [`http://127.0.0.1:1420/index.html`](http://127.0.0.1:1420/index.html) | The Dynamic Island notch and Mochi character interface |
| **Mochi Canvas** | [`http://127.0.0.1:1420/mochi.html`](http://127.0.0.1:1420/mochi.html) | Standalone mascot animations and outfit canvas |
| **Pill View** | [`http://127.0.0.1:1420/pill.html`](http://127.0.0.1:1420/pill.html) | Floating pill widget |

> **Note**: In pure browser mode, backend native OS calls (e.g. Windows Credential Manager, audio loopback, raw clipboard hooks) run in mock/fallback mode so you can design and preview without native crashes.

---

## 3. Running as Desktop App in Dev Mode (Tauri Shell)

To test the actual native desktop application with live hooks, system tray, transparency, floating window, and keyboard shortcuts:

```powershell
cd windows
npm run tauri dev
```

### What Happens:
1. Starts the Vite dev server on `127.0.0.1:1420`.
2. Compiles the Rust backend in debug mode.
3. Spawns the transparent, borderless Dynamic Island notch pinned to the top of your screen.
4. Auto-reloads UI when you save TypeScript or CSS files.

To stop the dev app, press `Ctrl + C` in your terminal or right-click the system tray icon and choose **Quit**.

---

## 4. Converting & Packaging into a Windows App (.exe / .msi)

When you are ready to convert your project into the Windows desktop application or package installers, choose one of the options below:

### ⚡ Quick Conversion into Windows Application (`coucou.exe`) *(Fastest)*

When you have made changes to the code or UI and want to compile the standalone Windows release application executable directly:

```powershell
# From the project root:
npm --prefix windows run build
powershell -Command "(Get-Item 'windows/src-tauri/src/main.rs').LastWriteTime = Get-Date; cargo build --release --manifest-path windows/src-tauri/Cargo.toml"

# Or if you are inside the windows/ folder:
npm run build
powershell -Command "(Get-Item 'src-tauri/src/main.rs').LastWriteTime = Get-Date; cargo build --release --manifest-path src-tauri/Cargo.toml"
```

> **What this does**:
> 1. Builds the latest frontend assets into `windows/dist/`.
> 2. Touches `main.rs` to guarantee Tauri re-bundles the fresh frontend assets.
> 3. Compiles the optimized Rust release binary to `windows/target/release/coucou.exe`.

#### 🚀 How to Run the Compiled Application

```powershell
# If you are in the project root:
.\windows\target\release\coucou.exe

# If you are inside the windows/ folder:
.\target\release\coucou.exe

# Or using the full path from anywhere:
& "<path-to-repo>\windows\target\release\coucou.exe"
```

---

### Option A: Complete One-Step Automated Packaging *(Recommended for Installers)*

Run the complete build & pack script to build `coucou-hook.exe`, frontend assets, `coucou.exe`, and installer bundles (`.exe` setup and `.msi`):
```powershell
# From project root (coucou\) — keeps you in root afterward:
pnpm --dir windows run pack
# or with npm:
npm --prefix windows run pack
```
*Or from inside `windows/`:*
```powershell
cd windows
pnpm run pack
# Return to project root before running Android commands:
cd ..
```

---

### Option B: Step-by-Step Manual Build Pipeline

If you prefer executing each phase manually or need to inspect intermediate outputs:

#### Step 1: Pre-build the Claude Code Hook Relay
Coucou bundles `coucou-hook.exe` (which relays Claude Code / agent events to Coucou) as an embedded resource:
```powershell
cargo build --release --manifest-path windows/hook/Cargo.toml
```

#### Step 2: Build the Production Frontend
Typechecks with `tsc` and bundles minified HTML, CSS, fonts, and Motion scripts:
```powershell
npm --prefix windows run build
```

#### Step 3: Compile Rust & Package Installers
Invokes Tauri with release profile optimizations (`opt-level = "s"`, Link-Time Optimization `lto = true`, and symbol stripping `strip = true`):
```powershell
cd windows
npm run tauri build
```

#### Step 4: Stage Shipping Packages
Extracts and standardizes installer names into the `windows/release/` directory:
```powershell
node windows/scripts/pack.mjs
```

---

## 5. Installation & First Run on Your PC

### 1. Clean previous running instances:
If Coucou is currently running on your PC, quit it first so Windows doesn't lock the executable:
- Right-click **Coucou (Mochi)** in your System Tray $\rightarrow$ Click **Quit**, or run:
```powershell
Stop-Process -Name "coucou" -ErrorAction SilentlyContinue
```

### 2. Run the Installer:
1. Open File Explorer to:
   ```text
   windows\release\
   ```
2. Double-click **`Coucou-Windows-0.6.2-setup.exe`** (or the current versioned installer).
3. **If Windows Defender SmartScreen appears**:
   > Because this binary is compiled locally without a commercial EV certificate, SmartScreen may say *"Windows protected your PC"*.
   - Click **More info**.
   - Click **Run anyway**.
4. The installer sets up Coucou and launches it automatically.

---

## 6. Building, Testing & Installing Coucou Mobile (Android .apk)

Coucou Mobile (`android/`) is a native Kotlin + Jetpack Compose application (`minSdk = 30`, `targetSdk = 35`) with remote desktop voice control (Local AI, Claude, Codex), CouDrop file transfer, biometric approvals, and interactive Home Screen widgets.

### Step 1: Verify or Regenerate Localized Strings *(only needed if you edit `i18n/`)*
`strings.xml` and `TextIds.kt` are generated from `android/i18n/app-strings.json` and `android/i18n/translations/*.json`:
```powershell
# Run from the project root (coucou\):
node android/scripts/gen-strings.mjs --check

# Or if your terminal is already inside android\:
node scripts/gen-strings.mjs --check

# Regenerate res/values*/strings.xml, locales_config.xml, and app/TextIds.kt after editing JSON strings
node android/scripts/gen-strings.mjs
```

### ⚡ Step 2: Build Debug APK *(Fastest Installable APK)*
Compiles the Kotlin sources, Compose resources, and debug manifest into an installable APK:
```powershell
# 1. Point JAVA_HOME to the intact JDK 17 installation (once per PowerShell session)
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"

# 2a. Run from project root (coucou\) — keeps your current directory unchanged:
.\android\gradlew.bat -p android assembleDebug

# 2b. Or if your terminal is already inside android\:
.\gradlew.bat assembleDebug
```
> **Output APK path**:
> - `android\app\build\outputs\apk\debug\app-debug.apk`

### Step 3: Run Unit Tests & Build APK Together
Runs all JVM, source guard, localization, protocol, and Robolectric screenshot tests before packaging the APK:
```powershell
# From project root (coucou\):
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
node android/scripts/gen-strings.mjs --check
.\android\gradlew.bat -p android testDebugUnitTest assembleDebug

# If your terminal is already inside android\:
node scripts/gen-strings.mjs --check
.\gradlew.bat testDebugUnitTest assembleDebug

# Optional: run only the Robolectric UI screenshot suite (saves PNGs in android/app/build/screenshots/after/)
.\android\gradlew.bat -p android testDebugUnitTest --tests com.coucou.android.ui.ScreenshotQaTest
```

### Step 4: Install Directly to a Connected Android Phone (`adb`)
Enable **USB Debugging** on your Android phone (Android 11+ / API 30+), connect via USB, and run:
```powershell
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"

# From project root (coucou\):
.\android\gradlew.bat -p android installDebug

# If your terminal is already inside android\:
.\gradlew.bat installDebug
```
> **Switching from an existing upstream/release install on your phone?**
> Android rejects overwriting an app signed with a different key (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`). Uninstall the previous build first (note: clears saved pairing on the phone), then install:
> ```powershell
> # Works without adb in PATH (from coucou\, or drop "-p android" if inside android\):
> .\android\gradlew.bat -p android uninstallAll installDebug
> ```

### Step 5: Build Production Release APK (`assembleRelease`)
Release builds run R8 shrinking/obfuscation (`isMinifyEnabled = true`, `isShrinkResources = true`) and strip debug logs (`verifyReleaseNoLogs`). Keystore credentials are never stored in the repo—pass them via environment variables (or `~/.gradle/gradle.properties`):
```powershell
# Set JDK 17 and release keystore signing variables (if omitted, Gradle builds an unsigned APK that cannot install)
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
$env:COUCOU_KEYSTORE_FILE = "C:\path\to\your-release.jks"
$env:COUCOU_KEYSTORE_PASSWORD = "<store-password>"
$env:COUCOU_KEY_ALIAS = "<key-alias>"
$env:COUCOU_KEY_PASSWORD = "<key-password>"

# Run from project root (coucou\) — or remove "-p android" if already inside android\:
.\android\gradlew.bat -p android assembleRelease verifyReleaseNoLogs
```
> **Output Release APK & mapping**:
> - APK: `android\app\build\outputs\apk\release\`
> - Keep `android\app\build\outputs\mapping\release\mapping.txt` alongside any release build you distribute.

---

## 7. Troubleshooting & Pro Tips

### Issue 1: "Command failed with exit code 4294967295" or Dev Crashes
- **Cause**: Port `1420` is already in use by another instance or a previous background process is still active.
- **Fix**: Kill existing processes occupying port 1420:
  ```powershell
  # Find PID on 1420
  netstat -ano | findstr :1420
  # Kill process (replace <PID>)
  taskkill /F /PID <PID>
  ```

### Issue 2: "io: invalid peer certificate: UnknownIssuer" during packaging
- **Cause**: Tauri attempts to download the NSIS packager binary from GitHub inside an isolated sandbox without network certificates.
- **Fix**: Run `npm run pack` in an unrestricted shell with standard internet access so Tauri can download the NSIS runtime once.

### Issue 3: "File in use / Access is denied" during compilation
- **Cause**: `coucou.exe` is currently running and Windows locked the file on disk.
- **Fix**: Terminate running instances before compiling:
  ```powershell
  Stop-Process -Name "coucou*" -Force -ErrorAction SilentlyContinue
  ```

### Issue 4: Cleaning Stale Build Cache (Desktop & Mobile)
If you want to perform a 100% clean rebuild from scratch:
```powershell
# Desktop: remove old releases/bundles and clean Rust build cache
Remove-Item -Path "windows/release/*", "windows/target/release/bundle/*" -Recurse -Force -ErrorAction SilentlyContinue
cd windows; cargo clean

# Mobile: clean Gradle build outputs before rebuilding APK
$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
cd android; .\gradlew.bat clean assembleDebug
```

### Issue 5: Gradle Fails with Missing `jrt-fs.jar` / Java 17 Toolchain Error
- **Cause**: A partial system JDK 17 install (such as missing `lib\jrt-fs.jar`) prevents Kotlin/Gradle from initializing Java 17 toolchains.
- **Fix**: Set `$env:JAVA_HOME` to the intact user-local JDK 17 before calling `.\gradlew.bat`:
  ```powershell
  $env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
  .\android\gradlew.bat -p android assembleDebug
  ```

### Issue 6: `INSTALL_FAILED_UPDATE_INCOMPATIBLE` (`signatures do not match newer version`)
- **Cause**: Your connected Android phone already has `com.coucou.android` installed (e.g., an official release APK or a build signed on another machine) whose signing certificate differs from this machine's local debug keystore.
- **Fix**: Uninstall the old APK from the connected phone first, then install cleanly *(note: uninstalling resets saved phone pairing)*:
  ```powershell
  # From project root (coucou\) — works even if adb is not in PATH:
  $env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
  .\android\gradlew.bat -p android uninstallAll installDebug

  # Or if your terminal is already inside android\:
  .\gradlew.bat uninstallAll installDebug
  ```

### Issue 7: `Cannot find path '...\android\android'`, `'...\windows\android'`, or `Cannot find module`
- **Cause**: Your PowerShell terminal is currently inside a subfolder (`coucou\windows\` or `coucou\android\`) instead of the repo root (`coucou\`), so running `cd android` or `node android/scripts/...` resolves the path twice or looks for `android\` inside `windows\`.
- **Fix**: Return to the repository root first before running root-relative commands:
  ```powershell
  Set-Location "D:\Madhan Kumar\Web Development Projects\coucou"
  $env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"
  node android/scripts/gen-strings.mjs --check
  .\android\gradlew.bat -p android testDebugUnitTest assembleDebug
  ```

### Issue 8: `'cargo' is not recognized as an internal or external command`
- **Cause**: Either Rust (`%USERPROFILE%\.cargo\bin`) is not in your current shell's `PATH` (for example after a terminal restart), or Node on Windows received mixed-case `Path` vs `PATH`.
- **Fix**: `windows/scripts/build-step.mjs` now normalizes `Path`/`PATH` and automatically includes `%USERPROFILE%\.cargo\bin` during `pnpm run pack` / `npm run pack`. If calling `cargo` directly in PowerShell, ensure Cargo is loaded in your session:
  ```powershell
  $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
  ```

---

## 8. Commands Cheatsheet

### Desktop (Windows)

| Task | Command (from root) | Command (in `windows/`) | Description |
| :--- | :--- | :--- | :--- |
| **Test in Browser Only** | `npm --prefix windows run test:browser` | `npm run test:browser` | **Starts Vite & opens Settings UI directly in your browser** |
| **Start Browser Dev Server** | `npm --prefix windows run dev` | `npm run dev` | Starts Vite on `http://127.0.0.1:1420/` |
| **Open Dev Root in Browser** | `npm --prefix windows run dev:browser` | `npm run dev:browser` | Starts Vite & opens Island Notch |
| **Install Packages** | `npm --prefix windows ci` | `npm ci` | Installs frontend dependencies |
| **Run Native App in Dev Mode** | — | `npm run tauri dev` | Starts desktop app with live Rust backend & HMR |
| **Convert into Windows App (`.exe`)** | `npm --prefix windows run build; powershell -Command "(Get-Item 'windows/src-tauri/src/main.rs').LastWriteTime = Get-Date; cargo build --release --manifest-path windows/src-tauri/Cargo.toml"` | `npm run build; powershell -Command "(Get-Item 'src-tauri/src/main.rs').LastWriteTime = Get-Date; cargo build --release --manifest-path src-tauri/Cargo.toml"` | **Compiles the standalone `coucou.exe` release binary** |
| **Run Compiled Windows App** | `.\windows\target\release\coucou.exe` | `.\target\release\coucou.exe` | **Runs the compiled desktop notch application** |
| **Package Windows Installers (.exe / .msi)** | `pnpm --dir windows run pack` *(or `npm --prefix windows run pack`)* | `pnpm run pack` *(or `npm run pack`)* | Compiles & creates release setup installers in `windows/release/` |
| **Verify Frontend Build** | `npm --prefix windows run build` | `npm run build` | Typechecks (`tsc`) & builds production JS/CSS |
| **Verify Rust Code & Tests** | — | `cargo test --lib` (in `src-tauri/`) | Compiles and runs Desktop Rust unit tests |
| **Kill Running Coucou Instances** | `Stop-Process -Name "coucou*" -Force` | `Stop-Process -Name "coucou*" -Force` | Frees port 1420 & executable locks |

### Mobile (Android) *(set `$env:JAVA_HOME = "C:\Users\Madhan Kumar\.gradle\jdks\ms-jdk-17"` first)*

| Task | Command (from `coucou\` root) | Command (inside `android\`) | Description |
| :--- | :--- | :--- | :--- |
| **Build Debug APK** | `.\android\gradlew.bat -p android assembleDebug` | `.\gradlew.bat assembleDebug` | **Builds `app-debug.apk` for testing/sideloading** |
| **Install on USB Phone** | `.\android\gradlew.bat -p android installDebug` | `.\gradlew.bat installDebug` | Builds & installs debug APK via ADB |
| **Replace Incompatible APK on Phone** | `.\android\gradlew.bat -p android uninstallAll installDebug` | `.\gradlew.bat uninstallAll installDebug` | **Fixes `INSTALL_FAILED_UPDATE_INCOMPATIBLE` by removing old signature first** |
| **Run All Android Tests + Build APK** | `.\android\gradlew.bat -p android testDebugUnitTest assembleDebug` | `.\gradlew.bat testDebugUnitTest assembleDebug` | **Runs all unit/UI screenshot tests and packages debug APK** |
| **Capture UI Screenshots Only** | `.\android\gradlew.bat -p android testDebugUnitTest --tests com.coucou.android.ui.ScreenshotQaTest` | `.\gradlew.bat testDebugUnitTest --tests com.coucou.android.ui.ScreenshotQaTest` | Renders Dark/Light/360dp PNGs to `app/build/screenshots/after/` |
| **Check Localized Strings** | `node android/scripts/gen-strings.mjs --check` | `node scripts/gen-strings.mjs --check` | Verifies `app-strings.json` and 16 translations |
| **Build Signed Release APK** | `.\android\gradlew.bat -p android assembleRelease verifyReleaseNoLogs` | `.\gradlew.bat assembleRelease verifyReleaseNoLogs` | **R8-minified production APK (requires `COUCOU_KEYSTORE_*` env vars)** |

---

*Coucou — Desktop (TypeScript, Vite, Rust, Tauri v2) & Mobile (Kotlin, Jetpack Compose, Material 3).*
