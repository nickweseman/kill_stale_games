@echo off
setlocal

rem Thin Task Scheduler shim for Kill Stale Games (Phase 2).
rem Locates node.exe (preferring PATH, falling back to default Windows install)
rem and delegates to src\cli.mjs without blocking on a 60-second timeout.

set "NODE_EXE="
for /f "delims=" %%I in ('where node.exe 2^>nul') do (
    if not defined NODE_EXE set "NODE_EXE=%%I"
)
if not defined NODE_EXE (
    if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
)
if not defined NODE_EXE (
    echo ERROR: Could not find node.exe on PATH or at C:\Program Files\nodejs\node.exe 1>&2
    exit /b 1
)

"%NODE_EXE%" "%~dp0src\cli.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %EXIT_CODE%
