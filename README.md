# Kill Stale Games

A Windows Task Scheduler utility and local webapp that force-closes watched games left running for **180+ minutes** under `NickRemote`, and automatically detects new unrecognized games running past the limit so you can add or ignore them with one tap.

## Quick start

Zero third-party dependencies (requires Node.js):

```bash
npm start              # Launch the local webapp (http://localhost:8787 + home Wi-Fi LAN URL)
npm run autostart:install  # Add hidden auto-start shortcut to Windows Startup folder
npm run autostart:remove   # Remove Windows Startup shortcut
npm run scan           # Run a safe dry-run scan (lists matches & candidates without killing anything)
npm run check          # Run one full enforcement check
npm test               # Run the automated test suite (node:test)
```

You can also double-click `start_webapp.bat` (visible console) or `start_webapp_hidden.vbs` (hidden background).

## Features

- **Easy Watchlist Management:** Add or remove games from any browser on your PC or phone (over home Wi-Fi). Spaces, hyphens, apostrophes, `&`, parentheses, `%`, `!`, Unicode, and pasted full Windows paths are handled safely.
- **Auto-Detected Game Candidates:** Any unrecognized process owned by `NickRemote` running for 3+ hours (that isn't a known Windows system process, `sunshine.exe`, game launcher/store, browser/chat app, or background utility) shows up in the **Candidates** inbox with one-click **+ Watch**, **Ignore**, or **Dismiss**.
- **Live Process View:** Inspect what `NickRemote` is running right now to add new games or ignore apps before they even reach 3 hours.
- **Hardcoded Safety Guardrails:** Core Windows processes (`explorer.exe`, `svchost.exe`, `csrss.exe`, etc.) and `sunshine.exe` can never be added to the watchlist or terminated.
- **Task Scheduler Compatible:** Keeps `kill_processes_wrapper.vbs` at the exact original path, runs hidden with timestamped logs in `kill_processes_logs/`, prunes logs per `keepLogDays`, and propagates exit codes.

## Project layout

- `kill_processes_wrapper.vbs` → `kill_processes.bat` → `src/cli.mjs`: scheduled enforcement entrypoint.
- `start_webapp.bat` → `src/server.mjs` + `public/`: local dark-mode webapp (`http://localhost:8787`).
- `config.json`: watchlist, threshold, target account, log retention, and filter category settings.
- `data/state.json`: live scan results, detected candidates, and recent kill history (git-ignored).
- `kill_processes_logs/`: timestamped scheduled run logs (git-ignored).
- `src/`: modular Node.js core (`config.mjs`, `filters.mjs`, `state.mjs`, `evaluator.mjs`, `windows-processes.mjs`, `runner.mjs`, `cli.mjs`, `server.mjs`).
- `docs/how-it-works.md`: architecture, API endpoints, filtering rules, and Phase 1 → Phase 2 fixes.
- `AGENTS.md`: guide for AI coding agents (`CLAUDE.md` points to it).

## History

### Phase 2 (2026-12-12)
- Modernized core checker to Node.js (`.mjs`) + single-call PowerShell CIM process snapshot while keeping `kill_processes_wrapper.vbs` intact for Task Scheduler.
- Fixed all 10 Phase 1 quirks (multi-day 24h wraparound, per-user & multi-instance PID handling, 41x PowerShell spawns, dead `else` branch, 60-second headless wait, hardcoded config, locale-sensitive AM/PM math, parent-folder pruning, exit code propagation).
- Added auto-detection for unrecognized `NickRemote` games running >= 3 hours with categorized ignore filters (Windows system, Sunshine, launchers/stores, browsers/chat, utilities/drivers) and hardcoded safety blocklist.
- Built local dark-mode webapp (`http://localhost:8787` / home LAN) for one-click watchlist, candidate, filter, and settings management.

### Phase 1 (2026-12-12)
- Initialized repo structure, `AGENTS.md`, `docs/how-it-works.md`, and baseline tests around the original `.bat` + `.vbs` scripts with zero behavior changes.
