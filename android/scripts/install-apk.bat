@echo off
setlocal
cd /d "%~dp0\.."
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-apk.ps1" %*
exit /b %ERRORLEVEL%
