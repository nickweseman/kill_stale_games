import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './config.mjs';

export const CREDENTIAL_TARGET = 'kill-stale-games:token-hash';
export const CREDENTIAL_USERNAME = 'token-hash';
export const DEFAULT_PUBLIC_URL_PATH = path.join(REPO_ROOT, 'data', 'public_url.txt');

export const SCOPE_READ = 'games:read';
export const SCOPE_WRITE = 'games:write';
export const SCOPE_OFFLINE = 'offline_access';
export const RESOURCE_SCOPES = [SCOPE_READ, SCOPE_WRITE];

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;

/**
 * Generates a cryptographically strong random bearer token (32 bytes, base64url).
 */
export function generateBearerToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Hashes a bearer token using scrypt with a random 16-byte salt.
 * Format: `scrypt$<N>$<r>$<p>$<saltHex>$<derivedHex>`
 */
export function hashBearerToken(plaintext) {
  if (typeof plaintext !== 'string' || plaintext.length < 16) {
    throw new Error('Bearer token must be a string of at least 16 characters.');
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(plaintext, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

/**
 * Constant-time verification of a plaintext bearer token against a stored scrypt hash.
 */
export function verifyBearerToken(plaintext, storedHash) {
  if (typeof plaintext !== 'string' || !plaintext || typeof storedHash !== 'string' || !storedHash) {
    return false;
  }
  const parts = storedHash.trim().split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const expectedHex = parts[5];

  if (
    !Number.isInteger(N) ||
    N < 1024 ||
    N > 1048576 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 64 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16 ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    !/^[0-9a-f]+$/i.test(expectedHex)
  ) {
    return false;
  }

  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(expectedHex, 'hex');
    if (salt.length === 0 || expected.length === 0) return false;
    const actual = crypto.scryptSync(plaintext, salt, expected.length, { N, r, p });
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const WIN32_CRED_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class KsgWinCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite([In] ref CREDENTIAL userCredential, [In] uint flags);

  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree([In] IntPtr cred);

  public static string Read(string target) {
    IntPtr ptr;
    if (!CredRead(target, 1, 0, out ptr)) return null;
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return "";
      byte[] bytes = new byte[cred.CredentialBlobSize];
      Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
      return Encoding.Unicode.GetString(bytes);
    } finally {
      CredFree(ptr);
    }
  }

  public static bool Write(string target, string username, string secret) {
    byte[] bytes = Encoding.Unicode.GetBytes(secret);
    IntPtr blob = Marshal.AllocCoTaskMem(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      CREDENTIAL cred = new CREDENTIAL();
      cred.Type = 1; // CRED_TYPE_GENERIC
      cred.TargetName = target;
      cred.UserName = username;
      cred.CredentialBlobSize = (uint)bytes.Length;
      cred.CredentialBlob = blob;
      cred.Persist = 2; // CRED_PERSIST_LOCAL_MACHINE
      return CredWrite(ref cred, 0);
    } finally {
      Marshal.FreeCoTaskMem(blob);
    }
  }
}
`;

/**
 * Reads a generic Windows Credential Manager secret by target name.
 * Returns null if not found or unavailable.
 */
export function readWindowsCredential(target = CREDENTIAL_TARGET) {
  if (process.platform !== 'win32') return null;
  const safeTarget = String(target).replace(/'/g, "''");
  const script = `
Add-Type -TypeDefinition @'
${WIN32_CRED_CS}
'@
$val = [KsgWinCred]::Read('${safeTarget}')
if ($null -ne $val) { [Console]::Out.Write($val) }
`;
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', timeout: 10_000, windowsHide: true },
  );
  if (res.status !== 0) return null;
  const trimmed = (res.stdout || '').trim();
  return trimmed || null;
}

/**
 * Writes a generic Windows Credential Manager secret.
 * Passes the secret via environment variable rather than command-line arguments.
 */
export function writeWindowsCredential(
  target = CREDENTIAL_TARGET,
  username = CREDENTIAL_USERNAME,
  secret,
) {
  if (process.platform !== 'win32') {
    throw new Error('Windows Credential Manager is only supported on Windows.');
  }
  if (typeof secret !== 'string' || !secret) {
    throw new Error('Secret must be a non-empty string.');
  }
  const safeTarget = String(target).replace(/'/g, "''");
  const safeUser = String(username).replace(/'/g, "''");
  const script = `
Add-Type -TypeDefinition @'
${WIN32_CRED_CS}
'@
$sec = $env:KSG_CRED_SECRET
$ok = [KsgWinCred]::Write('${safeTarget}', '${safeUser}', $sec)
if (-not $ok) { exit 1 }
`;
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      env: { ...process.env, KSG_CRED_SECRET: secret },
    },
  );
  if (res.status !== 0) {
    throw new Error(`Failed to write Windows Credential "${target}": ${(res.stderr || '').trim()}`);
  }
}

/**
 * Loads the canonical public origin (e.g. `https://<custom domain>`) from git-ignored
 * `data/public_url.txt`. Returns null if absent or invalid.
 */
export function loadPublicUrl(publicUrlPath = DEFAULT_PUBLIC_URL_PATH) {
  if (!publicUrlPath || !fs.existsSync(publicUrlPath)) {
    return null;
  }
  try {
    const content = fs.readFileSync(publicUrlPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const parsed = new URL(line);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Extracts a single Bearer token from the request's Authorization header.
 * Rejects duplicate Authorization headers.
 */
export function extractBearerToken(req) {
  const rawHeaders = Array.isArray(req?.rawHeaders) ? req.rawHeaders : [];
  const authValues = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (String(rawHeaders[i]).toLowerCase() === 'authorization') {
      authValues.push(String(rawHeaders[i + 1] ?? ''));
    }
  }
  if (authValues.length === 0 && req?.headers?.authorization) {
    authValues.push(String(req.headers.authorization));
  }
  if (authValues.length === 0) {
    return { ok: false, reason: 'missing' };
  }
  if (authValues.length > 1) {
    return { ok: false, reason: 'duplicate' };
  }
  const match = authValues[0].trim().match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1].trim()) {
    return { ok: false, reason: 'malformed' };
  }
  return { ok: true, token: match[1].trim() };
}

/**
 * Returns the caller IP, trusting `CF-Connecting-IP` only when the peer is loopback.
 */
export function getClientIp(req) {
  const remote = String(req?.socket?.remoteAddress || '');
  const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (isLoopback) {
    const cfIp = req?.headers?.['cf-connecting-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) {
      return cfIp.trim();
    }
  }
  return remote || 'unknown';
}

/**
 * Formats an RFC 9728 / RFC 6750 `WWW-Authenticate: Bearer ...` header value.
 */
export function buildWwwAuthenticate({ publicUrl = null, error = null, scope = null } = {}) {
  const parts = [];
  if (publicUrl) {
    parts.push(`resource_metadata="${publicUrl}/.well-known/oauth-protected-resource"`);
  }
  if (error) {
    parts.push(`error="${error}"`);
  }
  if (scope) {
    parts.push(`scope="${scope}"`);
  }
  return parts.length > 0 ? `Bearer ${parts.join(', ')}` : 'Bearer';
}

/**
 * Creates a dual-auth resolver supporting BOTH:
 *   1. Static scrypt-hashed bearer token (full `games:read games:write`)
 *   2. OAuth 2.1 HS256 JWT access token (least-privilege scopes enforced server-side)
 */
export function createAuthResolver({
  getStaticTokenHash = () => readWindowsCredential(CREDENTIAL_TARGET),
  oauthServer = null,
} = {}) {
  // Cache static token hash in memory (reloaded only if null on first miss or via explicit refresh)
  let cachedHash = undefined;

  function loadStaticHash() {
    if (cachedHash === undefined) {
      cachedHash = getStaticTokenHash() || null;
    }
    return cachedHash;
  }

  return {
    resetCache() {
      cachedHash = undefined;
    },
    authenticate(req) {
      const extracted = extractBearerToken(req);
      if (!extracted.ok) {
        return { ok: false, reason: extracted.reason };
      }

      const token = extracted.token;
      const staticHash = loadStaticHash();
      if (staticHash && verifyBearerToken(token, staticHash)) {
        return {
          ok: true,
          authType: 'bearer',
          clientName: 'static-bearer',
          scopes: new Set([SCOPE_READ, SCOPE_WRITE]),
        };
      }

      if (oauthServer) {
        const oauthResult = oauthServer.verifyAccessToken(token);
        if (oauthResult.ok) {
          return {
            ok: true,
            authType: 'oauth',
            clientId: oauthResult.clientId,
            clientName: oauthResult.clientName || oauthResult.clientId,
            familyId: oauthResult.familyId,
            scopes: oauthResult.scopes,
          };
        }
        return { ok: false, reason: oauthResult.reason || 'invalid_token' };
      }

      return { ok: false, reason: 'invalid_token' };
    },
  };
}
