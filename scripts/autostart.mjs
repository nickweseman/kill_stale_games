import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const VBS_TARGET = path.join(REPO_ROOT, 'start_webapp_hidden.vbs');
const SHORTCUT_NAME = 'Kill Stale Games Webapp.lnk';

function getStartupDir() {
  const appData = process.env.APPDATA;
  if (!appData) {
    throw new Error('APPDATA environment variable is not set.');
  }
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

function getShortcutPath() {
  return path.join(getStartupDir(), SHORTCUT_NAME);
}

function install() {
  if (!fs.existsSync(VBS_TARGET)) {
    throw new Error(`Missing launcher script: ${VBS_TARGET}`);
  }
  const shortcutPath = getShortcutPath();
  const psScript = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$sc = $ws.CreateShortcut('${shortcutPath.replace(/'/g, "''")}')`,
    `$sc.TargetPath = 'wscript.exe'`,
    `$sc.Arguments = '"${VBS_TARGET.replace(/'/g, "''")}"'`,
    `$sc.WorkingDirectory = '${REPO_ROOT.replace(/'/g, "''")}'`,
    `$sc.Description = 'Auto-start Kill Stale Games local webapp'`,
    '$sc.Save()',
  ].join('; ');

  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    { encoding: 'utf8', windowsHide: true },
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Failed to create Startup shortcut: ${(res.stderr || res.stdout).trim()}`);
  }
  console.log(`Installed Windows Startup shortcut:\n  ${shortcutPath}\n  -> wscript.exe "${VBS_TARGET}"`);
}

function uninstall() {
  const shortcutPath = getShortcutPath();
  if (fs.existsSync(shortcutPath)) {
    fs.unlinkSync(shortcutPath);
    console.log(`Removed Windows Startup shortcut:\n  ${shortcutPath}`);
  } else {
    console.log(`Windows Startup shortcut not found (already removed):\n  ${shortcutPath}`);
  }
}

function status() {
  const shortcutPath = getShortcutPath();
  const installed = fs.existsSync(shortcutPath);
  console.log(installed ? `ENABLED: ${shortcutPath}` : `DISABLED (not found at ${shortcutPath})`);
}

const cmd = (process.argv[2] || 'status').toLowerCase();
if (cmd === 'install') install();
else if (cmd === 'uninstall' || cmd === 'remove') uninstall();
else status();
