@echo off
REM ============================================================
REM  restart DeepSeek Harness - stop the service on port 3080 and
REM  start it again. Launch logic is inlined here instead of calling
REM  the other bat by its Chinese filename, so this file stays pure
REM  ASCII with no codepage dependency.
REM ============================================================
REM ---- use bundled Node.js/npm/pnpm from Dependency ----
set "PATH=%~dp0Dependency\nodejs;%PATH%"
setlocal
title DeepSeek Harness - Restart
cd /d "%~dp0"

set "URL=http://127.0.0.1:3080"
set "PORT=3080"

echo ==============================================
echo   DeepSeek Harness restarting...
echo ==============================================

REM ---- when the OrcaMind shell hosts the service it manages its own
REM      restart; killing the service here would fight the shell over
REM      the port, so refuse and let the user restart via the shell ----
tasklist | findstr /i "OrcaMind.exe" >nul 2>nul
if not errorlevel 1 (
    echo [hint] OrcaMind shell is running. Exit the shell and reopen it -
    echo        the shell restarts the service itself. This script will
    echo        not kill anything to avoid fighting over the port.
    pause
    exit /b 0
)

REM ---- step 1: stop any harness process listening on the port ----
netstat -ano | findstr LISTENING | findstr /c:":%PORT% " >nul 2>nul
if errorlevel 1 (
    echo [hint] No running Harness detected on port %PORT%, starting it.
    goto relaunch
)

echo [hint] Stopping Harness...
for /f "tokens=5" %%P in ('netstat -ano ^| findstr LISTENING ^| findstr /c:":%PORT% "') do (
    echo   Killed PID=%%P
    taskkill /f /t /pid %%P >nul 2>nul
)

REM ---- step 2: wait for the port to be released - up to 10 seconds ----
set /a WAIT=0
:wait_port
netstat -ano | findstr LISTENING | findstr /c:":%PORT% " >nul 2>nul
if errorlevel 1 goto relaunch
set /a WAIT+=1
if %WAIT% geq 10 (
    echo [ERROR] Port %PORT% is still in use. Check manually and retry.
    pause
    exit /b 1
)
timeout /t 1 /nobreak >nul
goto wait_port

:relaunch
REM ---- step 3: launch again - inlined from the start script ----
REM ---- if something is listening again, just open the browser ----
netstat -ano | findstr LISTENING | findstr /c:":%PORT% " >nul 2>nul
if not errorlevel 1 (
    echo [hint] Harness is already listening on port %PORT%, opening browser...
    start "" "%URL%"
    exit /b 0
)

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install from https://nodejs.org
    pause
    exit /b 1
)

echo   URL: %URL%
echo   Press Ctrl+C to stop the server.

REM ---- auto-open browser after 3 seconds ----
start "" /b powershell -NoProfile -Command "Start-Sleep -Seconds 3; Start-Process '%URL%'"

REM ---- fixed entry: shared with the OrcaMind shell; source/npm detection
REM      and dependency bootstrap all live in serve-harness.mjs ----
node "serve-harness.mjs" --port %PORT%
pause
