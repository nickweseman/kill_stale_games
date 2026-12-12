# Kill Stale Games

A Windows Task Scheduler utility that periodically checks a list of game executables and force-closes any that have been running for **180 minutes or longer** under the `NickRemote` account.

## Project layout

- `kill_processes_wrapper.vbs`: hidden launcher invoked by Windows Task Scheduler. Creates timestamped logs in `kill_processes_logs/` and deletes logs older than 7 days.
- `kill_processes.bat`: checks each configured game executable's runtime and terminates stale processes via `taskkill`.
- `kill_processes_logs/`: runtime output logs (`kill_process_YYYYMMDD_HHMMSS.log`, git-ignored).
- `docs/how-it-works.md`: technical reference covering execution flow, full watchlist, quoting rules, and known quirks.
- `tests/`: automated test suite (`node:test`) that runs both scripts in isolated sandboxes with mocked system commands.
- `AGENTS.md`: guide for AI coding agents (`CLAUDE.md` points to it).

## Running tests

Requires Node.js (no `npm install` needed — zero external dependencies):

```bash
npm test
```

Tests run in temporary directories with stubbed `powershell`, `taskkill`, and `timeout` binaries so they never inspect or terminate real processes and never touch `kill_processes_logs/`.

## How it runs in production

Windows Task Scheduler runs `kill_processes_wrapper.vbs` in this folder (hidden, no console window):

1. Ensures `kill_processes_logs/` exists next to the wrapper.
2. Prunes `kill_process_*.log` files older than 7 days.
3. Launches `kill_processes.bat` hidden and appends both stdout and stderr to `kill_processes_logs/kill_process_YYYYMMDD_HHMMSS.log`.

Because Task Scheduler points directly to `kill_processes_wrapper.vbs`, keep that filename and folder path intact unless you update the scheduled task at the same time.

## Updating the watched game list

In Phase 1, the game list lives on the `set "processList=..."` line in `kill_processes.bat`:

- Wrap executable names containing spaces in double quotes (e.g., `"Rayman Legends.exe"`).
- Include the `.exe` extension and avoid duplicate entries.
- Run `npm test` after editing to verify quoting, duplicates, and execution behavior.

## History

### Phase 1 (2026-12-12)
- Turned the standalone `.bat` + `.vbs` scripts into a versioned, agent-ready project (`nickweseman/kill_stale_games`) with zero behavior changes to the live scripts.
- Added `AGENTS.md`, `CLAUDE.md`, `README.md`, `docs/how-it-works.md`, `.gitignore`, `.gitattributes`, `package.json`, and an automated `node:test` suite covering script integrity, batch time/kill logic, and VBScript logging/pruning.
