import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_FILTER_CATEGORIES, isProtectedProcess } from './filters.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_CONFIG_PATH = path.join(REPO_ROOT, 'config.json');

export const DEFAULT_WATCHLIST = [
  'TMNT.exe',
  'yuzu.exe',
  'Goat2.exe',
  'Goat2-Win64-Shipping.exe',
  'hollow_knight.exe',
  'ItTakesTwo.exe',
  'MovingOut.exe',
  'mo2.exe',
  'Ryujinx.exe',
  'Overcooked All You Can Eat.exe',
  'Launcher.exe',
  'Sackboy.exe',
  'Sackboy-Win64-Shipping.exe',
  'Scarab.exe',
  'CosmicShake.exe',
  'yuzu_ea.exe',
  'yuzu_ea-cmd.exe',
  'yuzu-cmd.exe',
  'yuzu-room.exe',
  'Untitled.exe',
  'Pikuniku.exe',
  'HenryStickmin.exe',
  'Cuphead.exe',
  'Rayman Legends.exe',
  'Tools Up Ultimate Edition.exe',
  'PizzaTower.exe',
  'DeathSquared.exe',
  'Brokgame.exe',
  'CakeBash_Win64_Steam.exe',
  'Boomerang Fu.exe',
  'castle.exe',
  'DELTARUNE.exe',
  'UnrailedGame.exe',
  'BrokChristmas.exe',
  'Duck Detective - The Ghost of Glamping.exe',
  'Duck Detective - The Secret Salami.exe',
  'HogwartsLegacy.exe',
  'BlueysQuest.exe',
  'Project biscuits.exe',
  'Dumb Ways to Build.exe',
  'Unrailed2.exe',
];

export function createDefaultConfig() {
  const filterCategories = {};
  for (const id of Object.keys(BUILTIN_FILTER_CATEGORIES)) {
    filterCategories[id] = true;
  }
  return {
    version: 2,
    targetUser: 'NickRemote',
    thresholdMinutes: 180,
    keepLogDays: 7,
    serverPort: 8787,
    bindHost: '127.0.0.1',
    filterCategories,
    watchlist: [...DEFAULT_WATCHLIST],
    customIgnored: [],
  };
}

/**
 * Normalizes and validates a Windows executable filename while preserving spaces
 * and special characters (`-`, `&`, `'`, `(`, `)`, `[`, `]`, `!`, `+`, unicode, etc.).
 *
 * Also handles users pasting a quoted string (`"Rayman Legends.exe"`) or a full
 * Windows path (`C:\Games\Rayman Legends.exe`) by extracting the basename.
 */
export function normalizeProcessName(rawInput) {
  if (typeof rawInput !== 'string') {
    throw new Error('Process name must be a string.');
  }

  let name = rawInput.trim();
  if (!name) {
    throw new Error('Process name cannot be empty.');
  }

  // Strip matching outer straight quotes if pasted from a script or Explorer "Copy as path"
  if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) {
    name = name.slice(1, -1).trim();
  }

  // Reject control chars (null, newline, tab, etc.)
  if (/[\x00-\x1f\x7f]/.test(name)) {
    throw new Error('Process name contains invalid control characters.');
  }

  // If the user pasted a full path (e.g. D:\Games\My Game\My Game.exe), extract the filename
  if (name.includes('\\') || name.includes('/')) {
    const parts = name.split(/[\\/]+/).filter(Boolean);
    name = (parts[parts.length - 1] || '').trim();
  }

  if (!name) {
    throw new Error('Process name cannot be empty.');
  }

  // Reject characters that Windows forbids in filenames (< > : " / \ | ? *)
  if (/[<>:"/\\|?*]/.test(name)) {
    throw new Error('Process name contains characters forbidden in Windows filenames (< > : " / \\ | ? *).');
  }

  // Auto-append .exe if omitted
  if (!name.toLowerCase().endsWith('.exe')) {
    name = `${name}.exe`;
  }

  if (name.length <= 4 || name === '.exe') {
    throw new Error('Process name must include a filename before .exe.');
  }

  if (name.length > 255) {
    throw new Error('Process name exceeds Windows 255-character limit.');
  }

  return name;
}

export function dedupeProcessList(list) {
  const seen = new Set();
  const result = [];
  for (const item of list || []) {
    try {
      const normalized = normalizeProcessName(item);
      const key = normalized.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(normalized);
      }
    } catch {
      // Skip malformed entries during defensive load
    }
  }
  return result;
}

export function cleanConfig(raw) {
  const defaults = createDefaultConfig();
  const input = raw && typeof raw === 'object' ? raw : {};

  const targetUser =
    typeof input.targetUser === 'string' && input.targetUser.trim()
      ? input.targetUser.trim()
      : defaults.targetUser;

  const thresholdMinutes = Number.isFinite(Number(input.thresholdMinutes))
    ? Math.max(1, Math.min(10080, Math.round(Number(input.thresholdMinutes))))
    : defaults.thresholdMinutes;

  const keepLogDays = Number.isFinite(Number(input.keepLogDays))
    ? Math.max(1, Math.min(365, Math.round(Number(input.keepLogDays))))
    : defaults.keepLogDays;

  const serverPort = Number.isFinite(Number(input.serverPort))
    ? Math.max(1024, Math.min(65535, Math.round(Number(input.serverPort))))
    : defaults.serverPort;

  const bindHost =
    typeof input.bindHost === 'string' && input.bindHost.trim()
      ? input.bindHost.trim()
      : defaults.bindHost;

  const filterCategories = { ...defaults.filterCategories };
  if (input.filterCategories && typeof input.filterCategories === 'object') {
    for (const id of Object.keys(defaults.filterCategories)) {
      if (typeof input.filterCategories[id] === 'boolean') {
        filterCategories[id] = input.filterCategories[id];
      }
    }
  }

  const watchlist = Array.isArray(input.watchlist)
    ? dedupeProcessList(input.watchlist)
    : defaults.watchlist;

  const customIgnored = Array.isArray(input.customIgnored)
    ? dedupeProcessList(input.customIgnored)
    : defaults.customIgnored;

  return {
    version: 2,
    targetUser,
    thresholdMinutes,
    keepLogDays,
    serverPort,
    bindHost,
    filterCategories,
    watchlist,
    customIgnored,
  };
}

export function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function loadConfig(configPath = DEFAULT_CONFIG_PATH) {
  if (!fs.existsSync(configPath)) {
    const defaults = createDefaultConfig();
    atomicWriteJson(configPath, defaults);
    return defaults;
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  return cleanConfig(raw);
}

export function saveConfig(config, configPath = DEFAULT_CONFIG_PATH) {
  const cleaned = cleanConfig(config);
  atomicWriteJson(configPath, cleaned);
  return cleaned;
}

export function addToWatchlist(config, rawName) {
  const name = normalizeProcessName(rawName);
  if (isProtectedProcess(name)) {
    throw new Error(`"${name}" is a protected Windows or streaming process and cannot be added to the watchlist.`);
  }
  const key = name.toLowerCase();
  const exists = config.watchlist.some((item) => item.toLowerCase() === key);
  const nextWatchlist = exists ? [...config.watchlist] : [...config.watchlist, name];
  // Remove from customIgnored if it was previously ignored
  const nextIgnored = config.customIgnored.filter((item) => item.toLowerCase() !== key);
  return {
    name,
    added: !exists,
    config: cleanConfig({ ...config, watchlist: nextWatchlist, customIgnored: nextIgnored }),
  };
}

export function removeFromWatchlist(config, rawName) {
  const name = normalizeProcessName(rawName);
  const key = name.toLowerCase();
  const nextWatchlist = config.watchlist.filter((item) => item.toLowerCase() !== key);
  return {
    name,
    removed: nextWatchlist.length !== config.watchlist.length,
    config: cleanConfig({ ...config, watchlist: nextWatchlist }),
  };
}

export function addToCustomIgnored(config, rawName) {
  const name = normalizeProcessName(rawName);
  const key = name.toLowerCase();
  const exists = config.customIgnored.some((item) => item.toLowerCase() === key);
  const nextIgnored = exists ? [...config.customIgnored] : [...config.customIgnored, name];
  // Remove from watchlist if present
  const nextWatchlist = config.watchlist.filter((item) => item.toLowerCase() !== key);
  return {
    name,
    added: !exists,
    config: cleanConfig({ ...config, watchlist: nextWatchlist, customIgnored: nextIgnored }),
  };
}

export function removeFromCustomIgnored(config, rawName) {
  const name = normalizeProcessName(rawName);
  const key = name.toLowerCase();
  const nextIgnored = config.customIgnored.filter((item) => item.toLowerCase() !== key);
  return {
    name,
    removed: nextIgnored.length !== config.customIgnored.length,
    config: cleanConfig({ ...config, customIgnored: nextIgnored }),
  };
}
