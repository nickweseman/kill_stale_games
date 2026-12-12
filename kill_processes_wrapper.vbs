' kill_processes_wrapper.vbs
' Runs kill_processes.bat hidden, logs output, and prunes old logs.

Option Explicit

Const KEEP_DAYS  = 7    ' delete logs older than this many days

Dim objShell, objFSO, SCRIPT_DIR, logDir, logFile, timestamp
Set objShell = CreateObject("WScript.Shell")
Set objFSO   = CreateObject("Scripting.FileSystemObject")

' Use whatever folder this .vbs lives in, so moving the folder never breaks it.
' The .bat and the kill_processes_logs folder must sit next to this file.
SCRIPT_DIR = objFSO.GetParentFolderName(WScript.ScriptFullName)

logDir = SCRIPT_DIR & "\kill_processes_logs"

' Ensure the log folder exists
If Not objFSO.FolderExists(logDir) Then objFSO.CreateFolder logDir

' Timestamp YYYYMMDD_HHMMSS
timestamp = Year(Now) & Right("0" & Month(Now), 2) & Right("0" & Day(Now), 2) & "_" & _
            Right("0" & Hour(Now), 2) & Right("0" & Minute(Now), 2) & Right("0" & Second(Now), 2)

' Log now goes INTO the logs folder (previously it was written to the Scripts folder itself)
logFile = logDir & "\kill_process_" & timestamp & ".log"

' Prune old logs in the logs folder, plus any old stragglers left in this folder
' or the parent Scripts folder from before the move
PruneLogs logDir
PruneLogs SCRIPT_DIR
PruneLogs objFSO.GetParentFolderName(SCRIPT_DIR)

' Run the batch file hidden, output appended to the log.
' The whole command is wrapped in an extra pair of quotes because cmd /c strips the
' first and last quote when the command has more than two.
objShell.Run "cmd /c """"" & SCRIPT_DIR & "\kill_processes.bat"" >> """ & logFile & """ 2>&1""", 0, True


Sub PruneLogs(folderPath)
    Dim folder, f, cutoff, toDelete(), count, i
    If Not objFSO.FolderExists(folderPath) Then Exit Sub

    cutoff = Now - KEEP_DAYS
    Set folder = objFSO.GetFolder(folderPath)
    count = 0
    ReDim toDelete(folder.Files.Count)

    ' Collect first, then delete (safer than deleting while iterating)
    For Each f In folder.Files
        If LCase(Left(f.Name, 13)) = "kill_process_" And _
           LCase(objFSO.GetExtensionName(f.Name)) = "log" And _
           f.DateLastModified < cutoff Then
            toDelete(count) = f.Path
            count = count + 1
        End If
    Next

    On Error Resume Next   ' skip any file that's locked or already gone
    For i = 0 To count - 1
        objFSO.DeleteFile toDelete(i), True
    Next
    On Error GoTo 0
End Sub
