@echo off
REM ============================================================
REM  start OrcaMind desktop shell in source dev mode
REM  Pure ASCII on purpose: no chcp, no codepage dependency, and
REM  safe to edit with any editor or tool regardless of encoding.
REM ============================================================
REM ---- use bundled Node.js/npm/pnpm from Dependency ----
set "PATH=%~dp0Dependency\nodejs;%PATH%"
title OrcaMind dev
cd /d "%~dp0"

echo ========================================================
echo   OrcaMind desktop - source dev mode
echo   Runs straight from the desktop source tree, so code
echo   changes take effect immediately. Right-click the main
echo   window for DevTools - Inspect Element and live console.
echo ========================================================

REM ---- check dev dependencies ----
if not exist "desktop\node_modules\electron\dist\electron.exe" (
    echo [hint] Desktop dev dependencies missing. First run will
    echo        install them automatically...
    cd desktop
    set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
    call npm install --no-audit --no-fund
    cd ..
    REM npm can exit with negative errno codes that the classic
    REM "if errorlevel 1" guard silently misses - verify the artifact.
    if not exist "desktop\node_modules\electron\dist\electron.exe" (
        echo [ERROR] Dependency bootstrap failed. Check the npm output
        echo         above, fix the cause, then retry.
        pause
        exit /b 1
    )
)

echo [hint] Launching OrcaMind in source mode...
"desktop\node_modules\electron\dist\electron.exe" "desktop"
