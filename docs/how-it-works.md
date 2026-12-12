# How Kill Stale Games Works (Phase 2)

Technical reference for the modernized Node.js core, Windows process adapter, auto-detection filter engine, local webapp, and Task Scheduler shims. Read this before modifying core behavior.

## Architecture overview

```
Windows Task Scheduler
  └─ kill_processes_wrapper.vbs   (hidden, logs stdout+stderr to kill_processes_logs/, propagates exit code)
       └─ kill_processes.bat      (finds node.exe in PATH or C:\Program Files\nodejs\node.exe)
            └─ src/cli.mjs
                 └─ src/runner.mjs ──► src/windows-processes.mjs (1 PowerShell CIM query + kill by PID)
                      ├─ reads  config.json
                      ├─ writes data/state.json (candidates, liveProcesses, killHistory, lastRun)
                      └─ prunes kill_processes_logs/kill_process_*.log (> keepLogDays)

Local Webapp (start_webapp.bat or npm start)
  └─ src/server.mjs (node:http on 0.0.0.0:8787)
       ├─ serves public/ (index.html, css/app.css, js/app.js)
       └─ exposes /api/* reading/writing config.json + data/state.json and triggering scans/enforcement
```

## Configuration & runtime data

| File | Tracked in Git? | Purpose |
| --- | --- | --- |
| `config.json` | Yes | Watchlist (41 default games), `targetUser` (`NickRemote`), `thresholdMinutes` (`180`), `keepLogDays` (`7`), `serverPort` (`8787`), `bindHost` (`0.0.0.0`), `filterCategories`, `customIgnored`. |
| `data/state.json` | No | `lastRun` metadata, `candidates` map (auto-detected unrecognized games), `liveProcesses` snapshot, `killHistory` (newest 200). |
| `kill_processes_logs/kill_process_YYYYMMDD_HHMMSS.log` | No | Timestamped output captured by `kill_processes_wrapper.vbs`. Pruned automatically to `keepLogDays`. |

Both `config.json` and `data/state.json` are written atomically (`write temp file` + `fs.renameSync`) so concurrent scheduled runs and webapp edits cannot corrupt files.

## Process evaluation & auto-detection rules (`src/evaluator.mjs` & `src/filters.mjs`)

For every running Windows process owned by `config.targetUser` (matched case-insensitively on the bare username after `DOMAIN\`):

1. **Exact watchlist match** (case-insensitive on `.exe` filename):
   - If the process name is in `PROTECTED_PROCESSES` (`sunshine.exe`, `explorer.exe`, `svchost.exe`, `csrss.exe`, etc.) or matches `process.pid`: **never killed** (recorded in `blockedKills` + warning).
   - Else if `elapsedMinutes >= thresholdMinutes`: queued in `toKill` and terminated strictly by **integer PID** (`taskkill.exe /F /PID <pid>`).
   - Else: recorded as `watched` (under threshold).
2. **Ignored / system filter** (only checked when NOT in `watchlist`, so watched entries like `Launcher.exe` always take precedence):
   - `PROTECTED_PROCESSES`
   - `config.customIgnored`
   - Enabled `BUILTIN_FILTER_CATEGORIES` (all 5 enabled by default, toggleable in the webapp):
     - `windows`: core Windows process names **plus** any executable located under `C:\Windows\`, Microsoft Shared, or Windows Defender paths.
     - `streaming`: `sunshine.exe`, `moonlight.exe`, `parsec.exe`, virtual display / ViGEm helpers.
     - `launchers`: Steam, Epic Games, Playnite, EA, Ubisoft, Battle.net, GOG, Xbox app, Riot, Rockstar, Prism, CurseForge, Overwolf, WeMod.
     - `browsers`: Chrome, Edge, Firefox, Brave, Opera, Vivaldi, Arc, Discord, Slack, Teams, Spotify, messaging apps.
     - `utilities`: OneDrive, Dropbox, GPU overlays (NVIDIA/AMD/Intel), peripheral apps (G Hub, Synapse, iCUE, SteelSeries), controller tools (DS4Windows, JoyToKey, reWASD), audio/streaming helpers, shells/runtimes (`cmd.exe`, `powershell.exe`, `node.exe`, etc.).
3. **Auto-detected candidate**:
   - Any remaining unrecognized `targetUser` process with `elapsedMinutes >= thresholdMinutes` is added/updated in `data/state.json` under `candidates` (recording `executablePath`, `windowTitle`, `firstSeen`, `lastSeen`, `maxElapsedMinutes`, `lastPid`, `currentlyRunning`).
   - Unrecognized processes under `thresholdMinutes` are still shown in the webapp's **Live** tab so you can watch or ignore them early.

## Safe handling of spaces & special characters

Game executables routinely contain spaces, hyphens, apostrophes, `&`, parentheses, brackets, `%`, `!`, and Unicode (e.g. `Duck Detective - The Ghost of Glamping.exe`, `Tom & Jerry's (Deluxe) #1 100%!.exe`). Every layer protects these characters:

- **Config (`src/config.mjs`):** Stored as JSON strings (never space-delimited). `normalizeProcessName()` preserves all legal Windows filename characters, auto-appends `.exe`, strips accidental outer quotes, extracts the filename if a full Windows path is pasted, and rejects illegal Windows filename chars (`< > : " / \ | ? *`) and control characters.
- **Process query (`src/windows-processes.mjs`):** Single PowerShell invocation outputs UTF-8 JSON (`ConvertTo-Json -Compress`) so spaces, quotes, and Unicode survive losslessly.
- **Termination:** Always passes a validated positive integer PID to `taskkill.exe /F /PID <pid>` — executable names are never interpolated into a shell command.
- **HTTP API (`src/server.mjs`):** Add/remove/ignore/watch endpoints accept `{ "name": "..." }` in the JSON request body (never URL path segments), avoiding `%`, `#`, `&`, `?`, `+` routing pitfalls.
- **Web UI (`public/js/app.js`):** All dynamic text is HTML-escaped via `esc()`. Action buttons use `data-action` and `data-name` attributes handled by delegated listeners (zero inline `onclick` string interpolation).

## Local HTTP API (`src/server.mjs`)

| Method & Path | Purpose |
| --- | --- |
| `GET /api/status` | Returns `config`, `state`, `filterCategories`, `protectedProcesses`, and `networkUrls`. |
| `POST /api/scan` | Runs a safe dry-run scan (`dryRun: true`) and refreshes live processes & candidates. |
| `POST /api/enforce` | Runs a live check (`dryRun: false`) and terminates any stale watched games. |
| `POST /api/watchlist` | Body `{ name }`: adds game to watchlist (rejects protected processes). |
| `POST /api/watchlist/remove` | Body `{ name }`: removes game from watchlist. |
| `POST /api/candidates/watch` | Body `{ name }`: promotes candidate to watchlist and removes from `candidates`. |
| `POST /api/candidates/ignore` | Body `{ name }`: moves candidate to `customIgnored` and removes from `candidates`. |
| `POST /api/candidates/dismiss` | Body `{ name }`: removes candidate from `state.candidates` without ignoring permanently. |
| `POST /api/ignored` / `/remove` | Body `{ name }`: adds or removes a custom ignored process name. |
| `PATCH /api/settings` | Updates `targetUser`, `thresholdMinutes`, `keepLogDays`, and/or `filterCategories`. |
| `POST /api/kill` | Body `{ pid, name, elapsedMinutes? }`: manual kill by integer PID (refuses protected/self). |

## Phase 1 quirks resolved in Phase 2

1. **Multi-day wraparound:** Fixed via UTC ISO-8601 `CreationDate` diff (`Math.floor((nowMs - startMs) / 60000)`).
2. **Owner mismatch & multi-instance blind spot:** Fixed by resolving exact owners via native WTS (`WTSEnumerateProcessesW` + session owner fallback) joined with `Win32_Process` (`SessionId > 0`) and killing only stale `targetUser` PIDs.
3. **41+ sequential PowerShell launches:** Fixed with one PowerShell CIM query per run.
4. **Unreachable `else` branch:** Replaced with structured reporting in `src/runner.mjs`.
5. **Headless 60-second `timeout`:** Removed from `kill_processes.bat`.
6. **Hardcoded settings:** Moved to `config.json` editable from the webapp.
7. **Generic process names (`Launcher.exe`, `Untitled.exe`):** Preserved in default `config.json` and now 1-click removable in the UI.
8. **Locale-dependent AM/PM parsing:** Replaced with locale-independent ISO-8601 UTC (`ToUniversalTime().ToString('o')`).
9. **Parent-folder log pruning:** Removed from `kill_processes_wrapper.vbs`; pruning now targets `kill_processes_logs/` using `config.keepLogDays`.
10. **Wrapper exit code discarded:** Fixed — `kill_processes_wrapper.vbs` now exits with `WScript.Quit exitCode`.
