# AGENTS.md

Kill Stale Games (`kill_stale_games`, local folder `kill_processes`): a Windows Task Scheduler utility
and local webapp that terminates stale games running 180+ minutes under `NickRemote`, auto-detects
unrecognized long-running games, and lets the user monitor running watched games, force-kill them, and
manage the watchlist and ignore filters from any browser on the PC or home Wi-Fi. Zero external npm
dependencies.

The work goes in phases; do one phase at a time and stop for the user's check.

## Status

- Phase 1 (project structure, agent docs, baseline tests, Git/GitHub setup; no behavior changes): done.
- Phase 2 (modernize to Node.js `.mjs` core + local webapp + auto-detection + elevated auto-start + fix all 10 Phase 1 quirks): done and live on this PC.
  - Replaced legacy `.bat` loop with a fast Node.js core (`src/`) + single-call PowerShell native WTS/CIM
    query (`src/windows-processes.mjs`), keeping `kill_processes_wrapper.vbs` and `kill_processes.bat` at
    the exact same paths so the existing Windows Task Scheduler enforcer runs with zero manual edits
    (verified live: scanned 259 processes / 98 `NickRemote` processes in ~744 ms).
  - Extracted all settings, the 41-game watchlist, and `customIgnored` into `config.json` (git-tracked)
    and runtime state (`lastRun`, `candidates`, `liveProcesses`, `otherUserWatched`, `killHistory`) into
    `data/state.json` (git-ignored).
  - Fixed all 10 documented Phase 1 quirks: multi-day elapsed-time wraparound, per-user owner & multi-instance
    matching, 41x sequential PowerShell spawns, dead `else` branch, 60-second headless `timeout`, hardcoded
    config, locale-dependent AM/PM parsing, legacy parent-folder log pruning, and wrapper exit code propagation.
  - Added auto-detection for unrecognized `NickRemote` processes running >= `thresholdMinutes`, with
    5 toggleable built-in ignore categories (Windows system + `C:\Windows\` path rule, Sunshine/streaming,
    game launchers/stores, browsers/chat, utilities/drivers), a custom ignore list (already populated with
    16 background apps the user ignored), and a hardcoded non-killable safety blocklist (`PROTECTED_PROCESSES`).
  - Added a zero-dependency local webapp (`src/server.mjs` + `public/`) served at `http://localhost:8787`
    and home Wi-Fi LAN (`http://192.168.1.111:8787`), with:
    - **Running Watchlist** default tab: detects running watched games immediately from 0 minutes onward
      (with elapsed time, progress bar, countdown to auto-kill, **Force Kill**, and **Force Kill All**),
      plus a separate section for watched games running under other/unknown accounts.
    - **Candidates**, **Watchlist** (running games highlighted at top), **Live**, and **Filters & Settings** tabs.
  - Set up elevated hidden auto-start at Windows login via Task Scheduler task `KillStaleGamesWebapp`
    (`RunLevel Highest`, `Author` = `_Nick`, no UAC prompts after one-time setup via
    `install_elevated_autostart.bat`), with rerunnable `--restart` support, `webapp.log` logging,
    and Task Scheduler `RestartOnFailure` (999 retries, 1-minute interval).
  - **2026-12-19 reliability hardening** (`facd269`): diagnosed silent webapp exit (last started Dec 13,
    nothing on `:8787`, no crash trace because `start_webapp_hidden.vbs` was fire-and-forget with no log).
    Added `createWebappLogger()` in `src/server.mjs` writing to `kill_processes_logs/webapp.log`
    (auto-rotates to `webapp.log.prev` at 1 MB) + `uncaughtException`/`unhandledRejection`/signal/exit
    logging, updated `start_webapp_hidden.vbs` to wait (`True`) and propagate exit code, updated
    `start_webapp.bat` to propagate exit code and avoid hidden `pause`, and updated
    `install_elevated_autostart.bat` to set `RestartCount 999`, `RestartInterval 1m`,
    `MultipleInstances IgnoreNew`, and `Author = _Nick`.
  - **2026-12-19 custom domain / Cloudflare Tunnel & remote-safety hardening:**
    - Switched `bindHost` to loopback-only `127.0.0.1` (`config.json`, `src/config.mjs`, `src/server.mjs`)
      and updated Settings URL display so LAN IPs are no longer advertised when loopback-bound.
    - Added `cloudflared.exe` to `PROTECTED_PROCESSES` (`src/filters.mjs`) and added server-side live
      PID-to-name verification (`verifyLiveKillTarget`) in `POST /api/kill` and `POST /api/kill-all` to
      reject missing names (`400`), recycled-PID mismatches / missing PIDs (`409`), and spoofed names
      targeting protected processes (`403`).
    - Fixed `install_elevated_autostart.bat` (`-MultipleInstances IgnoreNew` + `Stop-ScheduledTask`
      before restart), verified live elevated task (`Author=_Nick`, `RestartCount=999`, `PT1M`,
      `IgnoreNew`) listening strictly on `127.0.0.1:8787` (no `0.0.0.0:8787`), verified `302`
      redirect to Cloudflare Access on `/` and all 16 `/api/*` routes on the custom domain via the
      existing `home-pc` `cloudflared` tunnel (`http://127.0.0.1:8787`, Host header override empty),
      and verified end-to-end One-time PIN login from both PC browser and phone cellular.

  - **2026-12-21 MCP endpoint + dual auth (static bearer OR OAuth 2.1, `fd23ab8`):**
    - Added zero-dependency Streamable HTTP MCP server (`src/mcp.mjs`) mounted at `/mcp` in `src/server.mjs`
      supporting protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` (`GET /mcp` →
      `405 Allow: POST`; `DELETE /mcp` → `204`), with 11 full read+write tools (`games:read`: `get_status`,
      `scan_processes`; `games:write`: `enforce_stale_games`, `kill_process`, `kill_processes`,
      `add_to_watchlist`, `remove_from_watchlist`, `add_to_ignored`, `remove_from_ignored`,
      `dismiss_candidate`, `update_settings`) preserving `PROTECTED_PROCESSES` and live PID-to-name checks.
    - Added dual auth (`src/auth.mjs`, `src/oauth.mjs`, `src/mint-token.mjs`, `src/revoke-oauth.mjs`):
      - **Static bearer token:** `scrypt` hash stored in Windows Credential Manager
        (`kill-stale-games:token-hash`); `npm run mint-token` mints/rotates and copies plaintext directly
        to clipboard via `clip.exe` without printing it. Grants full `games:read games:write`.
      - **OAuth 2.1:** canonical public origin in git-ignored `data/public_url.txt`; RFC 9728
        (`/.well-known/oauth-protected-resource` + `.../mcp`), RFC 8414
        (`/.well-known/oauth-authorization-server`), rate-limited/capped RFC 7591 DCR
        (`POST /oauth/register`), optional `data/oauth_static_client.json` fallback, mandatory PKCE `S256`
        on PIN-gated `/oauth/authorize` (CSRF-protected consent screen, `games:read` default + `games:write`
        explicit opt-in, no `form-action` CSP directive), audience-bound HS256 JWTs
        (`data/oauth_signing_key.txt`), server-side scope enforcement (`403 insufficient_scope`), and
        rotating SHA-256-hashed refresh tokens (`data/oauth_store.json`) with family-wide reuse revocation.
      - **Instant OAuth revocation (static bearer unaffected):** run `npm run revoke-oauth` (deletes
        `data/oauth_signing_key.txt` + `data/oauth_store.json`) and restart `KillStaleGamesWebapp`.
    - **Cloudflare Access layout (live 2026-12-21):** whole-host Nick-only One-time PIN app gates `/`,
      `/api/*`, and `/oauth/authorize`; `AI bypass` apps cover `/mcp` and the 3 OAuth machine paths
      (`/.well-known/oauth-*`, `/oauth/token`, `/oauth/register`).
    - **Verification (2026-12-21):** 9/9 new tests in `tests/mcp-oauth.test.mjs` + 23/23 other core tests
      pass (note: `tests/config.test.mjs` has 1 expected mismatch against uncommitted live `config.json`
      `thresholdMinutes: 120`). Verified live on the custom domain: `/`, `/api/status`, `/oauth/authorize`
      → `302` to Access PIN; both RFC 9728 paths + RFC 8414 → `200` JSON; `/oauth/token` → `401`;
      `/oauth/register` `{}` → `400`; `/mcp` unauthenticated → `401` with `resource_metadata`; `GET /mcp`
      → `405 Allow: POST`; `/mcp` with live static bearer token → `200` (`tools/list` = 11 tools).
      **Untested in Gemini web UI** until Nick completes the browser OAuth flow on the custom domain.

### Where work picks up next

- Save the static bearer token from your clipboard into your password manager and clear your clipboard.
- Connect the custom domain `/mcp` endpoint in Gemini (`gemini.google.com` custom MCP) to verify the
  browser PIN + `Approve Kill Stale Games MCP` consent flow end-to-end.
- Future Phase 3 ideas (only if requested): promote common user-ignored Windows/Epic/OneDrive helpers
  into the built-in filter lists, or add an in-app log viewer.

## Two Windows Scheduled Tasks (both are used)

1. **Existing `kill_processes_wrapper.vbs` task** (keep enabled): runs on a schedule to automatically
   enforce the 180-minute limit, terminate stale `NickRemote` games, record auto-detected candidates,
   write logs into `kill_processes_logs/`, and prune logs older than `keepLogDays`.
2. **`KillStaleGamesWebapp` task** (registered by `install_elevated_autostart.bat`, `RunLevel Highest`
   at logon): launches `start_webapp_hidden.vbs` → `start_webapp.bat --restart` → `src/server.mjs --restart`
   so the local web dashboard runs hidden as Administrator (required on Windows to read `NickRemote`'s
   separate session owners and allow **Force Kill** from the webapp). Re-running this task kills any
   previous `src/server.mjs` instance and restarts fresh.

## Layout

- `kill_processes_wrapper.vbs`: Task Scheduler enforcer entrypoint (kept at original path). Creates
  `kill_processes_logs/`, runs `kill_processes.bat` hidden with stdout+stderr redirected to a timestamped
  log file, and propagates its exit code via `WScript.Quit`.
- `kill_processes.bat`: thin CRLF shim locating `node.exe` (`PATH` or `C:\Program Files\nodejs\node.exe`)
  and running `src/cli.mjs` with no 60-second timeout.
- `start_webapp.bat` / `start_webapp_hidden.vbs`: visible and hidden launchers for `src/server.mjs`
  (default to `--restart`; `start_webapp_hidden.vbs` waits on `start_webapp.bat` and propagates its exit
  code so Task Scheduler tracks `Running` state and triggers `RestartOnFailure` on non-zero exits).
- `start_webapp_admin.bat`: one-off UAC launcher to restart the webapp elevated.
- `install_elevated_autostart.bat`: one-time UAC setup that removes any non-elevated Startup shortcut,
  registers `KillStaleGamesWebapp` (`RunLevel Highest`, `Author` = `_Nick`, `MultipleInstances IgnoreNew`,
  `RestartCount 999`, `RestartInterval 1m`) in Task Scheduler, stops any prior instance, and starts it immediately.
- `scripts/autostart.mjs`: non-elevated Windows Startup folder shortcut manager
  (`npm run autostart:install` / `autostart:remove` / `autostart:status`).
- `config.json`: editable JSON configuration (`watchlist`, `targetUser`, `thresholdMinutes`, `keepLogDays`,
  `serverPort`, `bindHost`, `filterCategories`, `customIgnored`). Git-tracked.
- `data/` (git-ignored):
  - `data/state.json`: runtime state (`lastRun`, `candidates`, `liveProcesses`, `otherUserWatched`, `killHistory`).
  - `data/public_url.txt`: canonical public origin (`https://<custom domain>`, no trailing slash) used for OAuth `issuer`, `resource` (`<origin>/mcp`), `aud`, and `resource_metadata`.
  - `data/oauth_signing_key.txt`: auto-generated 48-byte HS256 signing key for OAuth access tokens.
  - `data/oauth_store.json`: registered DCR clients, SHA-256-hashed refresh tokens (never plaintext), and revoked token families.
  - `data/oauth_static_client.json` (optional): pre-configured static `client_id` / `client_secret` (or `client_secret_hash`) + `redirect_uris` fallback.
- `kill_processes_logs/`: timestamped enforcer run logs (`kill_process_YYYYMMDD_HHMMSS.log`) and
  persistent webapp log (`webapp.log`, rotates to `webapp.log.prev` at 1 MB). Git-ignored.
- `src/`:
  - `filters.mjs`: hardcoded `PROTECTED_PROCESSES` safety blocklist + 5 built-in ignore categories +
    `classifyIgnoredProcess()`.
  - `config.mjs`: load/validate/atomic-save `config.json`, `normalizeProcessName()` (safely preserves
    spaces, hyphens, apostrophes, `&`, parens, brackets, `%`, `!`, Unicode; strips pasted quotes/paths),
    watchlist & customIgnored helpers.
  - `state.mjs`: load/atomic-save `data/state.json`, candidate merging & kill history retention (newest 200).
  - `evaluator.mjs`: pure process matcher (owner check, full multi-day UTC elapsed minutes, multi-instance
    PID handling, `otherUserWatched` reporting, precedence: watchlist → protected/ignored → candidate).
  - `windows-processes.mjs`: single PowerShell 5.1 native WTS (`WTSEnumerateProcessesW` + session
    fallback) + CIM `Win32_Process` (`SessionId > 0`) + `MainWindowTitle` UTF-8 JSON snapshot (~585ms),
    elevation check warning if cross-session owners are unreadable, graceful `Get-Process` fallback,
    safe kill-by-integer-PID (`taskkill /F /PID`), and `kill_processes_logs/` log pruner.
  - `runner.mjs`: orchestrates scheduled checks and dry-run scans, formats human-readable log reports.
  - `cli.mjs`: CLI entrypoint (`--dry-run`, `--source <name>`).
  - `auth.mjs`: scrypt static bearer hashing/verification, Windows Credential Manager (`CredReadW`/`CredWriteW`),
    `data/public_url.txt` loader, dual-auth resolver, and RFC 9728 `WWW-Authenticate` builder.
  - `oauth.mjs`: self-contained OAuth 2.1 AS (RFC 9728/8414/7591 DCR, optional static client, PKCE S256,
    CSRF consent screen, HS256 audience-bound JWTs, rotating SHA-256 refresh tokens with family revocation).
  - `mcp.mjs`: zero-dependency Streamable HTTP MCP handler at `/mcp` with 11 read/write tools and scope checks.
  - `mint-token.mjs` / `revoke-oauth.mjs`: CLIs (`npm run mint-token`, `npm run revoke-oauth`).
  - `server.mjs`: zero-dependency `node:http` server serving `public/`, JSON API (`/api/*`), `/mcp`, and
    OAuth 2.1 endpoints, `createWebappLogger()` (`kill_processes_logs/webapp.log` + crash/signal/exit
    handlers), plus `stopExistingServerInstances()` and `listenWithRetry()` for `--restart`.
- `public/`: dark-mode, phone-friendly webapp (`index.html`, `css/app.css`, `js/app.js`). Uses delegated
  event handlers and `esc()` escaping everywhere (never inline `onclick` with process names).
- `docs/how-it-works.md`: technical architecture, API reference, special-character safety, filter rules,
  and Phase 1 → Phase 2 changelog. **Read before changing core behavior.**
- `tests/`: `node:test` unit, integration, HTTP API, MCP/OAuth dual-auth, and wrapper tests (38 tests).

## Working rules

- Ask before deviating from what the user asked for in the current phase.
- **Task Scheduler stability.** Windows Task Scheduler points directly to `kill_processes_wrapper.vbs`
  and `start_webapp_hidden.vbs` in this local folder (`kill_processes`). Keep those paths and contracts
  intact unless the user explicitly approves updating the scheduled tasks.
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
- **Restarting the live webapp after backend edits.** Changes under `public/` take effect on browser
  refresh, while changes under `src/` require restarting the running `KillStaleGamesWebapp` instance
  (re-run `KillStaleGamesWebapp` in Task Scheduler or `start_webapp_admin.bat`).
- **MCP & dual auth (do not regress).**
  - Keep `/mcp` gated by dual auth (static `scrypt` bearer token in Windows Credential Manager `kill-stale-games:token-hash`, OR audience-bound OAuth 2.1 HS256 JWT). Keep `/`, `/api/*`, and `/oauth/authorize` behind whole-host Cloudflare Access Nick-only PIN; only `/mcp`, `/.well-known/oauth-*`, `/oauth/token`, and `/oauth/register` use the `AI bypass` policy.
  - Keep `games:read` as the default OAuth grant and `games:write` as opt-in on `/oauth/authorize`, enforced server-side (`READ_TOOLS` in `src/mcp.mjs` — any unlisted tool requires `games:write`).
  - Never add `form-action 'self'` to `/oauth/authorize`'s `Content-Security-Policy` (blocks Chromium/Edge OAuth callback redirects).
  - Never commit `data/`, bearer tokens/hashes, OAuth keys/stores, or the custom domain hostname.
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
- Cross-session Windows privileges: `NickRemote` runs in its own interactive session (e.g., Session 1)
  separate from `nickw` (Session 2). Non-elevated processes in Session 2 cannot read Session 1 owners
  or call `taskkill` on Session 1 PIDs; running the webapp elevated via `KillStaleGamesWebapp` solves this.

## Decided: do not raise again

- Local PC-hosted webapp bound to loopback (`127.0.0.1:8787`), reachable remotely on the custom domain
  via the existing `home-pc` Cloudflare Tunnel behind Cloudflare Access (no cloud hosting, no open router ports).
- Auto-detection pre-filters all 5 categories by default (Windows system, Sunshine/streaming, game launchers/stores,
  browsers/chat, background utilities/drivers), with per-category toggles and custom ignore overrides in the UI.
- Node.js (`.mjs`) core + single PowerShell process-query helper launched by the existing `kill_processes_wrapper.vbs`.
- Elevated Windows Task Scheduler logon task (`KillStaleGamesWebapp`) for zero-UAC-prompt auto-start and cross-session control.
