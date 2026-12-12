@echo off
setlocal

rem Prompts for Administrator once, stops any non-elevated webapp server,
rem and launches the Kill Stale Games webapp elevated (hidden) so it can
rem inspect and force-kill processes running under NickRemote's session.

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$scriptDir = '%~dp0'.TrimEnd('\'); " ^
  "$vbs = Join-Path $scriptDir 'start_webapp_hidden.vbs'; " ^
  "$cmd = \"Get-CimInstance Win32_Process -Filter `\"Name = 'node.exe'`\" | Where-Object { `$_.CommandLine -like '*kill_processes*src\server.mjs*' } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 500; Start-Process wscript.exe -ArgumentList ('\"' + '$vbs' + '\"')\"; " ^
  "Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-Command',$cmd"

echo Webapp restarted as Administrator at http://localhost:8787
endlocal
