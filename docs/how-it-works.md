# How Kill Stale Games Works (Phase 2)

Technical reference for the modernized Node.js core, Windows process adapter, auto-detection filter engine, local webapp, and Windows Task Scheduler tasks. Read this before modifying core behavior.

## Architecture overview

```
Scheduled Enforcer Task (existing Task Scheduler job — keep enabled)
  └─ kill_processes_wrapper.vbs   (hidden, logs stdout+stderr to kill_processes_logs/, propagates exit code)
       └─ kill_processes.bat      (finds node.exe in PATH or C:\Program Files\nodejs\node.exe)
            └─ src/cli.mjs
                 └─ src/runner.mjs ──► src/windows-processes.mjs (1 PowerShell WTS+CIM query + kill by PID)
                      ├─ reads  config.json
                      ├─ writes data/state.json (candidates, liveProcesses, otherUserWatched, killHistory, lastRun)
                      └─ prunes kill_processes_logs/kill_process_*.log (> keepLogDays)

Elevated Webapp Task (`KillStaleGamesWebapp` — registered by install_elevated_autostart.bat, Author=_Nick)
  └─ start_webapp_hidden.vbs (waits & propagates exit code for Task Scheduler RestartOnFailure: 1m / 999x)
       └─ start_webapp.bat --restart
            └─ src/server.mjs --restart (kills any prior server.mjs instance, retries bind on 127.0.0.1:8787)
                 ├─ logs lifecycle & crashes to kill_processes_logs/webapp.log (1 MB rotation to .prev)
                 ├─ serves public/ (index.html, css/app.css, js/app.js)
                 ├─ exposes /api/* reading/writing config.json + data/state.json and triggering scans/kills
                 └─ reached remotely on the custom domain via the PC's Cloudflare Tunnel behind Cloudflare Access
```

## Configuration & runtime data

| File | Tracked in Git? | Purpose |
| --- | --- | --- |
| `config.json` | Yes | Watchlist (41 default games), `targetUser` (`NickRemote`), `thresholdMinutes` (`180`), `keepLogDays` (`7`), `serverPort` (`8787`), `bindHost` (`127.0.0.1`), `filterCategories`, `customIgnored`. |
| `data/state.json` | No | `lastRun` metadata, `candidates` map (auto-detected unrecognized games), `liveProcesses` snapshot, `otherUserWatched` (watched games running under other/unknown Windows accounts), `killHistory` (newest 200). |
| `kill_processes_logs/kill_process_YYYYMMDD_HHMMSS.log` | No | Timestamped output captured by `kill_processes_wrapper.vbs`. Pruned automatically to `keepLogDays`. |
| `kill_processes_logs/webapp.log` | No | Persistent startup, signal, error, and crash log written by `src/server.mjs` (auto-rotates to `webapp.log.prev` at 1 MB; untouched by enforcer log pruning). |

Both `config.json` and `data/state.json` are written atomically (`write temp file` + `fs.renameSync`) so concurrent scheduled runs and webapp edits cannot corrupt files.

## Process evaluation & auto-detection rules (`src/evaluator.mjs` & `src/filters.mjs`)

For every running Windows process in interactive sessions (`SessionId > 0`):

- **Non-target-user processes** (`owner` does not match `config.targetUser`, or `owner` is `null` when non-elevated):
  - Never queued for automatic termination.
  - If the filename matches `config.watchlist`, recorded in `otherUserWatched` so the **Running Watchlist** tab surfaces it clearly (and warns if elevation is needed).
- **Target-user processes** (`owner` matches `config.targetUser` case-insensitively on the bare username after `DOMAIN\`):
  1. **Exact watchlist match** (case-insensitive on `.exe` filename):
     - If in `PROTECTED_PROCESSES` (`sunshine.exe`, `cloudflared.exe`, `explorer.exe`, `svchost.exe`, `csrss.exe`, etc.) or `pid === selfPid`: **never killed** (`blockedKills` + warning).
     - Else if `elapsedMinutes >= thresholdMinutes`: queued in `toKill` (`status: 'stale-watched'`) and terminated strictly by **integer PID** (`taskkill.exe /F /PID <pid>`).
     - Else: recorded immediately from 0 minutes onward in `watchedUnderThreshold` / `liveProcesses` (`status: 'watched'`) so it shows up immediately in **Running Watchlist** and highlighted in **Watchlist**.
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

## Cross-session elevation on Windows

`NickRemote` runs in its own Windows session (e.g., Session 1 via Sunshine) separate from the desktop user `nickw` (e.g., Session 2). Windows prevents non-elevated processes in Session 2 from reading process owners or calling `taskkill` on PIDs in Session 1.

- `src/windows-processes.mjs` checks whether the process is elevated; if not elevated and processes in other sessions have `owner === null`, it attaches an actionable warning banner.
- `install_elevated_autostart.bat` registers `KillStaleGamesWebapp` in Task Scheduler with `RunLevel Highest` (`AtLogOn`) so the webapp launches elevated and hidden after every reboot with zero UAC prompts.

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
| `GET /api/status` | Returns `config`, `state`, `filterCategories`, `protectedProcesses`, `networkUrls`, and `loopbackOnly`. |
| `POST /api/scan` | Runs a safe dry-run scan (`dryRun: true`) and refreshes live processes, running watched games, & candidates. |
| `POST /api/enforce` | Runs a live check (`dryRun: false`) and terminates any stale watched games. |
| `POST /api/watchlist` | Body `{ name }`: adds game to watchlist (rejects protected processes). |
| `POST /api/watchlist/remove` | Body `{ name }`: removes game from watchlist. |
| `POST /api/candidates/watch` | Body `{ name }`: promotes candidate to watchlist and removes from `candidates`. |
| `POST /api/candidates/ignore` | Body `{ name }`: moves candidate to `customIgnored` and removes from `candidates`. |
| `POST /api/candidates/dismiss` | Body `{ name }`: removes candidate from `state.candidates` without ignoring permanently. |
| `POST /api/ignored` / `/remove` | Body `{ name }`: adds or removes a custom ignored process name. |
| `PATCH /api/settings` | Updates `targetUser`, `thresholdMinutes`, `keepLogDays`, and/or `filterCategories`. |
| `POST /api/kill` | Body `{ pid, name, elapsedMinutes? }`: manual Force Kill by integer PID (verifies live PID matches `name`, refuses protected/self/mismatched PIDs; updates `liveProcesses` & `otherUserWatched` immediately). |
| `POST /api/kill-all` | Body `{ targets: [{ pid, name, elapsedMinutes? }] }`: batch Force Kill by PIDs (verifies each live PID matches `name`, refuses protected/self/mismatched PIDs; updates state immediately). |

## Phase 1 quirks resolved in Phase 2

1. **Multi-day wraparound:** Fixed via UTC ISO-8601 `CreationDate` diff (`Math.floor((nowMs - startMs) / 60000)`).
2. **Owner mismatch & multi-instance blind spot:** Fixed by resolving exact owners via native WTS (`WTSEnumerateProcessesW` + session owner fallback) joined with `Win32_Process` (`SessionId > 0`) and killing only stale `targetUser` PIDs.
3. **41+ sequential PowerShell launches:** Fixed with one PowerShell WTS+CIM query per run (~585–744 ms).
4. **Unreachable `else` branch:** Replaced with structured reporting in `src/runner.mjs`.
5. **Headless 60-second `timeout`:** Removed from `kill_processes.bat`.
6. **Hardcoded settings:** Moved to `config.json` editable from the webapp.
7. **Generic process names (`Launcher.exe`, `Untitled.exe`):** Preserved in default `config.json` and now 1-click removable in the UI.
8. **Locale-dependent AM/PM parsing:** Replaced with locale-independent ISO-8601 UTC (`ToUniversalTime().ToString('o')`).
9. **Parent-folder log pruning:** Removed from `kill_processes_wrapper.vbs`; pruning now targets `kill_processes_logs/` using `config.keepLogDays`.
10. **Wrapper exit code discarded:** Fixed — `kill_processes_wrapper.vbs` now exits with `WScript.Quit exitCode`.
