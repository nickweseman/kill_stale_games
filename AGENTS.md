# AGENTS.md

Kill Stale Games (`kill_stale_games`, local folder `kill_processes`): a Windows Task Scheduler utility
that checks a watchlist of game executables and force-closes any running 180 minutes or longer under
the `NickRemote` Windows account. A VBScript wrapper runs the batch checker hidden, writes timestamped
logs into `kill_processes_logs/`, and prunes logs older than 7 days.

The work goes in phases; do one phase at a time and stop for the user's check.

## Status

- Phase 1 (project structure, agent docs, unit tests, Git/GitHub setup; **no behavior changes**): done.
  - `kill_processes.bat` and `kill_processes_wrapper.vbs` are untouched from the original working scripts
    so the existing Windows Task Scheduler job keeps running with zero behavioral drift.
  - Added `AGENTS.md`, `CLAUDE.md`, `README.md`, `docs/how-it-works.md`, `package.json`, `.gitignore`,
    `.gitattributes`, and automated tests in `tests/`.
  - Initialized Git on branch `master` linked to `https://github.com/nickweseman/kill_stale_games`.
- Phase 2 (refactoring, config extraction, quirk fixes): not started.

### Waiting on the user

- Review Phase 1 docs, tests, and repo layout.
- Decide which Phase 2 improvements to prioritize (see Open items below and `docs/how-it-works.md`):
  - Extract configuration (game list, threshold minutes, target username, log retention) into a standalone
    config file so adding/removing games is a one-line edit.
  - Refactor `kill_processes.bat` into PowerShell (`.ps1`) or Node.js while keeping `kill_processes_wrapper.vbs`
    (or a compatible shim) at the same path for Task Scheduler.
  - Fix the documented Phase 1 quirks (multi-day elapsed time bug, 41 sequential PowerShell spawns,
    per-user process lookup, 60-second end wait, exit code propagation).

## Layout

- `kill_processes_wrapper.vbs`: Task Scheduler entrypoint. Resolves its own directory dynamically, ensures
  `kill_processes_logs/` exists, prunes old `kill_process_*.log` files (`KEEP_DAYS = 7`), and executes
  `kill_processes.bat` hidden with stdout/stderr redirected to a timestamped log file.
- `kill_processes.bat`: core checker/killer script. Loops over 41 hardcoded game executables, queries
  start time via PowerShell `Get-Process`, computes elapsed minutes, kills matches >= 180 minutes for
  `USERNAME eq NickRemote` via `taskkill`, then waits 60 seconds via `timeout`.
- `kill_processes_logs/`: runtime log files (`kill_process_YYYYMMDD_HHMMSS.log`), git-ignored.
- `docs/how-it-works.md`: execution flow, pinned Phase 1 settings, full watchlist, quoting rules, and
  known quirks/bugs. **Read it before editing either script.**
- `tests/`: automated tests using Node's built-in `node:test` runner (`npm test`).
  - `tests/helpers/sandbox.mjs`: isolated temp-dir harness that compiles tiny `.exe` stubs
    (`powershell.exe`, `taskkill.exe`, `timeout.exe`) via Windows' built-in `csc.exe` and prepends
    them to `PATH` so tests run the real scripts without touching live processes or real logs.
  - `tests/script-integrity.test.mjs`: validates syntax invariants, watchlist parsing, no duplicates,
    `.exe` extensions, balanced quotes, CRLF line endings, and pinned Phase 1 constants.
  - `tests/kill-processes-bat.test.mjs`: runs the real `kill_processes.bat` under mocked commands to test
    threshold boundaries, AM/PM & midnight math, spaced filenames, `taskkill` arguments, and documented quirks.
  - `tests/wrapper-vbs.test.mjs`: runs the real `kill_processes_wrapper.vbs` via `cscript.exe` against a
    stub batch file to verify log creation, stdout+stderr capture, spaces in paths, and 7-day pruning rules.
- `README.md`: user-facing overview, usage, and phase history.
- `CLAUDE.md`: points to `@AGENTS.md`.
- `package.json`: defines `npm test` (zero external dependencies).
- `.gitignore` / `.gitattributes`: excludes runtime logs and enforces CRLF for Windows `.bat`/`.vbs`/`.ps1`
  files and LF for docs/JS/JSON.

## How the script works

1. Windows Task Scheduler launches `kill_processes_wrapper.vbs` from this folder.
2. `kill_processes_wrapper.vbs` computes `SCRIPT_DIR` from `WScript.ScriptFullName`, creates
   `kill_processes_logs\` if needed, prunes `kill_process_*.log` files older than 7 days in
   `kill_processes_logs\`, `SCRIPT_DIR`, and `SCRIPT_DIR`'s parent folder, then runs:
   `cmd /c """""<SCRIPT_DIR>\kill_processes.bat"" >> ""<logFile>"" 2>&1"""` hidden and waits for exit.
3. `kill_processes.bat` iterates `for %%P in (%processList%)`:
   - Strips surrounding quotes from `%%P` into `!processName!`.
   - Calls PowerShell `Get-Process -Name '%%~nP' | Select-Object -First 1 StartTime` formatted as
     `MM/dd/yyyy hh:mm:ss tt`.
   - If a timestamp is returned, calls PowerShell again for current `HH mm ss`, converts 12-hour start
     time to 24-hour minutes (using `1!VAR!-100` to avoid octal parsing of `08`/`09`), adds `1440` if
     negative, and runs `taskkill /F /FI "USERNAME eq NickRemote" /IM "!processName!"` when
     `elapsedMinutes >= 180`.
   - Ends with `timeout /t 60 /nobreak >nul`.

## Working rules

- Ask before deviating from what the user asked for in the current phase.
- **Task Scheduler stability.** Windows Task Scheduler points directly to `kill_processes_wrapper.vbs`
  in this local folder (`kill_processes`). Do not rename, move, or change how `kill_processes_wrapper.vbs`
  is invoked unless the user explicitly approves updating the scheduled task.
- **Live process safety.** Never run real `taskkill` against live processes from tests or ad-hoc verification.
  All execution tests must run in isolated temporary directories with stubbed commands ahead of `System32`
  on `PATH` (see `tests/helpers/sandbox.mjs`).
- **Editing the watchlist (Phase 1 `.bat` format).**
  - Process names containing spaces MUST be enclosed in double quotes inside `set "processList=..."`.
  - Every entry must end with `.exe` and be unique (case-insensitive).
  - Keep CRLF (`\r\n`) line endings on `*.bat` and `*.vbs` files (batch parsing can misbehave with LF).
- **Tests.** Run `npm test` before calling work done. Add tests for any new behavior, config option, or
  bug fix. When a Phase 1 quirk is intentionally fixed in Phase 2, update the corresponding test and
  `docs/how-it-works.md` in the same change.
- **Logs & privacy.** Never commit `kill_processes_logs/` or `*.log` files. Do not commit personal paths,
  credentials, or unrelated host details.
- **Git.** Branch `master` (the user prefers it over `main`), remote `origin` →
  `https://github.com/nickweseman/kill_stale_games`. Commit and push finished, tested work.

## Environment

- Windows 11. `cmd.exe`, Windows PowerShell 5.1, Windows Script Host (`wscript.exe` / `cscript.exe`).
- Node.js 26 LTS (`C:\Program Files\nodejs`) and npm. No `npm install` is required — `npm test` uses
  Node's built-in `node:test` runner with zero third-party packages.
- If `node` or `npm` is not found in an already-open shell, prefix PATH:
  - Git Bash: `export PATH="/c/Program Files/nodejs:$PATH"`
  - PowerShell: `$env:Path = "C:\Program Files\nodejs;$env:Path"`
- Shells: Claude Code runs Git Bash (forward slashes; `&&` works). Windows PowerShell 5.1 has no `&&`;
  use `;` and check `$LASTEXITCODE`.
- Running the test suite: `npm test` (note: `tests/wrapper-vbs.test.mjs` invokes `cscript.exe`, which
  reads Windows Script Host settings from `HKCU` and may fail with `Access is denied` inside a
  registry-restricted sandbox; it passes in a normal Windows shell).

## Open items (Phase 2 candidates)

Documented in detail in `docs/how-it-works.md` (all preserved intentionally in Phase 1):

1. **Multi-day elapsed-time wraparound:** `kill_processes.bat` parses `startDate` into a variable and
   never uses it, so a process open 24h–26h59m computes `0–179` minutes and is skipped until hour 27.
2. **Per-user mismatch & multi-instance blind spot:** `Get-Process -Name ... | Select-Object -First 1`
   inspects the first matching process across all users/instances, while `taskkill` filters by
   `USERNAME eq NickRemote`.
3. **Slow startup (41+ PowerShell launches):** spawning `powershell.exe` once per watched process (plus a
   second time per running process for `Get-Date`) makes every run slow even when no games are running.
4. **Unreachable `else` branch:** `for /f` skips blank lines from PowerShell when a process is not running,
   so the `"is not currently running"` log branch (lines 94–96) never executes.
5. **Headless 60-second `timeout`:** `timeout /t 60 /nobreak >nul` runs even when launched invisibly by
   `kill_processes_wrapper.vbs`.
6. **Hardcoded configuration:** game list, 180-minute limit, `NickRemote` username, and 7-day retention
   are embedded in `.bat`/`.vbs` instead of a dedicated config file.
7. **Wrapper exit code & parent-folder log pruning:** `kill_processes_wrapper.vbs` discards the batch
   exit code and still scans its parent directory for legacy `kill_process_*.log` files.
8. **Locale-sensitive time parsing:** `ToString('MM/dd/yyyy hh:mm:ss tt')` assumes `AM`/`PM` strings.
