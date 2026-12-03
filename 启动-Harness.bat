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
REM Web launch: let the server open the browser itself via web-app handoff,
REM which uses the auth-bearing entry URL (?token=...). Bare / returns 401
REM unauthorized, so the bat must never open %URL% directly.
set "DSH_SERVE_OPEN_BROWSER=1"

REM ---- check node ----
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install from https://nodejs.org
    pause
    exit /b 1
)

REM ---- if the port is already listening, open the URL saved by the
REM      running server (serve-harness.mjs writes it on every start). ----
netstat -ano | findstr LISTENING | findstr /c:":%PORT% " >nul 2>nul
if not errorlevel 1 (
    echo [hint] Harness already running, opening browser with saved auth URL...
    call :open_saved_url
    exit /b 0
)

echo ==============================================
echo   DeepSeek Harness starting...
echo   URL: %URL%
echo   Press Ctrl+C to stop the server.
echo ==============================================

REM ---- fixed entry: shared with the OrcaMind shell; source/npm detection
REM      and dependency bootstrap all live in serve-harness.mjs ----
node "serve-harness.mjs" --port %PORT%
pause
exit /b 0

REM ---- open the auth URL recorded by the running server ----
:open_saved_url
set "STATE=%TEMP%\orcamind-web-url-%PORT%.txt"
if exist "%STATE%" (
    set /p "SAVED_URL=" < "%STATE%"
)
if defined SAVED_URL (
    start "" "%SAVED_URL%"
) else (
    echo [warn] No saved auth URL found; opening the browser so the server can
    echo        hand it a login URL. If you see "unauthorized", retry once.
    start "" "%URL%"
)
exit /b 0
