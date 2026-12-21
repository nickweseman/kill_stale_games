import {
  RESOURCE_SCOPES,
  SCOPE_READ,
  SCOPE_WRITE,
  buildWwwAuthenticate,
} from './auth.mjs';
import {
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
import { runCheck } from './runner.mjs';
import { loadState, removeCandidateFromState, saveState } from './state.mjs';

const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set([
  '2025-11-25',
  DEFAULT_PROTOCOL_VERSION,
  '2025-03-26',
  '2024-11-05',
]);

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_INTERNAL_ERROR = -32603;

const MAX_MCP_BODY_BYTES = 256 * 1024;

export const READ_TOOLS = new Set(['get_status', 'scan_processes']);

export function requiredScopeForTool(toolName) {
  return READ_TOOLS.has(toolName) ? SCOPE_READ : SCOPE_WRITE;
}

const TOOL_DEFINITIONS = [
  {
    name: 'get_status',
    description:
      'Get current Kill Stale Games configuration (watchlist, custom ignored processes, thresholdMinutes, targetUser, filter categories), last scan summary, currently tracked liveProcesses, otherUserWatched, auto-detected candidates, and recent killHistory.',
    inputSchema: {
      type: 'object',
      properties: {
        killHistoryLimit: {
          type: 'integer',
          minimum: 0,
          maximum: 200,
          description: 'Max number of recent killHistory entries to return (default 20).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'scan_processes',
    description:
      'Run a live dry-run process scan on the PC without killing anything. Updates state and returns running watched games, other-user watched games, and auto-detected long-running candidates.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'enforce_stale_games',
    description:
      'Run live enforcement now: scan processes, terminate watched games owned by targetUser running at or above thresholdMinutes, prune old logs, and return kill results.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'kill_process',
    description:
      'Force-kill a single running process by integer PID and exact executable name. Verifies live PID-to-name match and refuses protected Windows/streaming/tunnel processes.',
    inputSchema: {
      type: 'object',
      properties: {
        pid: { type: 'integer', minimum: 1, description: 'Windows process ID (integer).' },
        name: {
          type: 'string',
          minLength: 1,
          description: 'Expected executable filename (e.g. "Cuphead.exe") for recycled-PID verification.',
        },
        elapsedMinutes: {
          type: 'number',
          description: 'Optional elapsed minutes to record in killHistory.',
        },
      },
      required: ['pid', 'name'],
      additionalProperties: false,
    },
  },
  {
    name: 'kill_processes',
    description:
      'Force-kill multiple running processes in one call. Each target requires integer pid and exact executable name; protected processes and mismatched PIDs are refused.',
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              pid: { type: 'integer', minimum: 1 },
              name: { type: 'string', minLength: 1 },
              elapsedMinutes: { type: 'number' },
            },
            required: ['pid', 'name'],
            additionalProperties: false,
          },
        },
      },
      required: ['targets'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_to_watchlist',
    description:
      'Add a game executable name to the auto-kill watchlist (and remove it from customIgnored/candidates if present). Refuses protected processes.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Executable name (e.g. "Hollow Knight.exe").' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_from_watchlist',
    description: 'Remove an executable name from the auto-kill watchlist.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Executable name to remove.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_to_ignored',
    description:
      'Add an executable name to customIgnored so auto-detection ignores it (and remove it from watchlist/candidates if present).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Executable name to ignore.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_from_ignored',
    description: 'Remove an executable name from customIgnored.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Executable name to un-ignore.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'dismiss_candidate',
    description: 'Dismiss an auto-detected candidate from state without adding it to watchlist or customIgnored.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Candidate executable name to dismiss.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_settings',
    description:
      'Update Kill Stale Games settings: targetUser, thresholdMinutes (1–10080), keepLogDays (1–365), and/or filterCategories booleans.',
    inputSchema: {
      type: 'object',
      properties: {
        targetUser: { type: 'string', minLength: 1 },
        thresholdMinutes: { type: 'integer', minimum: 1, maximum: 10080 },
        keepLogDays: { type: 'integer', minimum: 1, maximum: 365 },
        filterCategories: {
          type: 'object',
          additionalProperties: { type: 'boolean' },
        },
      },
      additionalProperties: false,
    },
  },
];

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message, data) {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function toolJson(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError,
  };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_MCP_BODY_BYTES) {
        req.destroy();
        reject(new Error('Request body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Creates the Streamable HTTP MCP handler for `/mcp`.
 */
export function createMcpHandler({
  configPath,
  statePath,
  logDir,
  listProcesses,
  killProcess,
  verifyLiveKillTarget,
  nowFn,
  selfPid,
  authResolver,
  publicUrl = null,
}) {
  function executeTool(name, args) {
    const a = args && typeof args === 'object' ? args : {};

    switch (name) {
      case 'get_status': {
        const config = loadConfig(configPath);
        const state = loadState(statePath);
        const limit = Number.isInteger(Number(a.killHistoryLimit))
          ? Math.max(0, Math.min(200, Number(a.killHistoryLimit)))
          : 20;
        return toolJson({
          config,
          state: {
            ...state,
            killHistory: (state.killHistory || []).slice(0, limit),
          },
          filterCategories: getFilterCategorySummaries(),
          protectedProcesses: [...PROTECTED_PROCESSES].sort(),
        });
      }

      case 'scan_processes': {
        const result = runCheck({
          configPath,
          statePath,
          logDir,
          dryRun: true,
          source: 'mcp-scan',
          listProcesses,
          killProcess,
          nowMs: nowFn(),
          selfPid,
        });
        return toolJson({
          runMeta: result.runMeta,
          liveProcesses: result.state.liveProcesses,
          otherUserWatched: result.state.otherUserWatched,
          candidates: Object.values(result.state.candidates || {}),
        });
      }

      case 'enforce_stale_games': {
        const result = runCheck({
          configPath,
          statePath,
          logDir,
          dryRun: false,
          source: 'mcp-enforce',
          listProcesses,
          killProcess,
          nowMs: nowFn(),
          selfPid,
        });
        return toolJson({
          runMeta: result.runMeta,
          killResults: result.killResults,
          liveProcesses: result.state.liveProcesses,
          otherUserWatched: result.state.otherUserWatched,
        });
      }

      case 'kill_process': {
        const pid = Number(a.pid);
        const expectedName = typeof a.name === 'string' ? a.name.trim() : '';
        if (!Number.isInteger(pid) || pid <= 0) {
          return toolJson({ ok: false, error: 'Valid integer pid is required.' }, true);
        }
        if (pid === selfPid || isProtectedProcess(expectedName)) {
          return toolJson(
            { ok: false, error: `Refused to terminate protected process "${expectedName || pid}".` },
            true,
          );
        }
        if (!expectedName) {
          return toolJson(
            { ok: false, error: 'Process name is required to verify PID before termination.' },
            true,
          );
        }

        const snapshot = listProcesses();
        const liveByPid = new Map((snapshot?.processes || []).map((p) => [Number(p.pid), p]));
        const verification = verifyLiveKillTarget({ pid, expectedName, liveByPid, selfPid });
        if (!verification.ok) {
          return toolJson({ ok: false, error: verification.error }, true);
        }

        const outcome = killProcess(pid);
        const errorMsg = outcome?.error || null;
        const prevState = loadState(statePath);
        const killEntry = {
          timestamp: new Date(nowFn()).toISOString(),
          name: expectedName,
          pid,
          owner: loadConfig(configPath).targetUser,
          elapsedMinutes: Number.isFinite(Number(a.elapsedMinutes))
            ? Number(a.elapsedMinutes)
            : null,
          source: 'mcp-manual',
          ok: Boolean(outcome?.ok),
          error: errorMsg,
        };
        saveState(
          {
            ...prevState,
            liveProcesses: outcome?.ok
              ? (prevState.liveProcesses || []).filter((p) => p.pid !== pid)
              : prevState.liveProcesses || [],
            otherUserWatched: outcome?.ok
              ? (prevState.otherUserWatched || []).filter((p) => p.pid !== pid)
              : prevState.otherUserWatched || [],
            killHistory: [killEntry, ...(prevState.killHistory || [])].slice(0, 200),
          },
          statePath,
        );
        return toolJson({ ok: Boolean(outcome?.ok), kill: killEntry, error: errorMsg }, !outcome?.ok);
      }

      case 'kill_processes': {
        const targets = Array.isArray(a.targets) ? a.targets : [];
        if (targets.length === 0) {
          return toolJson({ ok: false, error: 'At least one target is required.' }, true);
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
          const expectedName = typeof t?.name === 'string' ? t.name.trim() : '';
          if (!Number.isInteger(pid) || pid <= 0) {
            results.push({
              timestamp: nowIso,
              name: expectedName || String(t?.pid ?? ''),
              pid: Number.isFinite(pid) ? pid : null,
              owner: targetUser,
              elapsedMinutes: null,
              source: 'mcp-manual-all',
              ok: false,
              error: 'Valid integer pid is required.',
            });
            continue;
          }
          const verification = verifyLiveKillTarget({ pid, expectedName, liveByPid, selfPid });
          if (!verification.ok) {
            results.push({
              timestamp: nowIso,
              name: expectedName || `PID ${pid}`,
              pid,
              owner: targetUser,
              elapsedMinutes: Number.isFinite(Number(t?.elapsedMinutes))
                ? Number(t.elapsedMinutes)
                : null,
              source: 'mcp-manual-all',
              ok: false,
              error: verification.error,
            });
            continue;
          }
          const outcome = killProcess(pid);
          if (outcome?.ok) killedPids.add(pid);
          results.push({
            timestamp: nowIso,
            name: expectedName,
            pid,
            owner: targetUser,
            elapsedMinutes: Number.isFinite(Number(t?.elapsedMinutes))
              ? Number(t.elapsedMinutes)
              : null,
            source: 'mcp-manual-all',
            ok: Boolean(outcome?.ok),
            error: outcome?.error || null,
          });
        }

        saveState(
          {
            ...prevState,
            liveProcesses: (prevState.liveProcesses || []).filter((p) => !killedPids.has(p.pid)),
            otherUserWatched: (prevState.otherUserWatched || []).filter((p) => !killedPids.has(p.pid)),
            killHistory: [...results, ...(prevState.killHistory || [])].slice(0, 200),
          },
          statePath,
        );

        const killedCount = results.filter((r) => r.ok).length;
        const failedCount = results.length - killedCount;
        return toolJson(
          { ok: failedCount === 0, killedCount, failedCount, results },
          failedCount > 0 && killedCount === 0,
        );
      }

      case 'add_to_watchlist': {
        const current = loadConfig(configPath);
        const { name: normalized, added, config } = addToWatchlist(current, a.name);
        const saved = saveConfig(config, configPath);
        saveState(removeCandidateFromState(loadState(statePath), normalized), statePath);
        return toolJson({ ok: true, name: normalized, added, watchlistCount: saved.watchlist.length });
      }

      case 'remove_from_watchlist': {
        const current = loadConfig(configPath);
        const { name: normalized, removed, config } = removeFromWatchlist(current, a.name);
        const saved = saveConfig(config, configPath);
        return toolJson({ ok: true, name: normalized, removed, watchlistCount: saved.watchlist.length });
      }

      case 'add_to_ignored': {
        const current = loadConfig(configPath);
        const { name: normalized, added, config } = addToCustomIgnored(current, a.name);
        const saved = saveConfig(config, configPath);
        saveState(removeCandidateFromState(loadState(statePath), normalized), statePath);
        return toolJson({
          ok: true,
          name: normalized,
          added,
          customIgnoredCount: saved.customIgnored.length,
        });
      }

      case 'remove_from_ignored': {
        const current = loadConfig(configPath);
        const { name: normalized, removed, config } = removeFromCustomIgnored(current, a.name);
        const saved = saveConfig(config, configPath);
        return toolJson({
          ok: true,
          name: normalized,
          removed,
          customIgnoredCount: saved.customIgnored.length,
        });
      }

      case 'dismiss_candidate': {
        if (typeof a.name !== 'string' || !a.name.trim()) {
          return toolJson({ ok: false, error: 'Missing candidate name.' }, true);
        }
        const updated = saveState(removeCandidateFromState(loadState(statePath), a.name), statePath);
        return toolJson({
          ok: true,
          dismissed: a.name.trim(),
          remainingCandidates: Object.keys(updated.candidates || {}).length,
        });
      }

      case 'update_settings': {
        const current = loadConfig(configPath);
        const merged = {
          ...current,
          ...(a.targetUser !== undefined ? { targetUser: a.targetUser } : {}),
          ...(a.thresholdMinutes !== undefined ? { thresholdMinutes: a.thresholdMinutes } : {}),
          ...(a.keepLogDays !== undefined ? { keepLogDays: a.keepLogDays } : {}),
          ...(a.filterCategories && typeof a.filterCategories === 'object'
            ? { filterCategories: { ...current.filterCategories, ...a.filterCategories } }
            : {}),
        };
        const saved = saveConfig(merged, configPath);
        return toolJson({
          ok: true,
          targetUser: saved.targetUser,
          thresholdMinutes: saved.thresholdMinutes,
          keepLogDays: saved.keepLogDays,
          filterCategories: saved.filterCategories,
        });
      }

      default:
        return null;
    }
  }

  return async function handleMcp(req, res) {
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'GET') {
      res.writeHead(405, { Allow: 'POST', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    if (method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, DELETE', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const auth = authResolver.authenticate(req);
    if (!auth.ok) {
      sendJson(
        res,
        401,
        { error: 'unauthorized', reason: auth.reason || 'invalid_token' },
        {
          'WWW-Authenticate': buildWwwAuthenticate({
            publicUrl,
            scope: RESOURCE_SCOPES.join(' '),
          }),
        },
      );
      return;
    }

    let message;
    try {
      const raw = await readRawBody(req);
      message = JSON.parse(raw);
    } catch {
      sendJson(res, 400, rpcError(null, JSONRPC_PARSE_ERROR, 'Parse error'));
      return;
    }

    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') {
      sendJson(res, 400, rpcError(null, JSONRPC_INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request'));
      return;
    }

    const { id, method: rpcMethod, params } = message;

    // Notifications (no id) get 202 Accepted with no body
    if (id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }

    if (typeof rpcMethod !== 'string') {
      sendJson(res, 200, rpcError(id, JSONRPC_INVALID_REQUEST, 'Missing method'));
      return;
    }

    if (rpcMethod === 'initialize') {
      const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = SUPPORTED_VERSIONS.has(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      sendJson(
        res,
        200,
        rpcResult(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'kill-stale-games', version: '2.0.0' },
        }),
      );
      return;
    }

    if (rpcMethod === 'ping') {
      sendJson(res, 200, rpcResult(id, {}));
      return;
    }

    if (rpcMethod === 'tools/list') {
      const allowed = TOOL_DEFINITIONS.filter((t) => auth.scopes.has(requiredScopeForTool(t.name)));
      sendJson(res, 200, rpcResult(id, { tools: allowed }));
      return;
    }

    if (rpcMethod === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name : '';
      const toolDef = TOOL_DEFINITIONS.find((t) => t.name === toolName);
      if (!toolDef) {
        sendJson(res, 200, rpcError(id, JSONRPC_INVALID_PARAMS, `Unknown tool: ${toolName}`));
        return;
      }

      const neededScope = requiredScopeForTool(toolName);
      if (!auth.scopes.has(neededScope)) {
        sendJson(
          res,
          403,
          rpcError(id, JSONRPC_INVALID_REQUEST, `Insufficient scope: requires ${neededScope}`),
          {
            'WWW-Authenticate': buildWwwAuthenticate({
              publicUrl,
              error: 'insufficient_scope',
              scope: neededScope,
            }),
          },
        );
        return;
      }

      try {
        const result = executeTool(toolName, params?.arguments);
        sendJson(res, 200, rpcResult(id, result));
      } catch (err) {
        sendJson(res, 200, rpcResult(id, toolJson({ ok: false, error: err.message || 'Tool failed.' }, true)));
      }
      return;
    }

    sendJson(res, 200, rpcError(id, JSONRPC_METHOD_NOT_FOUND, `Method not found: ${rpcMethod}`));
  };
}
