import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  generateBearerToken,
  hashBearerToken,
  verifyBearerToken,
} from '../src/auth.mjs';
import { createAppServer } from '../src/server.mjs';
import { makeTempDir } from './helpers/sandbox.mjs';

const PUBLIC_URL = 'https://mcp-example.test';
const BASE_NOW = Date.parse('2026-12-21T19:00:00.000Z');

function makePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
  return { verifier, challenge };
}

function extractInputValue(html, name) {
  const re = new RegExp(`name="${name}"\\s+value="([^"]*)"`, 'i');
  const m = html.match(re);
  return m ? m[1] : null;
}

describe('MCP endpoint + dual auth (static bearer OR OAuth 2.1)', () => {
  let tempDir;
  let dataDir;
  let server;
  let baseUrl;
  let currentNow = BASE_NOW;
  let staticToken;
  let staticTokenHash;
  const killedPids = [];

  const mockProcesses = [
    {
      pid: 9001,
      name: 'Cuphead.exe',
      owner: 'PC\\NickRemote',
      startTime: new Date(BASE_NOW - 210 * 60_000).toISOString(),
      executablePath: 'D:\\Games\\Cuphead\\Cuphead.exe',
      windowTitle: 'Cuphead',
    },
    {
      pid: 9002,
      name: 'sunshine.exe',
      owner: 'PC\\NickRemote',
      startTime: new Date(BASE_NOW - 500 * 60_000).toISOString(),
      executablePath: 'C:\\Program Files\\Sunshine\\sunshine.exe',
    },
    {
      pid: 9003,
      name: 'cloudflared.exe',
      owner: 'PC\\NickRemote',
      startTime: new Date(BASE_NOW - 500 * 60_000).toISOString(),
      executablePath: 'C:\\Program Files\\cloudflared\\cloudflared.exe',
    },
    {
      pid: 9004,
      name: 'Unknown Game.exe',
      owner: 'PC\\NickRemote',
      startTime: new Date(BASE_NOW - 220 * 60_000).toISOString(),
      executablePath: 'D:\\Games\\Unknown Game.exe',
      windowTitle: 'Unknown Game',
    },
  ];

  before(async () => {
    tempDir = makeTempDir('ksg-mcp-');
    dataDir = path.join(tempDir, 'data');
    staticToken = generateBearerToken();
    staticTokenHash = hashBearerToken(staticToken);

    server = createAppServer({
      configPath: path.join(tempDir, 'config.json'),
      statePath: path.join(dataDir, 'state.json'),
      logDir: path.join(tempDir, 'logs'),
      dataDir,
      publicUrl: PUBLIC_URL,
      getStaticTokenHash: () => staticTokenHash,
      dcrMaxPerHour: 10,
      dcrMaxClients: 6,
      nowFn: () => currentNow,
      listProcesses: () => ({ processes: mockProcesses, warnings: [] }),
      killProcess: (pid) => {
        killedPids.push(pid);
        return { ok: true, error: null };
      },
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function mcpCall(token, payload) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // empty/non-JSON
    }
    return { status: res.status, headers: res.headers, text, json };
  }

  async function runOAuthFlow({
    clientName = 'Test Gemini Client',
    redirectUri = 'https://oauth-redirect.googleusercontent.com/r/test-client',
    approveWrite = false,
    authMethod = 'none',
    requestedScope = 'games:read games:write offline_access',
  } = {}) {
    const regRes = await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `198.51.100.${Math.floor(Math.random() * 200) + 1}` },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: authMethod,
      }),
    });
    assert.equal(regRes.status, 201);
    const client = await regRes.json();

    const pkce = makePkce();
    const state = crypto.randomBytes(8).toString('hex');
    const authUrl = new URL(`${baseUrl}/oauth/authorize`);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', client.client_id);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('scope', requestedScope);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', pkce.challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('resource', `${PUBLIC_URL}/mcp`);

    const getConsent = await fetch(authUrl);
    assert.equal(getConsent.status, 200);
    const csp = getConsent.headers.get('content-security-policy') || '';
    assert.ok(!csp.includes('form-action'), 'Consent CSP must not include form-action');
    const html = await getConsent.text();
    assert.ok(html.includes('Approve Kill Stale Games MCP'));
    const csrf = extractInputValue(html, 'csrf');
    assert.ok(csrf, 'Consent form must include CSRF token');

    const form = new URLSearchParams();
    form.set('csrf', csrf);
    form.set('client_id', client.client_id);
    form.set('redirect_uri', redirectUri);
    form.set('state', state);
    form.set('code_challenge', pkce.challenge);
    form.set('code_challenge_method', 'S256');
    form.set('resource', `${PUBLIC_URL}/mcp`);
    form.set('offline_access', '1');
    form.append('scope', 'games:read');
    if (approveWrite) form.append('scope', 'games:write');
    form.set('decision', 'approve');

    const postConsent = await fetch(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      redirect: 'manual',
    });
    assert.equal(postConsent.status, 302);
    const loc = new URL(postConsent.headers.get('location'));
    assert.equal(loc.searchParams.get('state'), state);
    const code = loc.searchParams.get('code');
    assert.ok(code);

    const tokenForm = new URLSearchParams();
    tokenForm.set('grant_type', 'authorization_code');
    tokenForm.set('code', code);
    tokenForm.set('redirect_uri', redirectUri);
    tokenForm.set('client_id', client.client_id);
    tokenForm.set('code_verifier', pkce.verifier);

    const tokenHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (authMethod === 'client_secret_post') {
      tokenForm.set('client_secret', client.client_secret);
    } else if (authMethod === 'client_secret_basic') {
      tokenHeaders.Authorization = `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64')}`;
    }

    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: tokenHeaders,
      body: tokenForm.toString(),
    });
    assert.equal(tokenRes.status, 200);
    const tokens = await tokenRes.json();
    return { client, pkce, code, redirectUri, tokens };
  }

  it('verifies scrypt bearer hashes in constant time and rejects malformed hashes', () => {
    assert.equal(verifyBearerToken(staticToken, staticTokenHash), true);
    assert.equal(verifyBearerToken(`${staticToken}x`, staticTokenHash), false);
    assert.equal(verifyBearerToken(staticToken, 'plain$not$scrypt'), false);
    assert.equal(verifyBearerToken('', staticTokenHash), false);
  });

  it('returns 401 with RFC 9728 resource_metadata on unauthenticated /mcp and handles GET/DELETE', async () => {
    const unauth = await mcpCall(null, { jsonrpc: '2.0', id: 1, method: 'ping' });
    assert.equal(unauth.status, 401);
    const wwwAuth = unauth.headers.get('www-authenticate') || '';
    assert.ok(wwwAuth.includes(`resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource"`));
    assert.ok(wwwAuth.includes('scope="games:read games:write"'));

    const bad = await mcpCall('wrong-token', { jsonrpc: '2.0', id: 1, method: 'ping' });
    assert.equal(bad.status, 401);

    const getRes = await fetch(`${baseUrl}/mcp`, { method: 'GET' });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get('allow'), 'POST');

    const delRes = await fetch(`${baseUrl}/mcp`, { method: 'DELETE' });
    assert.equal(delRes.status, 204);
  });

  it('rejects duplicate Authorization headers on /mcp', async () => {
    const status = await new Promise((resolve, reject) => {
      const { port } = server.address();
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/mcp',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: [`Bearer ${staticToken}`, `Bearer ${staticToken}`],
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    });
    assert.equal(status, 401);
  });

  it('supports static bearer token with full read+write tools and preserves kill safety guardrails', async () => {
    const init = await mcpCall(staticToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25' },
    });
    assert.equal(init.status, 200);
    assert.equal(init.json.result.protocolVersion, '2025-11-25');

    const notif = await mcpCall(staticToken, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    assert.equal(notif.status, 202);

    const list = await mcpCall(staticToken, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(list.status, 200);
    const names = list.json.result.tools.map((t) => t.name);
    assert.equal(names.length, 11);
    assert.ok(names.includes('get_status'));
    assert.ok(names.includes('kill_process'));
    assert.ok(names.includes('enforce_stale_games'));

    // Protected process refusal (cloudflared.exe & sunshine.exe)
    const killProtected = await mcpCall(staticToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'kill_process', arguments: { pid: 9003, name: 'cloudflared.exe' } },
    });
    assert.equal(killProtected.status, 200);
    assert.equal(killProtected.json.result.isError, true);
    assert.equal(killedPids.length, 0);

    // PID-to-name mismatch refusal
    const killMismatch = await mcpCall(staticToken, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'kill_process', arguments: { pid: 9001, name: 'WrongName.exe' } },
    });
    assert.equal(killMismatch.status, 200);
    assert.equal(killMismatch.json.result.isError, true);
    assert.equal(killedPids.length, 0);

    // Valid kill_process
    const killOk = await mcpCall(staticToken, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'kill_process', arguments: { pid: 9001, name: 'Cuphead.exe' } },
    });
    assert.equal(killOk.status, 200);
    assert.equal(killOk.json.result.isError, false);
    assert.deepEqual(killedPids, [9001]);
  });

  it('serves RFC 9728 and RFC 8414 OAuth discovery metadata with canonical custom-domain URLs', async () => {
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.resource, `${PUBLIC_URL}/mcp`);
      assert.deepEqual(body.authorization_servers, [PUBLIC_URL]);
      assert.deepEqual(body.scopes_supported, ['games:read', 'games:write']);
    }

    const asRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    assert.equal(asRes.status, 200);
    const asMeta = await asRes.json();
    assert.equal(asMeta.issuer, PUBLIC_URL);
    assert.equal(asMeta.authorization_endpoint, `${PUBLIC_URL}/oauth/authorize`);
    assert.equal(asMeta.token_endpoint, `${PUBLIC_URL}/oauth/token`);
    assert.equal(asMeta.registration_endpoint, `${PUBLIC_URL}/oauth/register`);
    assert.deepEqual(asMeta.code_challenge_methods_supported, ['S256']);
  });

  it('enforces read-only default OAuth scope and opt-in write scope server-side', async () => {
    // 1. Default read-only grant (approveWrite = false)
    const ro = await runOAuthFlow({ approveWrite: false });
    assert.ok(ro.tokens.scope.includes('games:read'));
    assert.ok(!ro.tokens.scope.includes('games:write'));

    // Verify refresh token is stored hashed-only, never plaintext
    const storeText = fs.readFileSync(path.join(dataDir, 'oauth_store.json'), 'utf8');
    assert.ok(!storeText.includes(ro.tokens.refresh_token), 'Refresh token must never be stored in plaintext');

    const roList = await mcpCall(ro.tokens.access_token, { jsonrpc: '2.0', id: 10, method: 'tools/list' });
    assert.equal(roList.status, 200);
    assert.deepEqual(
      roList.json.result.tools.map((t) => t.name).sort(),
      ['get_status', 'scan_processes'],
    );

    const roScan = await mcpCall(ro.tokens.access_token, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'scan_processes', arguments: {} },
    });
    assert.equal(roScan.status, 200);
    assert.equal(roScan.json.result.isError, false);

    // Calling a write tool with read-only token must be rejected with 403 insufficient_scope
    const roWrite = await mcpCall(ro.tokens.access_token, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'add_to_watchlist', arguments: { name: 'NewGame.exe' } },
    });
    assert.equal(roWrite.status, 403);
    assert.ok((roWrite.headers.get('www-authenticate') || '').includes('error="insufficient_scope"'));

    // 2. Explicit opt-in write grant (approveWrite = true)
    const rw = await runOAuthFlow({ approveWrite: true, authMethod: 'client_secret_basic' });
    assert.ok(rw.tokens.scope.includes('games:write'));

    const rwWrite = await mcpCall(rw.tokens.access_token, {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'add_to_watchlist', arguments: { name: 'Hades II.exe' } },
    });
    assert.equal(rwWrite.status, 200);
    assert.equal(rwWrite.json.result.isError, false);
    const parsed = JSON.parse(rwWrite.json.result.content[0].text);
    assert.equal(parsed.added, true);
    assert.equal(parsed.name, 'Hades II.exe');
  });

  it('rejects plain/missing PKCE, wrong audience, and expired tokens', async () => {
    const regRes = await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.210' },
      body: JSON.stringify({
        client_name: 'PKCE Test',
        redirect_uris: ['https://example.com/cb'],
      }),
    });
    const client = await regRes.json();

    // Reject plain PKCE
    const badPkce = await fetch(
      `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent('https://example.com/cb')}&code_challenge=abc&code_challenge_method=plain`,
    );
    assert.equal(badPkce.status, 400);

    // Wrong audience JWT signed with the real signing key must be rejected
    const signingKey = fs.readFileSync(path.join(dataDir, 'oauth_signing_key.txt'), 'utf8').trim();
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const wrongAudPayload = Buffer.from(
      JSON.stringify({
        iss: PUBLIC_URL,
        sub: 'nick',
        aud: 'https://other.example/mcp',
        scope: 'games:read',
        client_id: client.client_id,
        iat: Math.floor(currentNow / 1000),
        exp: Math.floor(currentNow / 1000) + 3600,
      }),
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', signingKey).update(`${header}.${wrongAudPayload}`).digest('base64url');
    const wrongAudJwt = `${header}.${wrongAudPayload}.${sig}`;

    const wrongAudRes = await mcpCall(wrongAudJwt, { jsonrpc: '2.0', id: 20, method: 'ping' });
    assert.equal(wrongAudRes.status, 401);

    // Expired token rejected
    const flow = await runOAuthFlow({ approveWrite: false });
    currentNow += 3700 * 1000; // advance past 3600s TTL
    const expRes = await mcpCall(flow.tokens.access_token, { jsonrpc: '2.0', id: 21, method: 'ping' });
    assert.equal(expRes.status, 401);
    currentNow = BASE_NOW; // restore clock
  });

  it('rotates refresh tokens and revokes the entire token family on reuse', async () => {
    const flow = await runOAuthFlow({ approveWrite: false });
    const firstRefresh = flow.tokens.refresh_token;

    // Legitimate rotation
    const rotForm = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: flow.client.client_id,
      refresh_token: firstRefresh,
    });
    const rotRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: rotForm.toString(),
    });
    assert.equal(rotRes.status, 200);
    const rotated = await rotRes.json();
    assert.notEqual(rotated.refresh_token, firstRefresh);

    // Rotated access token works
    const okPing = await mcpCall(rotated.access_token, { jsonrpc: '2.0', id: 30, method: 'ping' });
    assert.equal(okPing.status, 200);

    // Reuse old refresh token → triggers family-wide revocation
    const reuseRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: rotForm.toString(),
    });
    assert.equal(reuseRes.status, 400);

    // Both the new refresh token AND the active access token in that family are now revoked
    const afterReuseAccess = await mcpCall(rotated.access_token, { jsonrpc: '2.0', id: 31, method: 'ping' });
    assert.equal(afterReuseAccess.status, 401);

    const afterReuseRefresh = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: flow.client.client_id,
        refresh_token: rotated.refresh_token,
      }).toString(),
    });
    assert.equal(afterReuseRefresh.status, 400);
  });

  it('supports optional static OAuth client fallback and keeps static bearer working after OAuth revocation', async () => {
    const staticClientId = 'static-gemini-client';
    const staticClientSecret = 'super-secret-static-value';
    fs.writeFileSync(
      path.join(dataDir, 'oauth_static_client.json'),
      JSON.stringify({
        client_id: staticClientId,
        client_secret: staticClientSecret,
        client_name: 'Static Gemini',
        redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/static-gemini-client'],
      }),
      'utf8',
    );

    const pkce = makePkce();
    const redirectUri = 'https://oauth-redirect.googleusercontent.com/r/static-gemini-client';
    const getRes = await fetch(
      `${baseUrl}/oauth/authorize?response_type=code&client_id=${staticClientId}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${pkce.challenge}&code_challenge_method=S256`,
    );
    assert.equal(getRes.status, 200);
    const csrf = extractInputValue(await getRes.text(), 'csrf');

    const postRes = await fetch(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        csrf,
        client_id: staticClientId,
        redirect_uri: redirectUri,
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        scope: 'games:read',
        decision: 'approve',
      }).toString(),
      redirect: 'manual',
    });
    assert.equal(postRes.status, 302);
    const code = new URL(postRes.headers.get('location')).searchParams.get('code');

    // Missing secret rejected
    const noSecRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: staticClientId,
        code,
        redirect_uri: redirectUri,
        code_verifier: pkce.verifier,
      }).toString(),
    });
    assert.equal(noSecRes.status, 401);

    // Valid secret accepted
    const okRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: staticClientId,
        client_secret: staticClientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: pkce.verifier,
      }).toString(),
    });
    assert.equal(okRes.status, 200);
    const { access_token } = await okRes.json();

    const pingOk = await mcpCall(access_token, { jsonrpc: '2.0', id: 40, method: 'ping' });
    assert.equal(pingOk.status, 200);

    // Instant OAuth revocation (delete signing key + store): OAuth token fails, static bearer still works!
    fs.unlinkSync(path.join(dataDir, 'oauth_signing_key.txt'));
    fs.unlinkSync(path.join(dataDir, 'oauth_store.json'));

    const pingAfterRevoke = await mcpCall(access_token, { jsonrpc: '2.0', id: 41, method: 'ping' });
    assert.equal(pingAfterRevoke.status, 401);

    const staticStillWorks = await mcpCall(staticToken, { jsonrpc: '2.0', id: 42, method: 'ping' });
    assert.equal(staticStillWorks.status, 200);
  });
});
