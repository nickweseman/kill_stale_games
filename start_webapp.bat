@echo off
setlocal

rem Launches the Kill Stale Games local webapp.

set "NODE_EXE="
for /f "delims=" %%I in ('where node.exe 2^>nul') do (
    if not defined NODE_EXE set "NODE_EXE=%%I"
)
if not defined NODE_EXE (
    if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
)
if not defined NODE_EXE (
    if not exist "%~dp0kill_processes_logs" mkdir "%~dp0kill_processes_logs" >nul 2>&1
    echo [%DATE% %TIME%] [ERROR] Could not find node.exe on PATH or at C:\Program Files\nodejs\node.exe>>"%~dp0kill_processes_logs\webapp.log"
    echo ERROR: Could not find node.exe on PATH or at C:\Program Files\nodejs\node.exe 1>&2
    if "%~1"=="" pause
    exit /b 1
)

if "%~1"=="" (
    "%NODE_EXE%" "%~dp0src\server.mjs" --restart
) else (
    "%NODE_EXE%" "%~dp0src\server.mjs" %*
)
set "EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %EXIT_CODE%
