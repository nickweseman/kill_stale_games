import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  RESOURCE_SCOPES,
  SCOPE_OFFLINE,
  SCOPE_READ,
  SCOPE_WRITE,
  getClientIp,
} from './auth.mjs';
import { REPO_ROOT, atomicWriteJson } from './config.mjs';

export const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'data');

const ACCESS_TOKEN_TTL_SEC = 3600;
const REFRESH_TOKEN_TTL_SEC = 30 * 24 * 3600;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const CSRF_TTL_MS = 15 * 60 * 1000;
const DCR_WINDOW_MS = 60 * 60 * 1000;
const DCR_MAX_PER_HOUR = 20;
const DCR_MAX_CLIENTS = 50;
const DCR_UNUSED_PRUNE_MS = 24 * 60 * 60 * 1000;
const MAX_FORM_BYTES = 64 * 1024;

const SUPPORTED_SCOPES = new Set([SCOPE_READ, SCOPE_WRITE, SCOPE_OFFLINE]);
const SUPPORTED_AUTH_METHODS = new Set(['none', 'client_secret_post', 'client_secret_basic']);

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function sha256Base64Url(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('base64url');
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readRawBody(req, maxBytes = MAX_FORM_BYTES) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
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

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function sendHtml(res, status, html) {
  // Deliberately omit `form-action 'self'` so Chromium/Edge allows the 302 OAuth callback redirect
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  });
  res.end(html);
}

function isValidRedirectUri(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2000) return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.hash) return false;
  if (parsed.protocol === 'https:') return Boolean(parsed.hostname);
  if (parsed.protocol === 'http:') {
    const h = parsed.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  }
  return false;
}

function normalizeScopeList(rawScope) {
  if (typeof rawScope !== 'string' || !rawScope.trim()) {
    return [SCOPE_READ];
  }
  const seen = new Set();
  const out = [];
  for (const part of rawScope.trim().split(/\s+/)) {
    if (SUPPORTED_SCOPES.has(part) && !seen.has(part)) {
      seen.add(part);
      out.push(part);
    }
  }
  if (!seen.has(SCOPE_READ)) {
    out.unshift(SCOPE_READ);
  }
  return out;
}

function signJwtHs256(payload, signingKey) {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', signingKey).update(data, 'utf8').digest('base64url');
  return `${data}.${sig}`;
}

function verifyJwtHs256(token, signingKey) {
  if (typeof token !== 'string') return { ok: false, reason: 'invalid_token' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'invalid_token' };
  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_token' };
  }
  if (!header || header.alg !== 'HS256' || !payload || typeof payload !== 'object') {
    return { ok: false, reason: 'invalid_token' };
  }
  const expectedSig = crypto
    .createHmac('sha256', signingKey)
    .update(`${headerB64}.${payloadB64}`, 'utf8')
    .digest('base64url');
  if (!timingSafeEqualStr(sigB64, expectedSig)) {
    return { ok: false, reason: 'invalid_signature' };
  }
  return { ok: true, payload };
}

function createEmptyStore() {
  return {
    version: 1,
    clients: {},
    refreshTokens: {},
    revokedFamilies: {},
  };
}

/**
 * Self-contained OAuth 2.1 Authorization Server for Kill Stale Games MCP.
 * Supports RFC 9728, RFC 8414, rate-limited/capped RFC 7591 DCR, optional static client,
 * mandatory PKCE S256, CSRF-protected consent, audience-bound HS256 JWTs, and rotating
 * SHA-256-hashed refresh tokens with family-wide reuse revocation.
 */
export function createOAuthServer({
  publicUrl,
  dataDir = DEFAULT_DATA_DIR,
  nowFn = () => Date.now(),
  dcrMaxPerHour = DCR_MAX_PER_HOUR,
  dcrMaxClients = DCR_MAX_CLIENTS,
} = {}) {
  if (!publicUrl || typeof publicUrl !== 'string') {
    return null;
  }
  const canonicalOrigin = new URL(publicUrl).origin;
  const resourceUrl = `${canonicalOrigin}/mcp`;
  const signingKeyPath = path.join(dataDir, 'oauth_signing_key.txt');
  const storePath = path.join(dataDir, 'oauth_store.json');
  const staticClientPath = path.join(dataDir, 'oauth_static_client.json');

  const authCodes = new Map();
  const dcrHitsByIp = new Map();

  function loadOrCreateSigningKey() {
    if (fs.existsSync(signingKeyPath)) {
      const existing = fs.readFileSync(signingKeyPath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    fs.mkdirSync(dataDir, { recursive: true });
    const fresh = crypto.randomBytes(48).toString('base64url');
    fs.writeFileSync(signingKeyPath, `${fresh}\n`, { encoding: 'utf8', mode: 0o600 });
    return fresh;
  }

  function loadStore() {
    if (!fs.existsSync(storePath)) return createEmptyStore();
    try {
      const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      return {
        version: 1,
        clients: raw?.clients && typeof raw.clients === 'object' ? raw.clients : {},
        refreshTokens:
          raw?.refreshTokens && typeof raw.refreshTokens === 'object' ? raw.refreshTokens : {},
        revokedFamilies:
          raw?.revokedFamilies && typeof raw.revokedFamilies === 'object'
            ? raw.revokedFamilies
            : {},
      };
    } catch {
      return createEmptyStore();
    }
  }

  function saveStore(store) {
    atomicWriteJson(storePath, store);
  }

  function loadStaticClient() {
    if (!fs.existsSync(staticClientPath)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(staticClientPath, 'utf8'));
      if (!raw || typeof raw.client_id !== 'string' || !raw.client_id.trim()) return null;
      const secretHash =
        typeof raw.client_secret_hash === 'string' && raw.client_secret_hash.trim()
          ? raw.client_secret_hash.trim()
          : typeof raw.client_secret === 'string' && raw.client_secret.trim()
            ? sha256Hex(raw.client_secret.trim())
            : null;
      const redirectUris = Array.isArray(raw.redirect_uris)
        ? raw.redirect_uris.filter(isValidRedirectUri)
        : [];
      return {
        client_id: raw.client_id.trim(),
        client_name:
          typeof raw.client_name === 'string' && raw.client_name.trim()
            ? raw.client_name.trim()
            : 'Static OAuth Client',
        redirect_uris: redirectUris,
        token_endpoint_auth_method: secretHash ? 'client_secret_post' : 'none',
        client_secret_hash: secretHash,
        dynamic: false,
      };
    } catch {
      return null;
    }
  }

  function findClient(clientId, store) {
    if (typeof clientId !== 'string' || !clientId.trim()) return null;
    const staticClient = loadStaticClient();
    if (staticClient && staticClient.client_id === clientId) {
      return staticClient;
    }
    return store.clients[clientId] || null;
  }

  function clientAllowsRedirect(client, redirectUri) {
    if (!isValidRedirectUri(redirectUri)) return false;
    if (Array.isArray(client.redirect_uris) && client.redirect_uris.length > 0) {
      return client.redirect_uris.includes(redirectUri);
    }
    // Static client with empty redirect_uris allows Google OAuth redirect URLs for its client_id
    if (!client.dynamic) {
      const parsed = new URL(redirectUri);
      return (
        parsed.protocol === 'https:' &&
        parsed.hostname === 'oauth-redirect.googleusercontent.com'
      );
    }
    return false;
  }

  function mintCsrfToken(clientId, redirectUri, codeChallenge) {
    const exp = nowFn() + CSRF_TTL_MS;
    const nonce = crypto.randomBytes(16).toString('base64url');
    const payload = `${exp}.${nonce}`;
    const sig = crypto
      .createHmac('sha256', loadOrCreateSigningKey())
      .update(`${payload}|${clientId}|${redirectUri}|${codeChallenge}`, 'utf8')
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  function verifyCsrfToken(token, clientId, redirectUri, codeChallenge) {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [expStr, nonce, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp < nowFn() || !nonce) return false;
    const expected = crypto
      .createHmac('sha256', loadOrCreateSigningKey())
      .update(`${expStr}.${nonce}|${clientId}|${redirectUri}|${codeChallenge}`, 'utf8')
      .digest('base64url');
    return timingSafeEqualStr(sig, expected);
  }

  function revokeFamily(store, familyId) {
    const nowIso = new Date(nowFn()).toISOString();
    store.revokedFamilies[familyId] = nowIso;
    for (const entry of Object.values(store.refreshTokens)) {
      if (entry.family_id === familyId && !entry.revoked_at) {
        entry.revoked_at = nowIso;
      }
    }
  }

  function issueTokens({ store, client, scopeStr, familyId }) {
    const nowMs = nowFn();
    const nowSec = Math.floor(nowMs / 1000);
    const signingKey = loadOrCreateSigningKey();

    const accessToken = signJwtHs256(
      {
        iss: canonicalOrigin,
        sub: 'nick',
        aud: resourceUrl,
        scope: scopeStr,
        client_id: client.client_id,
        client_name: client.client_name || client.client_id,
        fam: familyId,
        iat: nowSec,
        exp: nowSec + ACCESS_TOKEN_TTL_SEC,
        jti: crypto.randomBytes(12).toString('base64url'),
      },
      signingKey,
    );

    const rawRefreshToken = `ksgr_${crypto.randomBytes(32).toString('base64url')}`;
    const refreshHash = sha256Hex(rawRefreshToken);
    store.refreshTokens[refreshHash] = {
      family_id: familyId,
      client_id: client.client_id,
      client_name: client.client_name || client.client_id,
      scope: scopeStr,
      resource: resourceUrl,
      created_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + REFRESH_TOKEN_TTL_SEC * 1000).toISOString(),
      used_at: null,
      revoked_at: null,
    };

    if (store.clients[client.client_id]) {
      store.clients[client.client_id].last_used_at = new Date(nowMs).toISOString();
    }

    saveStore(store);

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SEC,
      refresh_token: rawRefreshToken,
      scope: scopeStr,
    };
  }

  function verifyAccessToken(token) {
    if (!fs.existsSync(signingKeyPath)) {
      return { ok: false, reason: 'oauth_not_initialized' };
    }
    const signingKey = fs.readFileSync(signingKeyPath, 'utf8').trim();
    if (!signingKey) return { ok: false, reason: 'oauth_not_initialized' };

    const verified = verifyJwtHs256(token, signingKey);
    if (!verified.ok) return verified;

    const payload = verified.payload;
    const nowSec = Math.floor(nowFn() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return { ok: false, reason: 'token_expired' };
    }
    if (payload.iss !== canonicalOrigin) {
      return { ok: false, reason: 'invalid_issuer' };
    }
    if (payload.aud !== resourceUrl) {
      return { ok: false, reason: 'invalid_audience' };
    }

    const store = loadStore();
    if (payload.fam && store.revokedFamilies[payload.fam]) {
      return { ok: false, reason: 'token_revoked' };
    }

    const scopes = new Set(
      String(payload.scope || '')
        .trim()
        .split(/\s+/)
        .filter((s) => RESOURCE_SCOPES.includes(s)),
    );

    return {
      ok: true,
      clientId: payload.client_id,
      clientName: payload.client_name || payload.client_id,
      familyId: payload.fam || null,
      scopes,
    };
  }

  function authenticateTokenClient(req, params, client) {
    let providedId = params.get('client_id') || '';
    let providedSecret = params.get('client_secret') || '';

    const authHeader = req.headers?.authorization;
    if (typeof authHeader === 'string' && /^Basic\s+/i.test(authHeader.trim())) {
      try {
        const decoded = Buffer.from(authHeader.trim().slice(6).trim(), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx >= 0) {
          providedId = decodeURIComponent(decoded.slice(0, idx));
          providedSecret = decodeURIComponent(decoded.slice(idx + 1));
        }
      } catch {
        return false;
      }
    }

    if (providedId && providedId !== client.client_id) return false;
    if (client.client_secret_hash) {
      if (!providedSecret) return false;
      return timingSafeEqualStr(sha256Hex(providedSecret), client.client_secret_hash);
    }
    return true;
  }

  function validateResourceParam(rawResource) {
    if (!rawResource) return { ok: true, resource: resourceUrl };
    const trimmed = String(rawResource).trim().replace(/\/+$/, '');
    if (trimmed === resourceUrl || trimmed === canonicalOrigin) {
      return { ok: true, resource: resourceUrl };
    }
    return { ok: false };
  }

  function renderConsentHtml({ client, redirectUri, state, codeChallenge, resource, requestedScopes, csrf }) {
    const redirectHost = new URL(redirectUri).host;
    const writeRequested = requestedScopes.includes(SCOPE_WRITE);
    const offlineRequested = requestedScopes.includes(SCOPE_OFFLINE);
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Approve Kill Stale Games MCP</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f1419; color: #e7edf3; margin: 0; padding: 24px; display: flex; justify-content: center; }
    .card { max-width: 460px; width: 100%; background: #18202a; border: 1px solid #2b3847; border-radius: 12px; padding: 24px; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 16px; color: #a7b6c6; line-height: 1.45; font-size: 14px; }
    .meta { background: #10161d; border: 1px solid #263240; border-radius: 8px; padding: 12px; margin-bottom: 16px; font-size: 13px; }
    .meta div { margin: 4px 0; }
    .scope { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border: 1px solid #2b3847; border-radius: 8px; margin-bottom: 10px; background: #121922; }
    .scope input { margin-top: 3px; }
    .scope strong { display: block; font-size: 14px; }
    .scope span { display: block; font-size: 12px; color: #9db0c4; margin-top: 2px; }
    .actions { display: flex; gap: 10px; margin-top: 18px; }
    button { flex: 1; padding: 11px 14px; border-radius: 8px; border: 0; font-size: 14px; font-weight: 600; cursor: pointer; }
    .approve { background: #2b7fff; color: #fff; }
    .deny { background: #273240; color: #d6e0ea; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Approve Kill Stale Games MCP</h1>
    <p>An AI client is requesting access to your Kill Stale Games MCP server.</p>
    <div class="meta">
      <div><strong>Client:</strong> ${escapeHtml(client.client_name || client.client_id)}</div>
      <div><strong>Redirect host:</strong> ${escapeHtml(redirectHost)}</div>
    </div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
      <input type="hidden" name="client_id" value="${escapeHtml(client.client_id)}">
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
      <input type="hidden" name="state" value="${escapeHtml(state || '')}">
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}">
      <input type="hidden" name="code_challenge_method" value="S256">
      <input type="hidden" name="resource" value="${escapeHtml(resource)}">
      ${offlineRequested ? '<input type="hidden" name="offline_access" value="1">' : ''}

      <label class="scope">
        <input type="checkbox" name="scope" value="${SCOPE_READ}" checked disabled>
        <input type="hidden" name="scope" value="${SCOPE_READ}">
        <div>
          <strong>Read status &amp; live scans (${SCOPE_READ})</strong>
          <span>View watchlist, running games, candidates, settings, and run dry-run scans.</span>
        </div>
      </label>

      <label class="scope">
        <input type="checkbox" name="scope" value="${SCOPE_WRITE}">
        <div>
          <strong>Kill processes &amp; change config (${SCOPE_WRITE})${writeRequested ? ' — requested' : ''}</strong>
          <span>Opt-in: force-kill running games, run enforcement, edit watchlist/ignore lists and settings.</span>
        </div>
      </label>

      <div class="actions">
        <button type="submit" name="decision" value="deny" class="deny">Deny</button>
        <button type="submit" name="decision" value="approve" class="approve">Approve</button>
      </div>
    </form>
  </div>
</body>
</html>`;
  }

  async function handleRequest(req, res, url) {
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // RFC 9728 Protected Resource Metadata
    if (
      method === 'GET' &&
      (pathname === '/.well-known/oauth-protected-resource' ||
        pathname === '/.well-known/oauth-protected-resource/mcp')
    ) {
      sendJson(res, 200, {
        resource: resourceUrl,
        authorization_servers: [canonicalOrigin],
        scopes_supported: RESOURCE_SCOPES,
        bearer_methods_supported: ['header'],
      });
      return true;
    }

    // RFC 8414 Authorization Server Metadata
    if (method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
      sendJson(res, 200, {
        issuer: canonicalOrigin,
        authorization_endpoint: `${canonicalOrigin}/oauth/authorize`,
        token_endpoint: `${canonicalOrigin}/oauth/token`,
        registration_endpoint: `${canonicalOrigin}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
        scopes_supported: [SCOPE_READ, SCOPE_WRITE, SCOPE_OFFLINE],
      });
      return true;
    }

    // RFC 7591 Dynamic Client Registration
    if (pathname === '/oauth/register') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }

      const ip = getClientIp(req);
      const nowMs = nowFn();
      const hits = (dcrHitsByIp.get(ip) || []).filter((ts) => nowMs - ts < DCR_WINDOW_MS);
      if (hits.length >= dcrMaxPerHour) {
        sendJson(res, 429, {
          error: 'too_many_requests',
          error_description: 'Dynamic client registration rate limit exceeded.',
        });
        return true;
      }
      hits.push(nowMs);
      dcrHitsByIp.set(ip, hits);

      let body;
      try {
        const raw = await readRawBody(req);
        body = JSON.parse(raw || '{}');
      } catch {
        sendJson(res, 400, { error: 'invalid_client_metadata', error_description: 'Invalid JSON body.' });
        return true;
      }

      const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      if (
        redirectUris.length === 0 ||
        redirectUris.length > 10 ||
        !redirectUris.every(isValidRedirectUri)
      ) {
        sendJson(res, 400, {
          error: 'invalid_redirect_uri',
          error_description: 'redirect_uris must be 1–10 valid https or loopback URIs without fragments.',
        });
        return true;
      }

      const authMethod =
        typeof body.token_endpoint_auth_method === 'string' && body.token_endpoint_auth_method.trim()
          ? body.token_endpoint_auth_method.trim()
          : 'none';
      if (!SUPPORTED_AUTH_METHODS.has(authMethod)) {
        sendJson(res, 400, {
          error: 'invalid_client_metadata',
          error_description: 'Unsupported token_endpoint_auth_method.',
        });
        return true;
      }

      const store = loadStore();
      let dynamicIds = Object.keys(store.clients).filter((id) => store.clients[id]?.dynamic !== false);
      if (dynamicIds.length >= dcrMaxClients) {
        for (const id of dynamicIds) {
          const c = store.clients[id];
          const created = Date.parse(c.created_at || '') || 0;
          if (!c.last_used_at && nowMs - created > DCR_UNUSED_PRUNE_MS) {
            delete store.clients[id];
          }
        }
        dynamicIds = Object.keys(store.clients).filter((id) => store.clients[id]?.dynamic !== false);
        if (dynamicIds.length >= dcrMaxClients) {
          sendJson(res, 429, {
            error: 'too_many_requests',
            error_description: 'Registered dynamic client cap reached.',
          });
          return true;
        }
      }

      const clientId = `ksgc_${crypto.randomBytes(16).toString('base64url')}`;
      const clientName =
        typeof body.client_name === 'string' && body.client_name.trim()
          ? body.client_name.trim().slice(0, 120)
          : 'MCP Client';
      const rawSecret =
        authMethod === 'none' ? null : `ksgs_${crypto.randomBytes(24).toString('base64url')}`;

      store.clients[clientId] = {
        client_id: clientId,
        client_name: clientName,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: authMethod,
        client_secret_hash: rawSecret ? sha256Hex(rawSecret) : null,
        created_at: new Date(nowMs).toISOString(),
        last_used_at: null,
        dynamic: true,
      };
      saveStore(store);

      const response = {
        client_id: clientId,
        client_name: clientName,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: authMethod,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        client_id_issued_at: Math.floor(nowMs / 1000),
      };
      if (rawSecret) {
        response.client_secret = rawSecret;
        response.client_secret_expires_at = 0;
      }
      sendJson(res, 201, response);
      return true;
    }

    // OAuth 2.1 Authorization Endpoint (behind whole-host Cloudflare Access PIN)
    if (pathname === '/oauth/authorize') {
      const store = loadStore();

      if (method === 'GET') {
        const q = url.searchParams;
        const responseType = q.get('response_type');
        const clientId = q.get('client_id') || '';
        const redirectUri = q.get('redirect_uri') || '';
        const state = q.get('state') || '';
        const codeChallenge = q.get('code_challenge') || '';
        const codeChallengeMethod = q.get('code_challenge_method') || '';
        const resourceCheck = validateResourceParam(q.get('resource'));

        const client = findClient(clientId, store);
        if (!client) {
          sendJson(res, 400, { error: 'invalid_client', error_description: 'Unknown client_id.' });
          return true;
        }
        if (!clientAllowsRedirect(client, redirectUri)) {
          sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid redirect_uri.' });
          return true;
        }
        if (responseType !== 'code') {
          sendJson(res, 400, { error: 'unsupported_response_type' });
          return true;
        }
        if (!codeChallenge || codeChallengeMethod !== 'S256') {
          sendJson(res, 400, {
            error: 'invalid_request',
            error_description: 'PKCE S256 code_challenge is required.',
          });
          return true;
        }
        if (!resourceCheck.ok) {
          sendJson(res, 400, { error: 'invalid_target', error_description: 'Invalid resource.' });
          return true;
        }

        const requestedScopes = normalizeScopeList(q.get('scope') || '');
        const csrf = mintCsrfToken(client.client_id, redirectUri, codeChallenge);
        sendHtml(
          res,
          200,
          renderConsentHtml({
            client,
            redirectUri,
            state,
            codeChallenge,
            resource: resourceCheck.resource,
            requestedScopes,
            csrf,
          }),
        );
        return true;
      }

      if (method === 'POST') {
        const raw = await readRawBody(req);
        const form = new URLSearchParams(raw);
        const clientId = form.get('client_id') || '';
        const redirectUri = form.get('redirect_uri') || '';
        const state = form.get('state') || '';
        const codeChallenge = form.get('code_challenge') || '';
        const codeChallengeMethod = form.get('code_challenge_method') || '';
        const csrf = form.get('csrf') || '';
        const decision = form.get('decision') || '';
        const resourceCheck = validateResourceParam(form.get('resource'));

        const client = findClient(clientId, store);
        if (!client || !clientAllowsRedirect(client, redirectUri)) {
          sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid client or redirect_uri.' });
          return true;
        }
        if (!codeChallenge || codeChallengeMethod !== 'S256' || !resourceCheck.ok) {
          sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid PKCE or resource.' });
          return true;
        }
        if (!verifyCsrfToken(csrf, client.client_id, redirectUri, codeChallenge)) {
          sendJson(res, 403, { error: 'invalid_request', error_description: 'Invalid or expired CSRF token.' });
          return true;
        }

        const redirectTarget = new URL(redirectUri);
        if (decision !== 'approve') {
          redirectTarget.searchParams.set('error', 'access_denied');
          if (state) redirectTarget.searchParams.set('state', state);
          res.writeHead(302, { Location: redirectTarget.toString(), 'Cache-Control': 'no-store' });
          res.end();
          return true;
        }

        const granted = new Set([SCOPE_READ]);
        for (const s of form.getAll('scope')) {
          if (s === SCOPE_WRITE) granted.add(SCOPE_WRITE);
        }
        if (form.get('offline_access') === '1') {
          granted.add(SCOPE_OFFLINE);
        }

        const code = `ksga_${crypto.randomBytes(24).toString('base64url')}`;
        authCodes.set(code, {
          clientId: client.client_id,
          redirectUri,
          codeChallenge,
          scope: [...granted].join(' '),
          resource: resourceCheck.resource,
          expiresAt: nowFn() + AUTH_CODE_TTL_MS,
          used: false,
          familyId: null,
        });

        redirectTarget.searchParams.set('code', code);
        if (state) redirectTarget.searchParams.set('state', state);
        res.writeHead(302, { Location: redirectTarget.toString(), 'Cache-Control': 'no-store' });
        res.end();
        return true;
      }

      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return true;
    }

    // OAuth 2.1 Token Endpoint
    if (pathname === '/oauth/token') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }

      const raw = await readRawBody(req);
      const contentType = String(req.headers?.['content-type'] || '').toLowerCase();
      let params;
      if (contentType.includes('application/json')) {
        try {
          const obj = JSON.parse(raw || '{}');
          params = new URLSearchParams();
          for (const [k, v] of Object.entries(obj)) {
            if (v != null) params.set(k, String(v));
          }
        } catch {
          sendJson(res, 400, { error: 'invalid_request' });
          return true;
        }
      } else {
        params = new URLSearchParams(raw);
      }

      const grantType = params.get('grant_type') || '';
      const store = loadStore();

      // Identify client (from Basic auth header or client_id form param)
      let clientId = params.get('client_id') || '';
      const authHeader = req.headers?.authorization;
      if (!clientId && typeof authHeader === 'string' && /^Basic\s+/i.test(authHeader.trim())) {
        try {
          const decoded = Buffer.from(authHeader.trim().slice(6).trim(), 'base64').toString('utf8');
          const idx = decoded.indexOf(':');
          if (idx >= 0) clientId = decodeURIComponent(decoded.slice(0, idx));
        } catch {
          // ignore
        }
      }

      const client = findClient(clientId, store);
      if (!client || !authenticateTokenClient(req, params, client)) {
        sendJson(res, 401, { error: 'invalid_client' });
        return true;
      }

      if (grantType === 'authorization_code') {
        const code = params.get('code') || '';
        const redirectUri = params.get('redirect_uri') || '';
        const codeVerifier = params.get('code_verifier') || '';
        const entry = authCodes.get(code);

        if (!entry) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Unknown authorization code.' });
          return true;
        }
        if (entry.used) {
          if (entry.familyId) {
            revokeFamily(store, entry.familyId);
            saveStore(store);
          }
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Authorization code already used.' });
          return true;
        }
        if (entry.expiresAt < nowFn() || entry.clientId !== client.client_id || entry.redirectUri !== redirectUri) {
          authCodes.delete(code);
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired authorization code.' });
          return true;
        }
        if (!codeVerifier || !timingSafeEqualStr(sha256Base64Url(codeVerifier), entry.codeChallenge)) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed.' });
          return true;
        }

        const familyId = `fam_${crypto.randomBytes(12).toString('base64url')}`;
        entry.used = true;
        entry.familyId = familyId;

        const tokenPayload = issueTokens({
          store,
          client,
          scopeStr: entry.scope,
          familyId,
        });
        sendJson(res, 200, tokenPayload);
        return true;
      }

      if (grantType === 'refresh_token') {
        const rawRefresh = params.get('refresh_token') || '';
        if (!rawRefresh) {
          sendJson(res, 400, { error: 'invalid_request', error_description: 'Missing refresh_token.' });
          return true;
        }

        const hash = sha256Hex(rawRefresh);
        const record = store.refreshTokens[hash];
        if (!record) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Unknown refresh token.' });
          return true;
        }

        // Reuse of a rotated/revoked token or wrong client revokes the entire family
        if (
          record.used_at ||
          record.revoked_at ||
          store.revokedFamilies[record.family_id] ||
          record.client_id !== client.client_id
        ) {
          revokeFamily(store, record.family_id);
          saveStore(store);
          sendJson(res, 400, {
            error: 'invalid_grant',
            error_description: 'Refresh token reuse or revocation detected; token family revoked.',
          });
          return true;
        }

        if (Date.parse(record.expires_at) <= nowFn()) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Refresh token expired.' });
          return true;
        }

        record.used_at = new Date(nowFn()).toISOString();
        const tokenPayload = issueTokens({
          store,
          client,
          scopeStr: record.scope,
          familyId: record.family_id,
        });
        sendJson(res, 200, tokenPayload);
        return true;
      }

      sendJson(res, 400, { error: 'unsupported_grant_type' });
      return true;
    }

    return false;
  }

  function revokeAllGrants() {
    let removedKey = false;
    let removedStore = false;
    if (fs.existsSync(signingKeyPath)) {
      fs.unlinkSync(signingKeyPath);
      removedKey = true;
    }
    if (fs.existsSync(storePath)) {
      fs.unlinkSync(storePath);
      removedStore = true;
    }
    authCodes.clear();
    return { removedKey, removedStore };
  }

  return {
    publicUrl: canonicalOrigin,
    resourceUrl,
    signingKeyPath,
    storePath,
    handleRequest,
    verifyAccessToken,
    revokeAllGrants,
  };
}
