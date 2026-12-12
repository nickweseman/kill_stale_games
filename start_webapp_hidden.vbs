' start_webapp_hidden.vbs
' Launches the Kill Stale Games local webapp hidden in the background (for Windows Startup).

Option Explicit

Dim objShell, objFSO, SCRIPT_DIR
Set objShell = CreateObject("WScript.Shell")
Set objFSO   = CreateObject("Scripting.FileSystemObject")

SCRIPT_DIR = objFSO.GetParentFolderName(WScript.ScriptFullName)

' Run start_webapp.bat --restart hidden (0) without waiting (False).
' Re-running this script or the KillStaleGamesWebapp task stops any previous webapp instance and starts fresh.
objShell.Run """" & SCRIPT_DIR & "\start_webapp.bat"" --restart", 0, False
