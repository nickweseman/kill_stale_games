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
    echo ERROR: Could not find node.exe on PATH or at C:\Program Files\nodejs\node.exe 1>&2
    pause
    exit /b 1
)

if "%~1"=="" (
    "%NODE_EXE%" "%~dp0src\server.mjs" --restart
) else (
    "%NODE_EXE%" "%~dp0src\server.mjs" %*
)
endlocal
