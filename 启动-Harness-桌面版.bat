@echo off
REM ============================================================
REM  start OrcaMind desktop shell
REM  Pure ASCII on purpose: no chcp, no codepage dependency, and
REM  safe to edit with any editor or tool regardless of encoding.
REM ============================================================
REM ---- use bundled Node.js/npm/pnpm from Dependency ----
set "PATH=%~dp0Dependency\nodejs;%PATH%"
title OrcaMind
cd /d "%~dp0"

REM ---- prefer the packaged portable build - unversioned filename ----
set "EXE=desktop\dist\OrcaMind.exe"
if exist "%EXE%" (
    start "" "%EXE%"
    exit /b 0
)
REM ---- fall back to older versioned artifacts ----
set "EXE=desktop\dist\OrcaMind-1.0.0.exe"
if exist "%EXE%" (
    start "" "%EXE%"
    exit /b 0
)

REM ---- dev mode - not packaged yet: bootstrap Electron on first run ----
if not exist "desktop\node_modules\electron\dist\electron.exe" (
    echo [hint] Dev dependencies missing. First run will install them
    echo        automatically - falls back to the npmmirror mirror when
    echo        GitHub is unreachable...
    cd desktop
    set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
    call npm install --no-audit --no-fund
    cd ..
    REM npm can exit with negative errno codes that the classic
    REM "if errorlevel 1" guard silently misses - verify the artifact.
    if not exist "desktop\node_modules\electron\dist\electron.exe" (
        echo [ERROR] Electron bootstrap failed. Check the npm output above.
        echo         Fix the cause, then retry, or run npm install manually
        echo         inside the desktop folder.
        pause
        exit /b 1
    )
)
start "" "desktop\node_modules\electron\dist\electron.exe" "desktop"
