[CmdletBinding()]
param(
    [ValidateSet("release", "debug")]
    [string]$Variant = "release"
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AndroidDir = Split-Path -Parent $ScriptDir

function Resolve-Adb {
    $candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($env:ANDROID_HOME)) {
        $candidates += (Join-Path $env:ANDROID_HOME "platform-tools\adb.exe")
    }
    if (-not [string]::IsNullOrWhiteSpace($env:ANDROID_SDK_ROOT)) {
        $candidates += (Join-Path $env:ANDROID_SDK_ROOT "platform-tools\adb.exe")
    }
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $candidates += (Join-Path $env:LOCALAPPDATA "Android\Sdk\platform-tools\adb.exe")
    }
    $candidates += (Join-Path $AndroidDir ".sdk\platform-tools\adb.exe")

    foreach ($p in $candidates) {
        if (Test-Path -LiteralPath $p -PathType Leaf) {
            return $p
        }
    }
    $adbCmd = Get-Command "adb.exe" -ErrorAction SilentlyContinue
    if ($adbCmd) { return $adbCmd.Source }
    return $null
}

$ApkPath = if ($Variant -eq "debug") {
    Join-Path $AndroidDir "app\build\outputs\apk\debug\app-debug.apk"
} else {
    Join-Path $AndroidDir "app\build\outputs\apk\release\app-release.apk"
}

if (-not (Test-Path -LiteralPath $ApkPath -PathType Leaf)) {
    Write-Host "ERROR: $Variant APK not found at $ApkPath" -ForegroundColor Red
    Write-Host "Build it first with: scripts\build-apk.bat -Variant $Variant" -ForegroundColor Yellow
    exit 1
}

$AdbExe = Resolve-Adb
if (-not $AdbExe) {
    Write-Host "ERROR: adb.exe not found. Ensure Android SDK platform-tools are installed or in PATH." -ForegroundColor Red
    exit 1
}

Write-Host "Checking connected Android devices..." -ForegroundColor Cyan
& $AdbExe devices
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: adb devices failed with exit code $LASTEXITCODE." -ForegroundColor Red
    exit $LASTEXITCODE
}

Write-Host "`nInstalling Coucou $Variant APK ($ApkPath)..." -ForegroundColor Cyan
& $AdbExe install -r $ApkPath
if ($LASTEXITCODE -ne 0) {
    Write-Host "`nERROR: Installation failed (exit $LASTEXITCODE). Ensure USB debugging is enabled and authorized." -ForegroundColor Red
    exit $LASTEXITCODE
}

Write-Host "`nCoucou $Variant APK installed successfully!" -ForegroundColor Green
