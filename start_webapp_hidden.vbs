' start_webapp_hidden.vbs
' Launches the Kill Stale Games local webapp hidden in the background (for Windows Startup).

Option Explicit

Dim objShell, objFSO, SCRIPT_DIR, exitCode
Set objShell = CreateObject("WScript.Shell")
Set objFSO   = CreateObject("Scripting.FileSystemObject")

SCRIPT_DIR = objFSO.GetParentFolderName(WScript.ScriptFullName)

' Run start_webapp.bat --restart hidden (0) and wait (True) so Windows Task Scheduler
' tracks the running server and auto-restarts it on non-zero exit (RestartOnFailure).
exitCode = objShell.Run("""" & SCRIPT_DIR & "\start_webapp.bat"" --restart", 0, True)
WScript.Quit exitCode
