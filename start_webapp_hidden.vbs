' start_webapp_hidden.vbs
' Launches the Kill Stale Games local webapp hidden in the background (for Windows Startup).

Option Explicit

Dim objShell, objFSO, SCRIPT_DIR
Set objShell = CreateObject("WScript.Shell")
Set objFSO   = CreateObject("Scripting.FileSystemObject")

SCRIPT_DIR = objFSO.GetParentFolderName(WScript.ScriptFullName)

' Run start_webapp.bat hidden (0) without waiting (False) so login finishes immediately.
objShell.Run """" & SCRIPT_DIR & "\start_webapp.bat""", 0, False
