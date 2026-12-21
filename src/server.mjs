import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CREDENTIAL_TARGET,
  DEFAULT_PUBLIC_URL_PATH,
  createAuthResolver,
  loadPublicUrl,
  readWindowsCredential,
} from './auth.mjs';
import {
  DEFAULT_CONFIG_PATH,
  REPO_ROOT,
  addToCustomIgnored,
  addToWatchlist,
  loadConfig,
  removeFromCustomIgnored,
  removeFromWatchlist,
  saveConfig,
} from './config.mjs';
import {
  PROTECTED_PROCESSES,
  getFilterCategorySummaries,
  isProtectedProcess,
} from './filters.mjs';
import { createMcpHandler } from './mcp.mjs';
import { DEFAULT_DATA_DIR, createOAuthServer } from './oauth.mjs';
import { DEFAULT_LOG_DIR, runCheck } from './runner.mjs';
import {
  DEFAULT_STATE_PATH,
  loadState,
  removeCandidateFromState,
  saveState,
} from './state.mjs';
import { killProcessByPid, listWindowsProcesses } from './windows-processes.mjs';

const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const MAX_BODY_BYTES = 128 * 1024;
export const DEFAULT_WEBAPP_LOG_PATH = path.join(DEFAULT_LOG_DIR, 'webapp.log');

/**
 * Lightweight append-only file logger for the background webapp server.
 * Rotates to `<logFilePath>.prev` once the file reaches `maxBytes`.
 * Never throws on filesystem errors so transient locks cannot crash the server.
 */
export function createWebappLogger(
  logFilePath = DEFAULT_WEBAPP_LOG_PATH,
  { maxBytes = 1024 * 1024, mirrorConsole = false, nowFn = () => Date.now() } = {},
) {
  function write(level, message, err) {
    const ts = new Date(nowFn()).toISOString();
    const detail = err ? `\n${err.stack || err.message || String(err)}` : '';
    const line = `[${ts}] [${level}] ${message}${detail}`;

    if (mirrorConsole) {
      if (level === 'ERROR') {
        console.error(line);
      } else {
        console.log(line);
      }
    }

    try {
      fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
      if (maxBytes > 0 && fs.existsSync(logFilePath)) {
        const size = fs.statSync(logFilePath).size;
        if (size >= maxBytes) {
          const prevPath = `${logFilePath}.prev`;
          try {
            fs.renameSync(logFilePath, prevPath);
          } catch {
            // If rotation fails (e.g. transient lock), continue appending
          }
        }
      }
      fs.appendFileSync(logFilePath, `${line}\n`, 'utf8');
    } catch {
      // Never crash the server due to log I/O failure
    }
  }

  return {
    logFilePath,
    info: (msg) => write('INFO', msg),
    warn: (msg, err) => write('WARN', msg, err),
    error: (msg, err) => write('ERROR', msg, err),
  };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function isLoopbackHost(host) {
  if (!host || typeof host !== 'string') return false;
  const h = host.trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function getLanUrls(port, host = '127.0.0.1') {
  const urls = [`http://localhost:${port}`];
  if (isLoopbackHost(host)) {
    return urls;
  }
  try {
    const nets = os.networkInterfaces();
    for (const addrs of Object.values(nets)) {
      for (const addr of addrs || []) {
        if (addr.family === 'IPv4' && !addr.internal) {
          urls.push(`http://${addr.address}:${port}`);
        }
      }
    }
  } catch {
    // Ignore interface lookup failures in restricted environments
  }
  return urls;
}

function verifyLiveKillTarget({ pid, expectedName, liveByPid, selfPid }) {
  if (pid === selfPid || isProtectedProcess(expectedName)) {
    return {
      ok: false,
      status: 403,
      error: `Refused to terminate protected process "${expectedName || pid}".`,
    };
  }
  if (!expectedName) {
    return {
      ok: false,
      status: 400,
      error: 'Process name is required to verify PID before termination.',
    };
  }

  const liveProc = liveByPid.get(pid);
  if (!liveProc) {
    return {
      ok: false,
      status: 409,
      error: `Process "${expectedName}" (PID ${pid}) is no longer running or cannot be verified.`,
    };
  }

  const actualName = typeof liveProc.name === 'string' ? liveProc.name.trim() : '';
  if (isProtectedProcess(actualName)) {
    return {
      ok: false,
      status: 403,
      error: `Refused to terminate protected process "${actualName}" (PID ${pid}).`,
    };
  }

  if (actualName.toLowerCase() !== expectedName.toLowerCase()) {
    return {
      ok: false,
      status: 409,
      error: `PID ${pid} mismatch: expected "${expectedName}", but live process is "${actualName || 'unknown'}" (PID may have been recycled). Refused to terminate.`,
    };
  }

  return { ok: true, actualName };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('Request body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(resolved).pipe(res);
}

/**
 * Creates the local Kill Stale Games HTTP server (does not start listening yet).
 */
export function createAppServer({
  configPath = DEFAULT_CONFIG_PATH,
  statePath = DEFAULT_STATE_PATH,
  logDir = DEFAULT_LOG_DIR,
  dataDir = DEFAULT_DATA_DIR,
  publicUrl = undefined,
  publicUrlPath = DEFAULT_PUBLIC_URL_PATH,
  getStaticTokenHash = () => readWindowsCredential(CREDENTIAL_TARGET),
  dcrMaxPerHour = undefined,
  dcrMaxClients = undefined,
  listProcesses = listWindowsProcesses,
  killProcess = killProcessByPid,
  nowFn = () => Date.now(),
  selfPid = process.pid,
} = {}) {
  const resolvedPublicUrl =
    publicUrl !== undefined ? publicUrl : loadPublicUrl(publicUrlPath);
  const oauthServer = resolvedPublicUrl
    ? createOAuthServer({
        publicUrl: resolvedPublicUrl,
        dataDir,
        nowFn,
        ...(dcrMaxPerHour !== undefined ? { dcrMaxPerHour } : {}),
        ...(dcrMaxClients !== undefined ? { dcrMaxClients } : {}),
      })
    : null;
  const authResolver = createAuthResolver({
    getStaticTokenHash,
    oauthServer,
  });
  const handleMcp = createMcpHandler({
    configPath,
    statePath,
    logDir,
    listProcesses,
    killProcess,
    verifyLiveKillTarget,
    nowFn,
    selfPid,
    authResolver,
    publicUrl: oauthServer ? oauthServer.publicUrl : null,
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (pathname === '/mcp') {
        await handleMcp(req, res);
        return;
      }

      if (
        oauthServer &&
        (pathname.startsWith('/.well-known/oauth-') || pathname.startsWith('/oauth/'))
      ) {
        const handled = await oauthServer.handleRequest(req, res, url);
        if (handled) return;
      }

      if (!pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method not allowed');
          return;
        }
        serveStatic(pathname, res);
        return;
      }

      if (method === 'GET' && pathname === '/api/status') {
        const config = loadConfig(configPath);
        const state = loadState(statePath);
        const addr = server.address();
        const activePort = typeof addr === 'object' && addr ? addr.port : config.serverPort;
        const activeHost =
          typeof addr === 'object' && addr && addr.address ? addr.address : config.bindHost;
        sendJson(res, 200, {
          ok: true,
          config,
          state,
          filterCategories: getFilterCategorySummaries(),
          protectedProcesses: [...PROTECTED_PROCESSES].sort(),
          networkUrls: getLanUrls(activePort, activeHost),
          loopbackOnly: isLoopbackHost(activeHost),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/scan') {
        const result = runCheck({
          configPath,
          statePath,
          logDir,
          dryRun: true,
          source: 'webapp-scan',
          listProcesses,
          killProcess,
          nowMs: nowFn(),
          selfPid,
        });
        sendJson(res, 200, {
          ok: true,
          config: result.config,
          state: result.state,
          runMeta: result.runMeta,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/enforce') {
        const result = runCheck({
          configPath,
          statePath,
          logDir,
          dryRun: false,
          source: 'webapp-enforce',
          listProcesses,
          killProcess,
          nowMs: nowFn(),
          selfPid,
        });
        sendJson(res, 200, {
          ok: true,
          config: result.config,
          state: result.state,
          runMeta: result.runMeta,
          killResults: result.killResults,
        });
        return;
      }

      if (method === 'POST' && (pathname === '/api/watchlist' || pathname === '/api/candidates/watch')) {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const { name, added, config } = addToWatchlist(current, body.name);
        const savedConfig = saveConfig(config, configPath);
        const updatedState = saveState(removeCandidateFromState(loadState(statePath), name), statePath);
        sendJson(res, 200, { ok: true, name, added, config: savedConfig, state: updatedState });
        return;
      }

      if (
        (method === 'POST' && pathname === '/api/watchlist/remove') ||
        (method === 'DELETE' && pathname === '/api/watchlist')
      ) {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const { name, removed, config } = removeFromWatchlist(current, body.name);
        const savedConfig = saveConfig(config, configPath);
        sendJson(res, 200, { ok: true, name, removed, config: savedConfig });
        return;
      }

      if (method === 'POST' && (pathname === '/api/ignored' || pathname === '/api/candidates/ignore')) {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const { name, added, config } = addToCustomIgnored(current, body.name);
        const savedConfig = saveConfig(config, configPath);
        const updatedState = saveState(removeCandidateFromState(loadState(statePath), name), statePath);
        sendJson(res, 200, { ok: true, name, added, config: savedConfig, state: updatedState });
        return;
      }

      if (
        (method === 'POST' && pathname === '/api/ignored/remove') ||
        (method === 'DELETE' && pathname === '/api/ignored')
      ) {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const { name, removed, config } = removeFromCustomIgnored(current, body.name);
        const savedConfig = saveConfig(config, configPath);
        sendJson(res, 200, { ok: true, name, removed, config: savedConfig });
        return;
      }

      if (method === 'POST' && pathname === '/api/candidates/dismiss') {
        const body = await readJsonBody(req);
        if (typeof body.name !== 'string' || !body.name.trim()) {
          sendJson(res, 400, { ok: false, error: 'Missing candidate name.' });
          return;
        }
        const updatedState = saveState(
          removeCandidateFromState(loadState(statePath), body.name),
          statePath,
        );
        sendJson(res, 200, { ok: true, state: updatedState });
        return;
      }

      if ((method === 'PATCH' || method === 'POST') && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const current = loadConfig(configPath);
        const merged = {
          ...current,
          ...(body.targetUser !== undefined ? { targetUser: body.targetUser } : {}),
          ...(body.thresholdMinutes !== undefined ? { thresholdMinutes: body.thresholdMinutes } : {}),
          ...(body.keepLogDays !== undefined ? { keepLogDays: body.keepLogDays } : {}),
          ...(body.filterCategories && typeof body.filterCategories === 'object'
            ? { filterCategories: { ...current.filterCategories, ...body.filterCategories } }
            : {}),
        };
        const savedConfig = saveConfig(merged, configPath);
        sendJson(res, 200, { ok: true, config: savedConfig });
        return;
      }

      if (method === 'POST' && pathname === '/api/kill') {
        const body = await readJsonBody(req);
        const pid = Number(body.pid);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!Number.isInteger(pid) || pid <= 0) {
          sendJson(res, 400, { ok: false, error: 'Valid integer PID is required.' });
          return;
        }
        if (pid === selfPid || isProtectedProcess(name)) {
          sendJson(res, 403, {
            ok: false,
            error: `Refused to terminate protected process "${name || pid}".`,
          });
          return;
        }
        if (!name) {
          sendJson(res, 400, {
            ok: false,
            error: 'Process name is required to verify PID before termination.',
          });
          return;
        }

        const snapshot = listProcesses();
        const liveByPid = new Map((snapshot?.processes || []).map((p) => [Number(p.pid), p]));
        const verification = verifyLiveKillTarget({ pid, expectedName: name, liveByPid, selfPid });
        if (!verification.ok) {
          sendJson(res, verification.status, {
            ok: false,
            error: verification.error,
          });
          return;
        }

        const outcome = killProcess(pid);
        let errorMsg = outcome?.error || null;
        if (!outcome?.ok && errorMsg && /access is denied/i.test(errorMsg)) {
          errorMsg = `${errorMsg} (Run install_elevated_autostart.bat or start_webapp_admin.bat as Administrator to force-kill processes in NickRemote's session.)`;
        }

        const prevState = loadState(statePath);
        const killEntry = {
          timestamp: new Date(nowFn()).toISOString(),
          name: name || `PID ${pid}`,
          pid,
          owner: loadConfig(configPath).targetUser,
          elapsedMinutes: Number.isFinite(Number(body.elapsedMinutes))
            ? Number(body.elapsedMinutes)
            : null,
          source: 'webapp-manual',
          ok: Boolean(outcome?.ok),
          error: errorMsg,
        };
        const nextLive = outcome?.ok
          ? (prevState.liveProcesses || []).filter((p) => p.pid !== pid)
          : prevState.liveProcesses || [];
        const nextOther = outcome?.ok
          ? (prevState.otherUserWatched || []).filter((p) => p.pid !== pid)
          : prevState.otherUserWatched || [];
        const nextState = saveState(
          {
            ...prevState,
            liveProcesses: nextLive,
            otherUserWatched: nextOther,
            killHistory: [killEntry, ...(prevState.killHistory || [])].slice(0, 200),
          },
          statePath,
        );
        sendJson(res, outcome?.ok ? 200 : 500, {
          ok: Boolean(outcome?.ok),
          error: errorMsg,
          kill: killEntry,
          state: nextState,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/kill-all') {
        const body = await readJsonBody(req);
        const targets = Array.isArray(body.targets) ? body.targets : [];
        if (targets.length === 0) {
          sendJson(res, 400, { ok: false, error: 'No target processes provided.' });
          return;
        }

        const prevState = loadState(statePath);
        const targetUser = loadConfig(configPath).targetUser;
        const nowIso = new Date(nowFn()).toISOString();
        const snapshot = listProcesses();
        const liveByPid = new Map((snapshot?.processes || []).map((p) => [Number(p.pid), p]));
        const killedPids = new Set();
        const results = [];

        for (const t of targets) {
          const pid = Number(t?.pid);
          const name = typeof t?.name === 'string' ? t.name.trim() : '';
          if (!Number.isInteger(pid) || pid <= 0) continue;

          const verification = verifyLiveKillTarget({ pid, expectedName: name, liveByPid, selfPid });
          if (!verification.ok) {
            results.push({
              timestamp: nowIso,
              name: name || `PID ${pid}`,
              pid,
              owner: targetUser,
              elapsedMinutes: Number.isFinite(Number(t?.elapsedMinutes))
                ? Number(t.elapsedMinutes)
                : null,
              source: 'webapp-manual-all',
              ok: false,
              error: verification.error,
            });
            continue;
          }

          const outcome = killProcess(pid);
          let errorMsg = outcome?.error || null;
          if (!outcome?.ok && errorMsg && /access is denied/i.test(errorMsg)) {
            errorMsg = `${errorMsg} (Run install_elevated_autostart.bat or start_webapp_admin.bat as Administrator to force-kill processes in NickRemote's session.)`;
          }
          if (outcome?.ok) killedPids.add(pid);

          results.push({
            timestamp: nowIso,
            name: name || `PID ${pid}`,
            pid,
            owner: targetUser,
            elapsedMinutes: Number.isFinite(Number(t?.elapsedMinutes))
              ? Number(t.elapsedMinutes)
              : null,
            source: 'webapp-manual-all',
            ok: Boolean(outcome?.ok),
            error: errorMsg,
          });
        }

        const nextState = saveState(
          {
            ...prevState,
            liveProcesses: (prevState.liveProcesses || []).filter((p) => !killedPids.has(p.pid)),
            otherUserWatched: (prevState.otherUserWatched || []).filter(
              (p) => !killedPids.has(p.pid),
            ),
            killHistory: [...results, ...(prevState.killHistory || [])].slice(0, 200),
          },
          statePath,
        );

        const killedCount = results.filter((r) => r.ok).length;
        const failedCount = results.length - killedCount;
        const firstError = results.find((r) => !r.ok)?.error || null;
        sendJson(res, failedCount > 0 && killedCount === 0 ? 500 : 200, {
          ok: failedCount === 0,
          killedCount,
          failedCount,
          error: firstError,
          results,
          state: nextState,
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Unknown API endpoint.' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message || 'Bad request.' });
    }
  });

  return server;
}

/**
 * Terminates any OTHER running `node.exe` process executing this repo's `src/server.mjs`
 * so re-running the webapp (or Task Scheduler's `KillStaleGamesWebapp`) cleanly restarts it.
 */
export function stopExistingServerInstances({
  selfPid = process.pid,
  scriptPath = fileURLToPath(import.meta.url),
} = {}) {
  const safePath = scriptPath.replace(/'/g, "''");
  const ps = [
    `$self = ${Number(selfPid)}`,
    `$target = '${safePath}'.ToLowerInvariant()`,
    `$procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue`,
    `foreach ($p in $procs) {`,
    `  if ([int]$p.ProcessId -eq $self) { continue }`,
    `  $cmd = [string]$p.CommandLine`,
    `  if ($cmd -and ($cmd.ToLowerInvariant().Contains($target) -or $cmd.ToLowerInvariant() -like '*kill_processes*src\\server.mjs*')) {`,
    `    Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue`,
    `  }`,
    `}`,
  ].join('; ');

  spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { encoding: 'utf8', timeout: 10_000, windowsHide: true },
  );
}

/**
 * Starts listening on `(port, host)`, retrying briefly on `EADDRINUSE` so a freshly
 * terminated previous instance has time to release the TCP socket.
 */
export function listenWithRetry(server, { port, host, maxAttempts = 15, delayMs = 200 } = {}) {
  return new Promise((resolve, reject) => {
    let attempts = 0;

    const tryListen = () => {
      attempts++;
      const onError = (err) => {
        server.off('listening', onListening);
        if (err && err.code === 'EADDRINUSE' && attempts < maxAttempts) {
          setTimeout(tryListen, delayMs);
          return;
        }
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    };

    tryListen();
  });
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  const args = new Set(process.argv.slice(2));
  const shouldRestart = args.has('--restart');
  const logger = createWebappLogger(DEFAULT_WEBAPP_LOG_PATH, { mirrorConsole: true });
  const config = loadConfig();
  const port = Number(process.env.PORT) || config.serverPort || 8787;
  const host = process.env.HOST || config.bindHost || '127.0.0.1';
  const server = createAppServer();

  logger.info(
    `Starting Kill Stale Games webapp (pid=${process.pid}, host=${host}, port=${port}, restart=${shouldRestart})`,
  );

  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception in webapp server; exiting for restart.', err);
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    logger.error('Unhandled promise rejection in webapp server; exiting for restart.', err);
    process.exit(1);
  });

  const handleSignal = (signal) => {
    logger.info(`Received ${signal}; shutting down webapp server.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('exit', (code) => {
    logger.info(`Webapp server process exiting (pid=${process.pid}, code=${code}).`);
  });

  if (shouldRestart) {
    stopExistingServerInstances();
  }

  listenWithRetry(server, {
    port,
    host,
    maxAttempts: shouldRestart ? 15 : 1,
    delayMs: 200,
  })
    .then(() => {
      server.on('error', (err) => {
        logger.error('HTTP server runtime error.', err);
      });
      const urls = getLanUrls(port, host);
      logger.info(`Kill Stale Games webapp is running: ${urls.join(', ')}`);
      console.log('Press Ctrl+C to stop.');
    })
    .catch((err) => {
      if (err && err.code === 'EADDRINUSE') {
        logger.warn(`Kill Stale Games webapp is already running on port ${port}.`);
        process.exit(0);
      }
      logger.error(`Failed to start webapp server: ${err.message}`, err);
      process.exit(1);
    });
}
