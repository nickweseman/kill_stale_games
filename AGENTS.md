# AGENTS.md

Kill Stale Games (`kill_stale_games`, local folder `kill_processes`): a Windows Task Scheduler utility
and local webapp that terminates stale games running 180+ minutes under `NickRemote`, auto-detects
unrecognized long-running games, and lets the user manage the watchlist and ignore filters from any
browser on the PC or home Wi-Fi. Zero external npm dependencies.

The work goes in phases; do one phase at a time and stop for the user's check.

## Status

- Phase 1 (project structure, agent docs, baseline tests, Git/GitHub setup; no behavior changes): done.
- Phase 2 (modernize to Node.js `.mjs` core + local webapp + auto-detection + fix all 10 Phase 1 quirks): done.
  - Replaced legacy `.bat` loop with a fast Node.js core (`src/`) + single-call PowerShell CIM query
    (`src/windows-processes.mjs`), keeping `kill_processes_wrapper.vbs` and `kill_processes.bat` at the
    exact same paths so Windows Task Scheduler works with zero manual task edits.
  - Extracted all settings and the 41-game watchlist into `config.json` (git-tracked) and runtime state
    (`candidates`, `liveProcesses`, `killHistory`, `lastRun`) into `data/state.json` (git-ignored).
  - Fixed all 10 documented Phase 1 quirks: multi-day elapsed-time wraparound, per-user owner & multi-instance
    matching, 41x sequential PowerShell spawns, dead `else` branch, 60-second headless `timeout`, hardcoded
    config, locale-dependent AM/PM parsing, legacy parent-folder log pruning, and wrapper exit code propagation.
  - Added auto-detection for unrecognized `NickRemote` processes running >= `thresholdMinutes`, with
    5 toggleable built-in ignore categories (Windows system + `C:\Windows\` path rule, Sunshine/streaming,
    game launchers/stores, browsers/chat, utilities/drivers) plus a custom ignore list and a hardcoded
    non-killable safety blocklist (`PROTECTED_PROCESSES`).
  - Added a zero-dependency local webapp (`src/server.mjs` + `public/`, launched via `npm start`,
    `start_webapp.bat`, or hidden at Windows login via `start_webapp_hidden.vbs` + Startup shortcut)
    for managing watched games, reviewing candidates, scanning live processes, adjusting filters/settings,
    and viewing kill history.

### Waiting on the user

- Try the local webapp (`http://localhost:8787` or home Wi-Fi LAN IP) and let us know if any extra
  background apps should be added to the built-in ignore filters.

## Layout

- `kill_processes_wrapper.vbs`: Task Scheduler entrypoint (kept at original path). Creates
  `kill_processes_logs/`, runs `kill_processes.bat` hidden with stdout+stderr redirected to a timestamped
  log file, and propagates its exit code via `WScript.Quit`.
- `kill_processes.bat`: thin CRLF shim locating `node.exe` (`PATH` or `C:\Program Files\nodejs\node.exe`)
  and running `src/cli.mjs` with no 60-second timeout.
- `start_webapp.bat` / `start_webapp_hidden.vbs`: 1-click and hidden Windows Startup launchers for `src/server.mjs`.
- `scripts/autostart.mjs`: manages the Windows Startup folder shortcut (`npm run autostart:install` / `autostart:remove` / `autostart:status`).
- `config.json`: editable JSON configuration (`watchlist`, `targetUser`, `thresholdMinutes`, `keepLogDays`,
  `serverPort`, `bindHost`, `filterCategories`, `customIgnored`). Git-tracked.
- `data/state.json`: runtime state (`lastRun`, `candidates`, `liveProcesses`, `killHistory`). Git-ignored.
- `kill_processes_logs/`: timestamped run logs (`kill_process_YYYYMMDD_HHMMSS.log`). Git-ignored.
- `src/`:
  - `filters.mjs`: hardcoded `PROTECTED_PROCESSES` safety blocklist + 5 built-in ignore categories +
    `classifyIgnoredProcess()`.
  - `config.mjs`: load/validate/atomic-save `config.json`, `normalizeProcessName()` (safely preserves
    spaces, hyphens, apostrophes, `&`, parens, brackets, `%`, `!`, Unicode; strips pasted quotes/paths),
    watchlist & customIgnored helpers.
  - `state.mjs`: load/atomic-save `data/state.json`, candidate merging & kill history retention (newest 200).
  - `evaluator.mjs`: pure process matcher (owner check, full multi-day UTC elapsed minutes, multi-instance
    PID handling, precedence: watchlist → protected/ignored → candidate).
  - `windows-processes.mjs`: single PowerShell 5.1 native WTS (`WTSEnumerateProcessesW` + session
    fallback) + CIM `Win32_Process` (`SessionId > 0`) + `MainWindowTitle` UTF-8 JSON snapshot (~585ms)
    with graceful `Get-Process` fallback, safe kill-by-integer-PID (`taskkill /F /PID`), and
    `kill_processes_logs/` log pruner.
  - `runner.mjs`: orchestrates scheduled checks and dry-run scans, formats human-readable log reports.
  - `cli.mjs`: CLI entrypoint (`--dry-run`, `--source <name>`).
  - `server.mjs`: zero-dependency `node:http` server serving `public/` and JSON API (`/api/*`).
- `public/`: dark-mode, phone-friendly webapp (`index.html`, `css/app.css`, `js/app.js`). Uses delegated
  event handlers and `esc()` escaping everywhere (never inline `onclick` with process names).
- `docs/how-it-works.md`: technical architecture, API reference, special-character safety, filter rules,
  and Phase 1 → Phase 2 changelog. **Read before changing core behavior.**
- `tests/`: `node:test` unit, integration, HTTP API, and wrapper tests (`npm test`).

## Working rules

- Ask before deviating from what the user asked for in the current phase.
- **Task Scheduler stability.** Windows Task Scheduler points directly to `kill_processes_wrapper.vbs`
  in this local folder (`kill_processes`). Keep that entrypoint path and contract intact unless the user
  explicitly approves updating the scheduled task.
- **Live process safety.**
  - Never run real `taskkill` against live user processes from tests or ad-hoc checks. All tests must use
    dependency-injected mock process/kill adapters in isolated temp directories.
  - Never remove `sunshine.exe` or core Windows processes from `PROTECTED_PROCESSES` in `src/filters.mjs`.
  - Always terminate processes by validated integer **PID**, never by interpolating executable filenames
    into a shell command string.
- **Spaces & special characters in game names.**
  - Game executables frequently contain spaces, hyphens, apostrophes, `&`, parentheses, `%`, `!`, or Unicode.
  - Pass process names in JSON request bodies (never URL path segments), store them as JSON strings,
    escape all HTML output with `esc()`, and use `data-*` attributes + delegated listeners (no inline `onclick`).
- **Line endings.** Keep CRLF (`\r\n`) on `*.bat` and `*.vbs` files (enforced by `.gitattributes` and
  verified by `tests/wrapper-vbs.test.mjs`).
- **Tests.** Run `npm test` before calling work done. Add tests for any new filter rule, API endpoint, or bug fix.
- **Logs & privacy.** Never commit `kill_processes_logs/`, `data/`, or `*.log` files.
- **Git.** Branch `master` (the user prefers it over `main`), remote `origin` →
  `https://github.com/nickweseman/kill_stale_games`. Commit and push finished, tested work.

## Environment

- Windows 11. Node.js 26 LTS (`C:\Program Files\nodejs`), npm, Windows PowerShell 5.1, `cmd.exe`, WSH.
- Zero third-party npm packages — `npm test`, `npm start`, `npm run scan`, and `npm run check` all run
  directly on Node.js built-ins with no `npm install`.
- If `node` or `npm` is missing from PATH in an existing shell:
  - Git Bash: `export PATH="/c/Program Files/nodejs:$PATH"`
  - PowerShell: `$env:Path = "C:\Program Files\nodejs;$env:Path"`
- Shells: Claude Code runs Git Bash (`&&` works). Windows PowerShell 5.1 has no `&&`; use `;` and check `$LASTEXITCODE`.
- Running the test suite: `npm test` (note: `tests/wrapper-vbs.test.mjs` invokes `cscript.exe`, which
  reads WSH settings from `HKCU` and may fail with `Access is denied` inside a registry-restricted sandbox;
  it passes in a normal Windows shell).
- Note on privilege level: `WTSEnumerateProcessesW` resolves exact per-PID owners when elevated / under
  Task Scheduler, and falls back to `WTSQuerySessionInformationW` per-session owners when launched
  non-elevated from another account (so `start_webapp.bat` can still inspect `NickRemote`'s session).

## Decided: do not raise again

- Local-only webapp hosted on this PC (no Netlify deploy / no cloud sync / no login needed; zero Netlify credits).
- Auto-detection pre-filters all 5 categories by default (Windows system, Sunshine/streaming, game launchers/stores,
  browsers/chat, background utilities/drivers), with per-category toggles and custom ignore overrides in the UI.
- Node.js (`.mjs`) core + single PowerShell process-query helper launched by the existing `kill_processes_wrapper.vbs`.
