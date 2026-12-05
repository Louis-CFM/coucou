$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BuildScript = Join-Path $ScriptDir "build-apk.ps1"
$InstallScript = Join-Path $ScriptDir "install-apk.ps1"

function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) {
        throw "ASSERTION FAILED: $Message"
    }
}

Write-Host "1. Verifying PowerShell AST syntax..." -ForegroundColor Cyan
foreach ($file in @($BuildScript, $InstallScript)) {
    $tokens = $null
    $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)
    Assert-True ($errors.Count -eq 0) "Syntax errors in ${file}: $($errors | Out-String)"
}

Write-Host "2. Scanning android/scripts for hardcoded passwords or fallback secrets..." -ForegroundColor Cyan
$legacyDefault = "coucou" + "123"
foreach ($item in Get-ChildItem -LiteralPath $ScriptDir -File) {
    if ($item.Name -eq "test-build-apk.ps1") { continue }
    $content = Get-Content -LiteralPath $item.FullName -Raw
    Assert-True (-not $content.Contains($legacyDefault)) "Forbidden hardcoded password found in $($item.Name)"
    Assert-True ($content -notmatch '(?i)(-storepass|-keypass)\s+["''][^"'']+["'']') "Hardcoded keytool password literal found in $($item.Name)"
    Assert-True ($content -notmatch '(?i)\$env:COUCOU_KEY(?:STORE)?_PASSWORD\s*=\s*["''][^"''\r\n]+["'']') "Hardcoded signing env password found in $($item.Name)"
}

function Invoke-IsolatedPs([string]$FilePath, [string[]]$ScriptArgs, [hashtable]$EnvOverrides) {
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = (Get-Process -Id $PID).Path
    $argList = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $FilePath) + $ScriptArgs
    $psi.Arguments = ($argList | ForEach-Object {
        if ($_ -match '\s|"') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
    }) -join " "
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    foreach ($k in $EnvOverrides.Keys) {
        if ($null -eq $EnvOverrides[$k]) {
            [void]$psi.Environment.Remove($k)
        } else {
            $psi.Environment[$k] = [string]$EnvOverrides[$k]
        }
    }
    $p = [System.Diagnostics.Process]::Start($psi)
    $p.StandardInput.Close()
    $stdout = $p.StandardOutput.ReadToEnd()
    $stderr = $p.StandardError.ReadToEnd()
    $p.WaitForExit()
    return [PSCustomObject]@{
        ExitCode = $p.ExitCode
        Output = ($stdout + "`n" + $stderr)
    }
}

$TempHome = Join-Path ([IO.Path]::GetTempPath()) ("coucou-apk-script-test-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempHome -Force | Out-Null

try {
    $cleanEnv = @{
        "USERPROFILE" = $TempHome
        "HOME" = $TempHome
        "GRADLE_USER_HOME" = (Join-Path $TempHome ".gradle")
        "COUCOU_KEYSTORE_FILE" = $null
        "COUCOU_KEYSTORE_PASSWORD" = $null
        "COUCOU_KEY_ALIAS" = $null
        "COUCOU_KEY_PASSWORD" = $null
    }

    Write-Host "3. Verifying release build fails safely when signing credentials are missing..." -ForegroundColor Cyan
    $resMissing = Invoke-IsolatedPs -FilePath $BuildScript -ScriptArgs @("-SkipSdkProvision") -EnvOverrides $cleanEnv
    Assert-True ($resMissing.ExitCode -ne 0) "Expected non-zero exit for missing credentials, got $($resMissing.ExitCode)`n$($resMissing.Output)"
    Assert-True ($resMissing.Output -match "COUCOU_KEYSTORE_FILE") "Error should name missing COUCOU_KEYSTORE_FILE"
    Assert-True ($resMissing.Output -match "COUCOU_KEYSTORE_PASSWORD") "Error should name missing COUCOU_KEYSTORE_PASSWORD"
    Assert-True ($resMissing.Output -match "COUCOU_KEY_ALIAS") "Error should name missing COUCOU_KEY_ALIAS"
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $TempHome ".coucou\android-release.keystore"))) "Must not auto-generate a silent keystore when not requested"

    Write-Host "4. Verifying -GenerateKeystore fails safely non-interactively without password..." -ForegroundColor Cyan
    $resGenNoPass = Invoke-IsolatedPs -FilePath $BuildScript -ScriptArgs @("-GenerateKeystore", "-SkipSdkProvision") -EnvOverrides $cleanEnv
    Assert-True ($resGenNoPass.ExitCode -ne 0) "Expected non-zero exit when -GenerateKeystore has no password"

    Write-Host "5. Verifying -GenerateKeystore rejects weak/short passwords..." -ForegroundColor Cyan
    $weakEnv = $cleanEnv.Clone()
    $weakEnv["COUCOU_KEYSTORE_PASSWORD"] = "short"
    $resWeak = Invoke-IsolatedPs -FilePath $BuildScript -ScriptArgs @("-GenerateKeystore", "-SkipSdkProvision") -EnvOverrides $weakEnv
    Assert-True ($resWeak.ExitCode -ne 0) "Expected non-zero exit for weak keystore password"
    Assert-True ($resWeak.Output -match "at least 8 characters") "Expected actionable password length error. Output:`n$($resWeak.Output)"

    Write-Host "6. Verifying conflicting flags (-Unsigned -Variant debug) fail safely..." -ForegroundColor Cyan
    $resFlag = Invoke-IsolatedPs -FilePath $BuildScript -ScriptArgs @("-Variant", "debug", "-Unsigned", "-SkipSdkProvision") -EnvOverrides $cleanEnv
    Assert-True ($resFlag.ExitCode -ne 0) "Expected non-zero exit for -Unsigned with -Variant debug"

    Write-Host "7. Verifying install-apk.ps1 fails safely when APK is missing..." -ForegroundColor Cyan
    $resInstall = Invoke-IsolatedPs -FilePath $InstallScript -ScriptArgs @("-Variant", "release") -EnvOverrides $cleanEnv
    Assert-True ($resInstall.ExitCode -ne 0) "Expected non-zero exit when release APK is absent"

    Write-Host "All Android build/install script security & validation tests PASSED." -ForegroundColor Green
} finally {
    if (Test-Path -LiteralPath $TempHome) {
        Remove-Item -LiteralPath $TempHome -Recurse -Force -ErrorAction SilentlyContinue
    }
}
