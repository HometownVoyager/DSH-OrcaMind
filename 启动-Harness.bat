@echo off
REM ============================================================
REM  start DeepSeek Harness web server on port 3080
REM  Pure ASCII on purpose: no chcp, no codepage dependency, and
REM  safe to edit with any editor or tool regardless of encoding.
REM ============================================================
REM ---- use bundled Node.js/npm/pnpm from Dependency ----
set "PATH=%~dp0Dependency\nodejs;%PATH%"
setlocal
title DeepSeek Harness
cd /d "%~dp0"

set "URL=http://127.0.0.1:3080"
set "PORT=3080"

REM ---- check node ----
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install from https://nodejs.org
    pause
    exit /b 1
)

REM ---- if the port is already listening, just open the browser ----
netstat -ano | findstr LISTENING | findstr /c:":%PORT% " >nul 2>nul
if not errorlevel 1 (
    echo [hint] Harness already running, opening browser...
    start "" "%URL%"
    exit /b 0
)

echo ==============================================
echo   DeepSeek Harness starting...
echo   URL: %URL%
echo   Press Ctrl+C to stop the server.
echo ==============================================

REM ---- auto-open browser after 3 seconds ----
start "" /b powershell -NoProfile -Command "Start-Sleep -Seconds 3; Start-Process '%URL%'"

REM ---- fixed entry: shared with the OrcaMind shell; source/npm detection
REM      and dependency bootstrap all live in serve-harness.mjs ----
node "serve-harness.mjs" --port %PORT%
pause
