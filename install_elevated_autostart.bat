@echo off
setlocal

rem One-time UAC setup: replaces the non-elevated Startup folder shortcut with an
rem elevated Windows Task Scheduler logon task ("KillStaleGamesWebapp") so the
rem local webapp starts hidden as Administrator at every Windows login with no
rem UAC prompts — enabling cross-session NickRemote owner lookup and Force Kill.

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Requesting Administrator approval to register elevated logon task...
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process cmd.exe -Verb RunAs -Wait -ArgumentList '/c','\"\"%~f0\" --elevated\"'"
    exit /b %errorlevel%
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop'; " ^
  "$dir = '%SCRIPT_DIR%'; " ^
  "$vbs = Join-Path $dir 'start_webapp_hidden.vbs'; " ^
  "$shortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\Kill Stale Games Webapp.lnk'; " ^
  "if (Test-Path $shortcut) { Remove-Item $shortcut -Force; Write-Host 'Removed non-elevated Startup folder shortcut.' }; " ^
  "$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('\"' + $vbs + '\"') -WorkingDirectory $dir; " ^
  "$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME; " ^
  "$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest; " ^
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances StopExisting; " ^
  "Register-ScheduledTask -TaskName 'KillStaleGamesWebapp' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null; " ^
  "Write-Host 'Registered elevated logon task: KillStaleGamesWebapp'; " ^
  "Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Where-Object { $_.CommandLine -like '*kill_processes*src\server.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; " ^
  "Start-Sleep -Milliseconds 500; " ^
  "Start-ScheduledTask -TaskName 'KillStaleGamesWebapp'; " ^
  "Start-Sleep -Seconds 2; " ^
  "Write-Host 'Webapp is now running elevated at http://localhost:8787'"

if %errorlevel% neq 0 (
    echo Setup failed with exit code %errorlevel%.
    pause
    exit /b %errorlevel%
)

echo.
echo Done! Refresh http://localhost:8787 and click Scan Now.
pause
endlocal
