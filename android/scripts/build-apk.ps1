<#
.SYNOPSIS
    Builds Coucou for Android (debug, signed release, or unsigned release APK).
.DESCRIPTION
    Locates JDK 17+, resolves or provisions the Android SDK, validates localized strings,
    enforces release signing requirements without hardcoded credentials, executes Gradle,
    and verifies the resulting APK artifact and SHA-256 checksum.
#>
[CmdletBinding()]
param(
    [ValidateSet("release", "debug")]
    [string]$Variant = "release",
    [switch]$Unsigned = $false,
    [switch]$GenerateKeystore = $false,
    [switch]$SkipSdkProvision = $false,
    [switch]$SyncStrings = $false
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
if ($PSVersionTable.PSVersion.Major -ge 7) {
    $PSNativeCommandUseErrorActionPreference = $false
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AndroidDir = Split-Path -Parent $ScriptDir
$OrigLocation = Get-Location

function Write-Info([string]$Message) {
    Write-Host $Message -ForegroundColor Cyan
}

function Write-Ok([string]$Message) {
    Write-Host $Message -ForegroundColor Green
}

function Write-Warn([string]$Message) {
    Write-Host $Message -ForegroundColor Yellow
}

function Write-Fail([string]$Message) {
    Write-Host "ERROR: $Message" -ForegroundColor Red
}

function Get-Sha256Hex([string]$FilePath) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($FilePath)
        try {
            $bytes = $sha.ComputeHash($stream)
            return ([System.BitConverter]::ToString($bytes) -replace "-", "")
        } finally {
            $stream.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
}

function Get-GradlePropertiesPath {
    $gradleHome = if (-not [string]::IsNullOrWhiteSpace($env:GRADLE_USER_HOME)) {
        $env:GRADLE_USER_HOME
    } elseif (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
        Join-Path $env:USERPROFILE ".gradle"
    } elseif (-not [string]::IsNullOrWhiteSpace($env:HOME)) {
        Join-Path $env:HOME ".gradle"
    } else {
        $null
    }
    if (-not $gradleHome) { return $null }
    return Join-Path $gradleHome "gradle.properties"
}

function Read-GradleProperty([string]$PropsPath, [string]$Name) {
    if (-not $PropsPath -or -not (Test-Path -LiteralPath $PropsPath -PathType Leaf)) {
        return $null
    }
    $pattern = '^\s*' + [regex]::Escape($Name) + '\s*=\s*(.*)$'
    foreach ($line in Get-Content -LiteralPath $PropsPath -Encoding UTF8) {
        if ($line -match '^\s*[#!]') { continue }
        if ($line -match $pattern) {
            $val = $Matches[1].Trim()
            if (-not [string]::IsNullOrWhiteSpace($val)) {
                return $val
            }
        }
    }
    return $null
}

function Get-SigningValue([string]$Name) {
    $envVal = [Environment]::GetEnvironmentVariable($Name)
    if (-not [string]::IsNullOrWhiteSpace($envVal)) {
        return $envVal
    }
    $propsPath = Get-GradlePropertiesPath
    return Read-GradleProperty -PropsPath $propsPath -Name $Name
}

function ConvertFrom-SecureStringPlain([Security.SecureString]$SecureValue) {
    if (-not $SecureValue -or $SecureValue.Length -eq 0) {
        return $null
    }
    $bstr = [IntPtr]::Zero
    try {
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
        if ($bstr -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }
    }
}

function Test-StrongPassword([string]$Password, [string]$Alias) {
    if ([string]::IsNullOrWhiteSpace($Password)) { return $false }
    if ($Password.Length -lt 8) { return $false }
    if (-not [string]::IsNullOrWhiteSpace($Alias) -and $Password.Equals($Alias, [StringComparison]::OrdinalIgnoreCase)) {
        return $false
    }
    return $true
}

function Test-ValidSdk([string]$Dir) {
    if ([string]::IsNullOrWhiteSpace($Dir) -or -not (Test-Path -LiteralPath $Dir)) {
        return $false
    }
    return (Test-Path -LiteralPath (Join-Path $Dir "platforms")) -or
        (Test-Path -LiteralPath (Join-Path $Dir "cmdline-tools\latest\bin\sdkmanager.bat"))
}

function Resolve-JdkHome {
    if (-not [string]::IsNullOrWhiteSpace($env:JAVA_HOME) -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME "bin\java.exe"))) {
        return $env:JAVA_HOME
    }

    $candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
        $candidates += @(
            "$env:USERPROFILE\.gradle\jdks\ms-jdk-17*",
            "$env:USERPROFILE\.gradle\jdks\*jdk-17*",
            "$env:USERPROFILE\.gradle\jdks\*"
        )
    }
    $candidates += @(
        "$env:ProgramFiles\Android\Android Studio\jbr",
        "$env:ProgramFiles\Eclipse Adoptium\jdk-17*",
        "$env:ProgramFiles\Microsoft\jdk-17*",
        "$env:ProgramFiles\Java\jdk-17*",
        "$env:ProgramFiles\Java\jdk-21*"
    )

    foreach ($pattern in $candidates) {
        $found = Get-Item -Path $pattern -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
        if ($found -and (Test-Path -LiteralPath (Join-Path $found.FullName "bin\java.exe"))) {
            return $found.FullName
        }
    }

    $javaCmd = Get-Command "java.exe" -ErrorAction SilentlyContinue
    if ($javaCmd -and $javaCmd.Source) {
        $binDir = Split-Path -Parent $javaCmd.Source
        $homeDir = Split-Path -Parent $binDir
        if (Test-Path -LiteralPath (Join-Path $homeDir "bin\keytool.exe")) {
            return $homeDir
        }
    }
    return $null
}

$TempFilesToClean = [System.Collections.Generic.List[string]]::new()
$AddedProcessEnvVars = [System.Collections.Generic.List[string]]::new()

try {
    Set-Location -LiteralPath $AndroidDir

    Write-Info "=========================================="
    Write-Info "   Coucou Android - APK Builder ($Variant)"
    Write-Info "=========================================="

    if ($Unsigned -and $Variant -eq "debug") {
        Write-Fail "-Unsigned applies only to release builds; debug builds always use the standard debug key."
        exit 1
    }
    if ($GenerateKeystore -and ($Unsigned -or $Variant -eq "debug")) {
        Write-Fail "-GenerateKeystore can only be used with a signed release build."
        exit 1
    }

    # 1. Detect / Configure Java (JDK 17+)
    $jdkHome = Resolve-JdkHome
    if (-not $jdkHome) {
        Write-Fail "JDK 17+ is required to build the Android APK."
        Write-Host "Install OpenJDK 17 (e.g. winget install Microsoft.OpenJDK.17) or set JAVA_HOME." -ForegroundColor Yellow
        exit 1
    }
    $env:JAVA_HOME = $jdkHome
    $env:PATH = "$jdkHome\bin;$env:PATH"
    $javaExe = Join-Path $jdkHome "bin\java.exe"
    $keytoolExe = Join-Path $jdkHome "bin\keytool.exe"
    Write-Ok "Using JDK at: $jdkHome"

    $tempVer = Join-Path ([IO.Path]::GetTempPath()) ("coucou_java_ver_{0}.txt" -f [guid]::NewGuid().ToString("N"))
    $TempFilesToClean.Add($tempVer)
    & cmd.exe /c "`"$javaExe`" -version 2> `"$tempVer`"" | Out-Null
    $firstVerLine = if (Test-Path -LiteralPath $tempVer) {
        (Get-Content -LiteralPath $tempVer -ErrorAction SilentlyContinue | Select-Object -First 1)
    } else {
        "JDK 17+"
    }
    Write-Host "Java version: $firstVerLine" -ForegroundColor Gray

    # 2. Enforce Release Signing Credentials Before Expensive SDK / Gradle Work
    $SigningReady = $false
    if ($Variant -eq "release") {
        $ksFile = Get-SigningValue "COUCOU_KEYSTORE_FILE"
        $ksPass = Get-SigningValue "COUCOU_KEYSTORE_PASSWORD"
        $ksAlias = Get-SigningValue "COUCOU_KEY_ALIAS"
        $keyPass = Get-SigningValue "COUCOU_KEY_PASSWORD"

        if ($GenerateKeystore) {
            if (-not (Test-Path -LiteralPath $keytoolExe -PathType Leaf)) {
                Write-Fail "keytool.exe not found under $jdkHome\bin."
                exit 1
            }
            if ([string]::IsNullOrWhiteSpace($ksFile)) {
                $userRoot = if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) { $env:USERPROFILE } else { $env:HOME }
                $ksFile = Join-Path $userRoot ".coucou\android-release.keystore"
            }
            if ([string]::IsNullOrWhiteSpace($ksAlias)) {
                $ksAlias = "coucou"
            }

            if (Test-Path -LiteralPath $ksFile -PathType Leaf) {
                Write-Warn "Keystore already exists at $ksFile; refusing to overwrite existing signing identity."
            } else {
                if ([string]::IsNullOrWhiteSpace($ksPass)) {
                    if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
                        $secStore = Read-Host "Enter new release keystore password (min 8 chars)" -AsSecureString
                        $secConfirm = Read-Host "Confirm release keystore password" -AsSecureString
                        $ksPass = ConvertFrom-SecureStringPlain $secStore
                        $ksConfirm = ConvertFrom-SecureStringPlain $secConfirm
                        if ($ksPass -cne $ksConfirm) {
                            Write-Fail "Keystore passwords did not match."
                            exit 1
                        }
                        $ksConfirm = $null
                    } else {
                        Write-Fail "COUCOU_KEYSTORE_PASSWORD is required when running -GenerateKeystore non-interactively."
                        exit 1
                    }
                }
                if (-not (Test-StrongPassword -Password $ksPass -Alias $ksAlias)) {
                    Write-Fail "Keystore password must be at least 8 characters and must not match the key alias."
                    exit 1
                }
                if ([string]::IsNullOrWhiteSpace($keyPass)) {
                    $keyPass = $ksPass
                }

                $ksParent = Split-Path -Parent $ksFile
                if ($ksParent -and -not (Test-Path -LiteralPath $ksParent)) {
                    New-Item -ItemType Directory -Path $ksParent -Force | Out-Null
                }

                $tmpStoreEnv = "COUCOU_TMP_KS_PASS_" + [guid]::NewGuid().ToString("N")
                $tmpKeyEnv = "COUCOU_TMP_KEY_PASS_" + [guid]::NewGuid().ToString("N")
                [Environment]::SetEnvironmentVariable($tmpStoreEnv, $ksPass, "Process")
                [Environment]::SetEnvironmentVariable($tmpKeyEnv, $keyPass, "Process")
                try {
                    Write-Info "Generating release signing keystore at: $ksFile (alias: $ksAlias)"
                    & $keytoolExe -genkeypair `
                        -keystore $ksFile `
                        -alias $ksAlias `
                        -keyalg RSA `
                        -keysize 2048 `
                        -validity 10000 `
                        "-storepass:env" $tmpStoreEnv `
                        "-keypass:env" $tmpKeyEnv `
                        -dname "CN=Coucou, OU=Coucou Mobile, O=Coucou"
                    if ($LASTEXITCODE -ne 0) {
                        Write-Fail "keytool failed with exit code $LASTEXITCODE."
                        exit $LASTEXITCODE
                    }
                    Write-Ok "Release keystore generated at: $ksFile"
                } finally {
                    [Environment]::SetEnvironmentVariable($tmpStoreEnv, $null, "Process")
                    [Environment]::SetEnvironmentVariable($tmpKeyEnv, $null, "Process")
                }
            }
        }

        if ($Unsigned) {
            if ($ksFile -or $ksPass -or $ksAlias) {
                Write-Warn "-Unsigned requested; ignoring signing properties and producing an unsigned release APK."
                [Environment]::SetEnvironmentVariable("COUCOU_KEYSTORE_FILE", $null, "Process")
                [Environment]::SetEnvironmentVariable("COUCOU_KEYSTORE_PASSWORD", $null, "Process")
                [Environment]::SetEnvironmentVariable("COUCOU_KEY_ALIAS", $null, "Process")
                [Environment]::SetEnvironmentVariable("COUCOU_KEY_PASSWORD", $null, "Process")
            } else {
                Write-Warn "Building UNSIGNED release APK (cannot be installed on devices until signed with apksigner)."
            }
        } else {
            $missing = [System.Collections.Generic.List[string]]::new()
            if ([string]::IsNullOrWhiteSpace($ksFile)) { $missing.Add("COUCOU_KEYSTORE_FILE") }
            if ([string]::IsNullOrWhiteSpace($ksPass)) { $missing.Add("COUCOU_KEYSTORE_PASSWORD") }
            if ([string]::IsNullOrWhiteSpace($ksAlias)) { $missing.Add("COUCOU_KEY_ALIAS") }

            if ($missing.Count -gt 0) {
                Write-Fail "Release signing configuration is incomplete. Missing: $($missing -join ', ')"
                Write-Host "Configure these values via environment variables or ~/.gradle/gradle.properties:" -ForegroundColor Yellow
                Write-Host "  COUCOU_KEYSTORE_FILE=/path/to/release.jks" -ForegroundColor White
                Write-Host "  COUCOU_KEYSTORE_PASSWORD=<keystore-password>" -ForegroundColor White
                Write-Host "  COUCOU_KEY_ALIAS=<key-alias>" -ForegroundColor White
                Write-Host "  COUCOU_KEY_PASSWORD=<key-password> (optional if same as keystore password)" -ForegroundColor White
                Write-Host "Or run a debug build (-Variant debug) or an explicit unsigned release (-Unsigned)." -ForegroundColor Yellow
                exit 1
            }

            if (-not (Test-Path -LiteralPath $ksFile -PathType Leaf)) {
                Write-Fail "COUCOU_KEYSTORE_FILE points to a missing file: $ksFile"
                exit 1
            }

            if ([string]::IsNullOrWhiteSpace($keyPass)) {
                $keyPass = $ksPass
            }

            foreach ($pair in @(
                @("COUCOU_KEYSTORE_FILE", $ksFile),
                @("COUCOU_KEYSTORE_PASSWORD", $ksPass),
                @("COUCOU_KEY_ALIAS", $ksAlias),
                @("COUCOU_KEY_PASSWORD", $keyPass)
            )) {
                if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($pair[0]))) {
                    [Environment]::SetEnvironmentVariable($pair[0], $pair[1], "Process")
                    $AddedProcessEnvVars.Add($pair[0])
                }
            }
            $SigningReady = $true
            Write-Ok "Verified release signing configuration (keystore: $ksFile, alias: $ksAlias)."
        }
    } else {
        Write-Info "Building debug variant using standard Android debug signing."
    }

    # 3. Detect or Auto-Provision Android SDK
    $SdkFound = $null
    if (Test-ValidSdk $env:ANDROID_HOME) {
        $SdkFound = $env:ANDROID_HOME
    } elseif (Test-ValidSdk $env:ANDROID_SDK_ROOT) {
        $SdkFound = $env:ANDROID_SDK_ROOT
    }

    if (-not $SdkFound) {
        $PotentialPaths = @()
        if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
            $PotentialPaths += (Join-Path $env:LOCALAPPDATA "Android\Sdk")
        }
        if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
            $PotentialPaths += (Join-Path $env:ProgramFiles "Android\android-sdk")
        }
        $PotentialPaths += @("C:\Android\sdk", (Join-Path $AndroidDir ".sdk"))
        foreach ($path in $PotentialPaths) {
            if (Test-ValidSdk $path) {
                $SdkFound = $path
                break
            }
        }
    }

    if (-not $SdkFound) {
        if ($SkipSdkProvision) {
            Write-Fail "Android SDK not found and -SkipSdkProvision was specified."
            exit 1
        }
        $SdkTargetDir = Join-Path $AndroidDir ".sdk"
        Write-Warn "Android SDK not found. Provisioning local Android SDK at: $SdkTargetDir"
        if (Test-Path -LiteralPath $SdkTargetDir) {
            Remove-Item -LiteralPath $SdkTargetDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        New-Item -ItemType Directory -Path $SdkTargetDir -Force | Out-Null

        $CmdlineZipUrl = "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"
        $ZipPath = Join-Path $SdkTargetDir "cmdline-tools.zip"
        $ExtractTemp = Join-Path $SdkTargetDir "cmdline_temp"
        $TempFilesToClean.Add($ZipPath)

        Write-Info "Downloading Google Android Command Line Tools (~130 MB)..."
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $CmdlineZipUrl -OutFile $ZipPath -UseBasicParsing -ErrorAction Stop

        if (-not (Test-Path -LiteralPath $ZipPath) -or (Get-Item -LiteralPath $ZipPath).Length -lt 1000) {
            Write-Fail "Downloaded Android Command Line Tools archive is invalid or incomplete."
            exit 1
        }

        Write-Info "Extracting Command Line Tools..."
        if (Test-Path -LiteralPath $ExtractTemp) { Remove-Item -LiteralPath $ExtractTemp -Recurse -Force }
        New-Item -ItemType Directory -Path $ExtractTemp -Force | Out-Null

        $extracted = $false
        if (Get-Command "tar.exe" -ErrorAction SilentlyContinue) {
            & tar.exe -xf $ZipPath -C $ExtractTemp 2>&1 | Out-Null
            if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath (Join-Path $ExtractTemp "cmdline-tools"))) {
                $extracted = $true
            }
        }
        if (-not $extracted) {
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [IO.Compression.ZipFile]::ExtractToDirectory($ZipPath, $ExtractTemp)
            if (Test-Path -LiteralPath (Join-Path $ExtractTemp "cmdline-tools")) {
                $extracted = $true
            }
        }
        if (-not $extracted) {
            Write-Fail "Could not extract Android Command Line Tools archive."
            exit 1
        }

        $LatestDir = Join-Path $SdkTargetDir "cmdline-tools\latest"
        $ParentDir = Split-Path -Parent $LatestDir
        if (-not (Test-Path -LiteralPath $ParentDir)) {
            New-Item -ItemType Directory -Path $ParentDir -Force | Out-Null
        }
        if (Test-Path -LiteralPath $LatestDir) { Remove-Item -LiteralPath $LatestDir -Recurse -Force }
        Move-Item -Path (Join-Path $ExtractTemp "cmdline-tools") -Destination $LatestDir -Force
        Remove-Item -LiteralPath $ExtractTemp -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue
        $SdkFound = $SdkTargetDir
        Write-Ok "Command Line Tools unpacked successfully."
    }

    $env:ANDROID_HOME = $SdkFound
    $env:ANDROID_SDK_ROOT = $SdkFound

    # Ensure required SDK components are present when provisioning
    $SdkManagerBat = Join-Path $SdkFound "cmdline-tools\latest\bin\sdkmanager.bat"
    if (-not (Test-Path -LiteralPath $SdkManagerBat -PathType Leaf)) {
        $FoundManager = Get-ChildItem -Path $SdkFound -Filter "sdkmanager.bat" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($FoundManager) { $SdkManagerBat = $FoundManager.FullName }
    }

    $HasPlatform35 = Test-Path -LiteralPath (Join-Path $SdkFound "platforms\android-35")
    $HasBuildTools34 = Test-Path -LiteralPath (Join-Path $SdkFound "build-tools\34.0.0")
    if ((-not $HasPlatform35 -or -not $HasBuildTools34) -and -not $SkipSdkProvision) {
        if (-not (Test-Path -LiteralPath $SdkManagerBat -PathType Leaf)) {
            Write-Fail "Missing Android Platform 35 / Build-Tools 34.0.0 and sdkmanager.bat was not found in $SdkFound."
            exit 1
        }
        $LicensesDir = Join-Path $SdkFound "licenses"
        if (-not (Test-Path -LiteralPath $LicensesDir)) {
            New-Item -ItemType Directory -Path $LicensesDir -Force | Out-Null
        }
        $KnownLicenses = @{
            "android-sdk-license" = @(
                "8933bad161af4178b1185d1a37fbf41ea5269c55",
                "d56f5187479451eabf01fb78af6dfcb131a6481e",
                "24333f8a6351dd792de57de7861e804d82641afc"
            )
            "android-sdk-preview-license" = @("84831b9409646a226e73ac49875ff9e123814e4e")
        }
        foreach ($licFile in $KnownLicenses.Keys) {
            $licPath = Join-Path $LicensesDir $licFile
            if (-not (Test-Path -LiteralPath $licPath)) {
                $content = ($KnownLicenses[$licFile] -join "`n") + "`n"
                Set-Content -LiteralPath $licPath -Value $content -NoNewline -Encoding ASCII
            }
        }
        Write-Warn "Installing Android SDK Platform 35 & Build-Tools 34.0.0..."
        & $SdkManagerBat --sdk_root="$SdkFound" "platforms;android-35" "build-tools;34.0.0"
        if ($LASTEXITCODE -ne 0) {
            Write-Fail "sdkmanager failed with exit code $LASTEXITCODE."
            exit $LASTEXITCODE
        }
    }

    # Only write local.properties if missing or pointing to a non-existent directory
    $localPropsPath = Join-Path $AndroidDir "local.properties"
    $needsLocalProps = $true
    if (Test-Path -LiteralPath $localPropsPath -PathType Leaf) {
        $existingSdk = Read-GradleProperty -PropsPath $localPropsPath -Name "sdk.dir"
        if ($existingSdk -and (Test-Path -LiteralPath $existingSdk)) {
            $needsLocalProps = $false
        }
    }
    if ($needsLocalProps) {
        $normSdk = $SdkFound.Replace("\", "/")
        Set-Content -LiteralPath $localPropsPath -Value "sdk.dir=$normSdk" -Encoding ASCII
    }
    Write-Ok "Configured Android SDK at: $SdkFound"

    # 4. Validate localized string resources
    $nodeCmd = Get-Command "node" -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        Write-Fail "Node.js is required to validate Android string resources (scripts/gen-strings.mjs)."
        exit 1
    }
    $genStringsScript = Join-Path $ScriptDir "gen-strings.mjs"
    Write-Host "Validating Android localized string resources..." -ForegroundColor Gray
    & node $genStringsScript --check
    if ($LASTEXITCODE -ne 0) {
        if ($SyncStrings) {
            Write-Warn "Regenerating Android string resources..."
            & node $genStringsScript
            if ($LASTEXITCODE -ne 0) {
                Write-Fail "gen-strings.mjs failed with exit code $LASTEXITCODE."
                exit $LASTEXITCODE
            }
        } else {
            Write-Fail "Android string resources are out of sync. Run 'node scripts/gen-strings.mjs' or pass -SyncStrings."
            exit $LASTEXITCODE
        }
    }

    # 5. Execute Gradle Build (clear stale APKs first so failed or mixed builds never pass off old artifacts)
    $ApkDir = if ($Variant -eq "debug") {
        Join-Path $AndroidDir "app\build\outputs\apk\debug"
    } else {
        Join-Path $AndroidDir "app\build\outputs\apk\release"
    }
    $ExpectedApkName = if ($Variant -eq "debug") {
        "app-debug.apk"
    } elseif ($SigningReady) {
        "app-release.apk"
    } else {
        "app-release-unsigned.apk"
    }
    $ExpectedApk = Join-Path $ApkDir $ExpectedApkName
    if (Test-Path -LiteralPath $ApkDir -PathType Container) {
        Get-ChildItem -LiteralPath $ApkDir -Filter "*.apk" -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
    }

    $gradleTask = if ($Variant -eq "debug") { "assembleDebug" } else { "assembleRelease" }
    $gradleArgs = @($gradleTask, "--no-daemon", "--console=plain")
    if ($Variant -eq "release" -and $Unsigned) {
        $gradleArgs += @(
            "-PCOUCOU_KEYSTORE_FILE=",
            "-PCOUCOU_KEYSTORE_PASSWORD=",
            "-PCOUCOU_KEY_ALIAS=",
            "-PCOUCOU_KEY_PASSWORD="
        )
    }
    Write-Info "Running Gradle $gradleTask..."
    & (Join-Path $AndroidDir "gradlew.bat") @gradleArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Fail "Gradle $gradleTask failed with exit code $LASTEXITCODE."
        exit $LASTEXITCODE
    }

    # 6. Locate & Verify Expected APK

    if (-not (Test-Path -LiteralPath $ExpectedApk -PathType Leaf)) {
        Write-Fail "Build finished, but expected APK was not produced at: $ExpectedApk"
        exit 1
    }

    $apkItem = Get-Item -LiteralPath $ExpectedApk
    $hashStr = Get-Sha256Hex -FilePath $apkItem.FullName
    $sizeMb = [math]::Round($apkItem.Length / 1MB, 2)

    Write-Host ""
    Write-Ok "=========================================="
    Write-Ok "   ANDROID APK BUILT SUCCESSFULLY!        "
    Write-Ok "=========================================="
    Write-Host "Variant:   $Variant" -ForegroundColor White
    Write-Host "Signed:    $(if ($Variant -eq 'debug') { 'debug-key' } elseif ($SigningReady) { 'release-keystore' } else { 'unsigned' })" -ForegroundColor White
    Write-Host "File:      $($apkItem.Name)" -ForegroundColor White
    Write-Host "Path:      $($apkItem.FullName)" -ForegroundColor White
    Write-Host "Size:      $sizeMb MB ($($apkItem.Length) bytes)" -ForegroundColor White
    Write-Host "SHA-256:   $hashStr" -ForegroundColor White

    if ($Variant -eq "release" -and -not $SigningReady) {
        Write-Warn "Unsigned APK cannot be installed on Android until aligned and signed with apksigner."
    } else {
        $adbExe = Join-Path $SdkFound "platform-tools\adb.exe"
        if (-not (Test-Path -LiteralPath $adbExe -PathType Leaf)) { $adbExe = "adb" }
        Write-Host ""
        Write-Host "To install on a connected device via ADB:" -ForegroundColor Gray
        Write-Host "    & `"$adbExe`" install -r `"$($apkItem.FullName)`"" -ForegroundColor Cyan
        Write-Host "Or run: scripts\install-apk.bat -Variant $Variant" -ForegroundColor Cyan
    }
} finally {
    foreach ($varName in $AddedProcessEnvVars) {
        [Environment]::SetEnvironmentVariable($varName, $null, "Process")
    }
    foreach ($tmp in $TempFilesToClean) {
        if (Test-Path -LiteralPath $tmp) {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        }
    }
    Set-Location -LiteralPath $OrigLocation
}
