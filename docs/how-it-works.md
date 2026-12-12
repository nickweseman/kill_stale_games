# How Kill Stale Games Works

Technical reference for `kill_processes_wrapper.vbs` and `kill_processes.bat` as of **Phase 1** (exact original behavior preserved). Read this before modifying either script.

## Execution contract (Task Scheduler)

Windows Task Scheduler invokes `kill_processes_wrapper.vbs` directly from the local `kill_processes` folder.

| Setting | Value | Where defined |
| --- | --- | --- |
| Entrypoint | `kill_processes_wrapper.vbs` | Task Scheduler action |
| Core script | `kill_processes.bat` (same folder as `.vbs`) | `kill_processes_wrapper.vbs` line 37 |
| Log directory | `kill_processes_logs\` (next to `.vbs`) | `kill_processes_wrapper.vbs` line 16 |
| Log filename | `kill_process_YYYYMMDD_HHMMSS.log` | `kill_processes_wrapper.vbs` lines 22–26 |
| Log retention | `7` days (`KEEP_DAYS = 7`) | `kill_processes_wrapper.vbs` line 6 |
| Watchlist size | `41` executables | `kill_processes.bat` line 5 |
| Stale threshold | `180` minutes (`>= 180`) | `kill_processes.bat` line 87 |
| Target user filter | `USERNAME eq NickRemote` | `kill_processes.bat` line 90 |
| End-of-script wait | `60` seconds (`timeout /t 60 /nobreak`) | `kill_processes.bat` line 102 |

## Step-by-step flow

### 1. `kill_processes_wrapper.vbs`

1. Resolves `SCRIPT_DIR` via `objFSO.GetParentFolderName(WScript.ScriptFullName)` so relative paths work regardless of the current working directory.
2. Creates `<SCRIPT_DIR>\kill_processes_logs` if it does not exist.
3. Formats a local timestamp as `YYYYMMDD_HHMMSS` and builds `logFile = <logDir>\kill_process_<timestamp>.log`.
4. Calls `PruneLogs` on three directories:
   - `logDir` (`<SCRIPT_DIR>\kill_processes_logs`)
   - `SCRIPT_DIR`
   - Parent of `SCRIPT_DIR` (legacy cleanup for logs written before the script was moved into its own folder)
   - A file is deleted only if all three conditions hold:
     1. Filename starts with `kill_process_` (case-insensitive)
     2. Extension is `log` (case-insensitive)
     3. `DateLastModified < Now - 7`
   - Collects matching paths first, then deletes with `On Error Resume Next` so locked/vanished files do not abort the run.
5. Runs `kill_processes.bat` hidden (`intWindowStyle = 0`) and synchronously (`bWaitOnReturn = True`):
   ```vbscript
   objShell.Run "cmd /c """"" & SCRIPT_DIR & "\kill_processes.bat"" >> """ & logFile & """ 2>&1""", 0, True
   ```
   The extra outer quotes around the `cmd /c` command string are required because `cmd /c` strips the first and last quote when a command contains multiple quoted segments (e.g., paths with spaces).

### 2. `kill_processes.bat`

1. Enables delayed expansion (`setlocal enabledelayedexpansion`) and defines `processList` on line 5.
2. Iterates `for %%P in (%processList%)`:
   - Strips quotes from `%%P` into `!processName!`.
   - Logs `Checking process: !processName!`.
   - Runs PowerShell to inspect the first matching process by basename (`%%~nP`, i.e., without `.exe`):
     ```powershell
     (Get-Process -Name '<basename>' -ErrorAction SilentlyContinue | Select-Object -First 1 StartTime | ForEach-Object { $_.StartTime.ToString('MM/dd/yyyy hh:mm:ss tt') } | Out-String).Trim()
     ```
   - Because `for /f` ignores blank lines, the loop body runs only when PowerShell returns a non-empty timestamp.
3. For a running process:
   - Splits `startTime` into `startDate`, `startClock` (`hh:mm:ss`), and `startAPM` (`AM`/`PM`).
   - Calls PowerShell again to read current 24-hour time: `Get-Date -Format "HH mm ss" | Out-String`.
   - Converts `startHourStr`, `startMinuteStr`, `currentHourStr`, `currentMinuteStr` to integers using `1!VAR!-100` so leading zeros (`08`, `09`) are not treated as invalid octal literals by `set /a`.
   - Converts 12-hour `startHour` to 24-hour:
     - `PM` and `< 12` → `startHour += 12`
     - `AM` and `== 12` → `startHour = 0`
   - Computes:
     ```bat
     startTotalMinutes = (startHour * 60) + startMinute
     currentTotalMinutes = (currentHour * 60) + currentMinute
     elapsedMinutes = currentTotalMinutes - startTotalMinutes
     if elapsedMinutes < 0: elapsedMinutes += 1440
     ```
   - If `elapsedMinutes >= 180`:
     ```bat
     taskkill /F /FI "USERNAME eq NickRemote" /IM "!processName!"
     ```
4. Logs `The window will close in 60 seconds...` and runs `timeout /t 60 /nobreak >nul`.

## Current watchlist (41 executables)

Entries containing spaces must stay wrapped in double quotes in `kill_processes.bat`:

- `TMNT.exe`
- `yuzu.exe`
- `Goat2.exe`
- `Goat2-Win64-Shipping.exe`
- `hollow_knight.exe`
- `ItTakesTwo.exe`
- `MovingOut.exe`
- `mo2.exe`
- `Ryujinx.exe`
- `"Overcooked All You Can Eat.exe"`
- `Launcher.exe`
- `Sackboy.exe`
- `Sackboy-Win64-Shipping.exe`
- `Scarab.exe`
- `CosmicShake.exe`
- `yuzu_ea.exe`
- `yuzu_ea-cmd.exe`
- `yuzu-cmd.exe`
- `yuzu-room.exe`
- `Untitled.exe`
- `Pikuniku.exe`
- `HenryStickmin.exe`
- `Cuphead.exe`
- `"Rayman Legends.exe"`
- `"Tools Up Ultimate Edition.exe"`
- `PizzaTower.exe`
- `DeathSquared.exe`
- `Brokgame.exe`
- `CakeBash_Win64_Steam.exe`
- `"Boomerang Fu.exe"`
- `castle.exe`
- `DELTARUNE.exe`
- `UnrailedGame.exe`
- `BrokChristmas.exe`
- `"Duck Detective - The Ghost of Glamping.exe"`
- `"Duck Detective - The Secret Salami.exe"`
- `HogwartsLegacy.exe`
- `BlueysQuest.exe`
- `"Project biscuits.exe"`
- `"Dumb Ways to Build.exe"`
- `Unrailed2.exe`

## Known quirks & bugs (preserved in Phase 1, candidates for Phase 2)

1. **Multi-day elapsed-time wraparound (`kill_processes.bat` lines 31–81):**
   `startDate` is parsed but never compared against today's date. Elapsed time is effectively computed modulo 24 hours (`1440` minutes), so a process running for 24h–26h59m computes `0–179` minutes and will not be killed until it crosses 27h.
2. **Owner mismatch & multi-instance blind spot (`kill_processes.bat` lines 22, 90):**
   `Get-Process -Name ... | Select-Object -First 1 StartTime` reads the first matching process regardless of Windows user, whereas `taskkill` only terminates processes owned by `NickRemote`. If another user owns the first matching PID (or a second instance exists), elapsed time may be read from the wrong process or fail to read `StartTime` without elevation.
3. **High process-spawn overhead (`kill_processes.bat` lines 22, 48):**
   Spawns `powershell.exe` once per entry (41 times) plus a second `powershell.exe` per running game for `Get-Date`. Replacing with a single PowerShell run would cut runtime from ~20+ seconds to under 1 second.
4. **Dead `else` branch (`kill_processes.bat` lines 22, 94–96):**
   When a process is not running, PowerShell prints an empty line. `for /f` skips empty lines, so the `else` branch (`Process !processName! is not currently running...`) never runs.
5. **Unconditional 60-second `timeout` (`kill_processes.bat` lines 101–102):**
   Useful when double-clicking the `.bat` manually, but unnecessary when invoked headless by `kill_processes_wrapper.vbs` (either holds the hidden `cmd.exe` open for 60 seconds or exits early if stdin is redirected).
6. **Hardcoded settings (`kill_processes.bat` & `kill_processes_wrapper.vbs`):**
   Watchlist, 180-minute threshold, `NickRemote` username, and 7-day log retention are embedded in script source rather than a config file.
7. **Generic process names (`kill_processes.bat` line 5):**
   `Launcher.exe` and `Untitled.exe` are broad names (mitigated somewhat by the `USERNAME eq NickRemote` filter on `taskkill`, though still worth noting when reviewing what might get killed).
8. **Locale-dependent AM/PM parsing (`kill_processes.bat` lines 22, 62–68):**
   Assumes `ToString('MM/dd/yyyy hh:mm:ss tt')` produces `AM`/`PM` (US English locale). Using ISO-8601 or epoch timestamps avoids locale fragility.
9. **Parent-folder log pruning (`kill_processes_wrapper.vbs` line 32):**
   `PruneLogs objFSO.GetParentFolderName(SCRIPT_DIR)` scans the parent directory on every run for legacy logs.
10. **Exit code not propagated (`kill_processes_wrapper.vbs` line 37):**
    `objShell.Run`'s return code is ignored, so Task Scheduler always sees exit code `0` even if `kill_processes.bat` fails.
