import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_DATA_DIR } from './oauth.mjs';

const signingKeyPath = path.join(DEFAULT_DATA_DIR, 'oauth_signing_key.txt');
const storePath = path.join(DEFAULT_DATA_DIR, 'oauth_store.json');

let removed = 0;
for (const filePath of [signingKeyPath, storePath]) {
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    removed++;
    console.log(`Removed ${path.basename(filePath)}`);
  }
}

if (removed === 0) {
  console.log('No OAuth signing key or grant store found.');
} else {
  console.log('All OAuth grants and signing keys revoked. Static bearer token is unaffected.');
  console.log('Restart KillStaleGamesWebapp for a fresh signing key to be generated on next OAuth grant.');
}
