' kill_processes_wrapper.vbs
' Task Scheduler entrypoint: runs kill_processes.bat hidden, captures output to a
' timestamped log in kill_processes_logs\, and propagates the exit code.

Option Explicit

Dim objShell, objFSO, SCRIPT_DIR, logDir, logFile, timestamp, exitCode
Set objShell = CreateObject("WScript.Shell")
Set objFSO   = CreateObject("Scripting.FileSystemObject")

' Resolve dynamically so moving the folder never breaks relative paths.
SCRIPT_DIR = objFSO.GetParentFolderName(WScript.ScriptFullName)
logDir = SCRIPT_DIR & "\kill_processes_logs"

' Ensure the log folder exists
If Not objFSO.FolderExists(logDir) Then objFSO.CreateFolder logDir

' Timestamp YYYYMMDD_HHMMSS
timestamp = Year(Now) & Right("0" & Month(Now), 2) & Right("0" & Day(Now), 2) & "_" & _
            Right("0" & Hour(Now), 2) & Right("0" & Minute(Now), 2) & Right("0" & Second(Now), 2)

logFile = logDir & "\kill_process_" & timestamp & ".log"

' Run the batch shim hidden, stdout+stderr appended to the timestamped log.
' Extra outer quotes are required because cmd /c strips the first and last quote
' when the command string contains multiple quoted segments.
exitCode = objShell.Run("cmd /c """"" & SCRIPT_DIR & "\kill_processes.bat"" >> """ & logFile & """ 2>&1""", 0, True)

WScript.Quit exitCode
