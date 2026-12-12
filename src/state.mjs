import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, atomicWriteJson } from './config.mjs';

export const DEFAULT_STATE_PATH = path.join(REPO_ROOT, 'data', 'state.json');
const MAX_KILL_HISTORY = 200;

export function createEmptyState() {
  return {
    version: 2,
    lastRun: null,
    candidates: {},
    liveProcesses: [],
    otherUserWatched: [],
    killHistory: [],
  };
}

export function cleanState(raw) {
  const base = createEmptyState();
  if (!raw || typeof raw !== 'object') return base;

  return {
    version: 2,
    lastRun: raw.lastRun && typeof raw.lastRun === 'object' ? raw.lastRun : null,
    candidates:
      raw.candidates && typeof raw.candidates === 'object' && !Array.isArray(raw.candidates)
        ? { ...raw.candidates }
        : {},
    liveProcesses: Array.isArray(raw.liveProcesses) ? raw.liveProcesses : [],
    otherUserWatched: Array.isArray(raw.otherUserWatched) ? raw.otherUserWatched : [],
    killHistory: Array.isArray(raw.killHistory) ? raw.killHistory.slice(0, MAX_KILL_HISTORY) : [],
  };
}

export function loadState(statePath = DEFAULT_STATE_PATH) {
  if (!fs.existsSync(statePath)) {
    return createEmptyState();
  }
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return cleanState(raw);
  } catch {
    return createEmptyState();
  }
}

export function saveState(state, statePath = DEFAULT_STATE_PATH) {
  const cleaned = cleanState(state);
  atomicWriteJson(statePath, cleaned);
  return cleaned;
}

/**
 * Merges newly evaluated candidates, live processes, and kill results into state.
 * Also removes any stored candidate that is now watched or ignored.
 */
export function mergeRunIntoState(prevState, { evaluation, killResults, runMeta, config }) {
  const state = cleanState(prevState);
  const nowIso = runMeta.timestamp;
  const watchedKeys = new Set((config.watchlist || []).map((n) => n.toLowerCase()));
  const ignoredKeys = new Set((config.customIgnored || []).map((n) => n.toLowerCase()));

  // Mark existing candidates as not currently running and drop any that were watched/ignored
  const nextCandidates = {};
  for (const [key, entry] of Object.entries(state.candidates)) {
    if (watchedKeys.has(key) || ignoredKeys.has(key)) continue;
    nextCandidates[key] = { ...entry, currentlyRunning: false };
  }

  for (const cand of evaluation.candidates) {
    const key = cand.name.toLowerCase();
    const existing = nextCandidates[key];
    nextCandidates[key] = {
      key,
      name: cand.name,
      executablePath: cand.executablePath || existing?.executablePath || null,
      windowTitle: cand.windowTitle || existing?.windowTitle || null,
      firstSeen: existing?.firstSeen || nowIso,
      lastSeen: nowIso,
      maxElapsedMinutes: Math.max(existing?.maxElapsedMinutes || 0, cand.elapsedMinutes),
      lastElapsedMinutes: cand.elapsedMinutes,
      lastPid: cand.pid,
      currentlyRunning: true,
    };
  }

  const newKills = (killResults || []).map((k) => ({
    timestamp: nowIso,
    name: k.name,
    pid: k.pid,
    owner: k.owner,
    elapsedMinutes: k.elapsedMinutes,
    source: runMeta.source,
    ok: Boolean(k.ok),
    error: k.error || null,
  }));

  return {
    version: 2,
    lastRun: runMeta,
    candidates: nextCandidates,
    liveProcesses: evaluation.liveTargetProcesses,
    otherUserWatched: evaluation.otherUserWatched || [],
    killHistory: [...newKills, ...state.killHistory].slice(0, MAX_KILL_HISTORY),
  };
}

export function removeCandidateFromState(state, name) {
  const cleaned = cleanState(state);
  const key = (name || '').trim().toLowerCase();
  if (key && key in cleaned.candidates) {
    delete cleaned.candidates[key];
  }
  return cleaned;
}
