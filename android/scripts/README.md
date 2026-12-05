# Android Build and Install Scripts

Windows helper scripts for building and installing Coucou for Android locally.

## Usage

### Debug build (uses standard Android debug signing)

```powershell
.\scripts\build-apk.bat -Variant debug
.\scripts\install-apk.bat -Variant debug
```

### Signed release build (requires signing credentials)

Set signing credentials via environment variables or `~/.gradle/gradle.properties` (matching `app/build.gradle.kts`):

- `COUCOU_KEYSTORE_FILE` — path to your release keystore (`.jks` / `.keystore`)
- `COUCOU_KEYSTORE_PASSWORD` — keystore password
- `COUCOU_KEY_ALIAS` — key alias
- `COUCOU_KEY_PASSWORD` — key password (optional if identical to `COUCOU_KEYSTORE_PASSWORD`)

Then run:

```powershell
.\scripts\build-apk.bat
.\scripts\install-apk.bat -Variant release
```

To generate a new local development release keystore interactively (passwords are prompted via masked `SecureString` input and passed via `keytool -storepass:env` without appearing in process arguments):

```powershell
.\scripts\build-apk.bat -GenerateKeystore
```

### Unsigned release build (CI parity check)

Matches the `.github/workflows/android-release.yml` unsigned `assembleRelease` step:

```powershell
.\scripts\build-apk.bat -Unsigned
```

Unsigned APKs cannot be installed on Android devices until aligned and signed with `apksigner`.

## Script validation tests

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-build-apk.ps1
```
