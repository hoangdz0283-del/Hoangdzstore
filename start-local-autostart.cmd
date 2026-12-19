@echo off
setlocal
set "SCRIPT=%~dp0start-local.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -AutoStart
if errorlevel 1 (
    echo.
    echo FraudGuard autostart failed. Check the local logs under:
    echo D:\Lockeyhdz\fraudguard-ai\.tools\logs
    pause
    exit /b 1
)
exit /b 0
