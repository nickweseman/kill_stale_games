import { spawnSync } from 'node:child_process';
import {
  CREDENTIAL_TARGET,
  CREDENTIAL_USERNAME,
  generateBearerToken,
  hashBearerToken,
  writeWindowsCredential,
} from './auth.mjs';

function copyToClipboard(text) {
  const res = spawnSync('clip.exe', [], {
    input: text,
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error(`clip.exe failed (exit ${res.status}): ${(res.stderr || '').trim()}`);
  }
}

const token = generateBearerToken();
const hash = hashBearerToken(token);
writeWindowsCredential(CREDENTIAL_TARGET, CREDENTIAL_USERNAME, hash);
copyToClipboard(token);

console.log(`Minted new static bearer token and stored scrypt hash in Windows Credential Manager (${CREDENTIAL_TARGET}).`);
console.log('The raw token has been copied to your Windows clipboard (not printed).');
console.log('Paste it into your password manager, clear your clipboard, and restart KillStaleGamesWebapp.');
