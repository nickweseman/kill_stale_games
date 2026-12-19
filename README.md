# Kill Stale Games

A Windows Task Scheduler utility and local webapp that force-closes watched games left running for **180+ minutes** under `NickRemote`, shows running watched games immediately with one-click **Force Kill**, and automatically detects new unrecognized games running past the limit so you can add or ignore them with one tap.

## Quick start

Zero third-party dependencies (requires Node.js):

```bash
npm start              # Launch the local webapp (http://localhost:8787, loopback-only)
npm run scan           # Run a safe dry-run scan (lists matches & candidates without killing anything)
npm run check          # Run one full enforcement check
npm test               # Run the automated test suite (node:test)
```

### Auto-starting the webapp with Windows

- **Recommended (elevated, zero UAC prompts after setup):** double-click `install_elevated_autostart.bat` once and approve the single UAC prompt. This registers an elevated Windows Task Scheduler logon task (`KillStaleGamesWebapp`) so the webapp starts silently as Administrator at every Windows login — enabling cross-session `NickRemote` owner inspection and **Force Kill**. Re-running `KillStaleGamesWebapp` cleanly kills any existing webapp instance and starts a fresh one.
- **Manual launchers:** double-click `start_webapp_admin.bat` (restarts elevated), `start_webapp.bat` (visible console), or `start_webapp_hidden.vbs` (hidden background).
- **Non-elevated Startup shortcut (alternative):** `npm run autostart:install` / `npm run autostart:remove` / `npm run autostart:status`.

## Features

- **Running Watchlist (Immediate Detection):** See any watched game running under `NickRemote` from **0 minutes onward** with live elapsed time, progress bar toward the 180-minute limit, countdown, **Force Kill**, and **Force Kill All**. Also surfaces watched games running under other/unknown Windows accounts so testing is transparent.
- **Easy Watchlist Management:** Add or remove games from any browser on your PC (`http://localhost:8787`) or remotely on your phone via the custom domain (Cloudflare Tunnel + Cloudflare Access). Spaces, hyphens, apostrophes, `&`, parentheses, `%`, `!`, Unicode, and pasted full Windows paths are handled safely. Running watched games are highlighted at the top of the list.
- **Auto-Detected Game Candidates:** Any unrecognized process owned by `NickRemote` running for 3+ hours (that isn't a known Windows system process, `sunshine.exe`, game launcher/store, browser/chat app, or background utility) shows up in the **Candidates** inbox with one-click **+ Watch**, **Ignore**, or **Dismiss**.
- **Live Process View:** Inspect what `NickRemote` is running right now to add new games or ignore apps before they even reach 3 hours.
- **Hardcoded Safety Guardrails:** Core Windows processes (`explorer.exe`, `svchost.exe`, `csrss.exe`, etc.), `sunshine.exe`, and `cloudflared.exe` can never be added to the watchlist or terminated, and manual **Force Kill** verifies the live PID's process name on the server before calling `taskkill`.
- **Two Complementary Scheduled Tasks:**
  1. `kill_processes_wrapper.vbs` (your existing periodic enforcer task): runs on its schedule to automatically kill stale games, detect candidates, and write/prune logs in `kill_processes_logs/`.
  2. `KillStaleGamesWebapp`: keeps the local web dashboard running elevated in the background.

## Project layout

- `kill_processes_wrapper.vbs` → `kill_processes.bat` → `src/cli.mjs`: scheduled enforcement entrypoint.
- `install_elevated_autostart.bat` / `start_webapp_admin.bat` / `start_webapp_hidden.vbs` / `start_webapp.bat` → `src/server.mjs` + `public/`: local dark-mode webapp (`http://localhost:8787`).
- `config.json`: watchlist, threshold, target account, log retention, filter category toggles, and `customIgnored`.
- `data/state.json`: live scan results, detected candidates, and recent kill history (git-ignored).
- `kill_processes_logs/`: timestamped scheduled run logs and persistent `webapp.log` (git-ignored).
- `src/`: modular Node.js core (`config.mjs`, `filters.mjs`, `state.mjs`, `evaluator.mjs`, `windows-processes.mjs`, `runner.mjs`, `cli.mjs`, `server.mjs`).
- `docs/how-it-works.md`: architecture, API endpoints, filtering rules, and Phase 1 → Phase 2 fixes.
- `AGENTS.md`: guide for AI coding agents (`CLAUDE.md` points to it).

## History

### Remote access & security hardening (2026-12-19)
- Bound the webapp strictly to loopback (`127.0.0.1:8787`) and exposed it remotely on the custom domain via the existing Cloudflare Tunnel protected by Cloudflare Access (covering `/` and all `/api/*` routes).
- Added `cloudflared.exe` to `PROTECTED_PROCESSES` and added server-side live PID-to-name verification in `/api/kill` and `/api/kill-all` to reject recycled-PID mismatches and spoofed names.
- Updated Settings to display loopback-only URLs when bound to `127.0.0.1`.

### Reliability update (2026-12-19)
- Added persistent `kill_processes_logs/webapp.log` logging (1 MB rotation to `.prev`) and crash/signal/exit handlers in `src/server.mjs`.
- Updated `start_webapp_hidden.vbs`, `start_webapp.bat`, and `install_elevated_autostart.bat` so `KillStaleGamesWebapp` tracks the live server, auto-restarts on failure (`RestartCount 999`, `RestartInterval 1m`), and sets Task Scheduler `Author` to `_Nick`.

### Phase 2 (2026-12-12)
- Modernized core checker to Node.js (`.mjs`) + single-call PowerShell native WTS/CIM process snapshot while keeping `kill_processes_wrapper.vbs` intact for Task Scheduler.
- Fixed all 10 Phase 1 quirks (multi-day 24h wraparound, per-user & multi-instance PID handling, 41x PowerShell spawns, dead `else` branch, 60-second headless wait, hardcoded config, locale-sensitive AM/PM math, parent-folder pruning, exit code propagation).
- Added auto-detection for unrecognized `NickRemote` games running >= 3 hours with categorized ignore filters (Windows system, Sunshine, launchers/stores, browsers/chat, utilities/drivers) and hardcoded safety blocklist.
- Built local dark-mode webapp (`http://localhost:8787` / home LAN) with **Running Watchlist** (immediate 0-minute detection, progress bars, **Force Kill** & **Force Kill All**), **Candidates**, **Watchlist**, **Live**, and **Filters & Settings** tabs.
- Added elevated rerunnable Windows Task Scheduler auto-start (`install_elevated_autostart.bat` → `KillStaleGamesWebapp`).

### Phase 1 (2026-12-12)
- Initialized repo structure, `AGENTS.md`, `docs/how-it-works.md`, and baseline tests around the original `.bat` + `.vbs` scripts with zero behavior changes.
