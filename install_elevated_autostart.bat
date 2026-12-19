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
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1); " ^
  "Register-ScheduledTask -TaskName 'KillStaleGamesWebapp' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null; " ^
  "$xml = [xml](Export-ScheduledTask -TaskName 'KillStaleGamesWebapp'); " ^
  "$ns = $xml.DocumentElement.NamespaceURI; " ^
  "$reg = $xml.Task.RegistrationInfo; " ^
  "if (-not $reg) { $reg = $xml.CreateElement('RegistrationInfo', $ns); $xml.Task.PrependChild($reg) | Out-Null }; " ^
  "$author = $reg.SelectSingleNode('*[local-name()=\"Author\"]'); " ^
  "if ($author) { $author.InnerText = '_Nick' } else { $author = $xml.CreateElement('Author', $ns); $author.InnerText = '_Nick'; $desc = $reg.SelectSingleNode('*[local-name()=\"Description\"]'); if ($desc) { $reg.InsertBefore($author, $desc) | Out-Null } else { $reg.AppendChild($author) | Out-Null } }; " ^
  "Register-ScheduledTask -TaskName 'KillStaleGamesWebapp' -Xml $xml.OuterXml -Force | Out-Null; " ^
  "Write-Host 'Registered elevated logon task: KillStaleGamesWebapp (Author=_Nick, auto-restart enabled)'; " ^
  "Stop-ScheduledTask -TaskName 'KillStaleGamesWebapp' -ErrorAction SilentlyContinue; " ^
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
