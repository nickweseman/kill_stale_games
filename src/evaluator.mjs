import { classifyIgnoredProcess, isProtectedProcess } from './filters.mjs';

/**
 * Extracts the bare Windows username from `DOMAIN\\User` or `User`.
 */
export function extractUsername(owner) {
  if (!owner || typeof owner !== 'string') return '';
  const trimmed = owner.trim();
  const slash = trimmed.lastIndexOf('\\');
  return (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).toLowerCase();
}

/**
 * Computes elapsed whole minutes from an ISO-8601 timestamp or epoch ms.
 * Handles multi-day runtimes accurately (fixing Phase 1's 24-hour wraparound bug).
 */
export function computeElapsedMinutes(startTime, nowMs) {
  if (startTime == null) return null;
  const startMs = typeof startTime === 'number' ? startTime : Date.parse(startTime);
  if (!Number.isFinite(startMs)) return null;
  const diffMs = nowMs - startMs;
  if (diffMs < 0) return 0;
  return Math.floor(diffMs / 60_000);
}

/**
 * Pure evaluator: inspects a snapshot of Windows processes against `config`.
 *
 * Precedence for processes owned by `config.targetUser`:
 * 1. Exact case-insensitive match in `config.watchlist` -> enforce threshold (unless protected/selfPid)
 * 2. Protected / customIgnored / enabled built-in ignore category -> ignored
 * 3. Everything else -> candidate if elapsedMinutes >= thresholdMinutes, else unclassified
 */
export function evaluateProcesses({ processes, config, nowMs = Date.now(), selfPid = process.pid }) {
  const targetUserLower = extractUsername(config.targetUser);
  const threshold = config.thresholdMinutes;
  const watchlistMap = new Map(
    (config.watchlist || []).map((name) => [name.toLowerCase(), name]),
  );

  const toKill = [];
  const blockedKills = [];
  const watchedUnderThreshold = [];
  const otherUserWatched = [];
  const candidates = [];
  const liveTargetProcesses = [];

  for (const proc of processes || []) {
    const pid = Number(proc.pid);
    const name = typeof proc.name === 'string' ? proc.name.trim() : '';
    if (!name || !Number.isInteger(pid) || pid <= 0) continue;

    const ownerUser = extractUsername(proc.owner);
    const elapsedMinutes = computeElapsedMinutes(proc.startTime, nowMs);
    const lowerName = name.toLowerCase();
    const baseRecord = {
      pid,
      name,
      owner: proc.owner || null,
      executablePath: proc.executablePath || null,
      windowTitle: proc.windowTitle || null,
      startTime: proc.startTime || null,
      elapsedMinutes,
    };

    if (!targetUserLower || ownerUser !== targetUserLower) {
      if (watchlistMap.has(lowerName)) {
        otherUserWatched.push({
          ...baseRecord,
          status: 'other-user-watched',
          reason: `Running under ${proc.owner || 'unknown user'} (not ${config.targetUser}; will not be auto-killed)`,
        });
      }
      continue;
    }

    if (watchlistMap.has(lowerName)) {
      if (isProtectedProcess(lowerName) || pid === selfPid) {
        const entry = {
          ...baseRecord,
          status: 'protected',
          reason:
            pid === selfPid
              ? 'Current checker/server process'
              : 'Protected Windows/streaming process',
        };
        blockedKills.push(entry);
        liveTargetProcesses.push(entry);
        continue;
      }

      if (elapsedMinutes !== null && elapsedMinutes >= threshold) {
        const entry = { ...baseRecord, status: 'stale-watched', reason: 'Watched game past threshold' };
        toKill.push(entry);
        liveTargetProcesses.push(entry);
      } else {
        const entry = { ...baseRecord, status: 'watched', reason: 'Watched game under threshold' };
        watchedUnderThreshold.push(entry);
        liveTargetProcesses.push(entry);
      }
      continue;
    }

    const ignoreCheck = classifyIgnoredProcess(baseRecord, config);
    if (ignoreCheck.ignored) {
      liveTargetProcesses.push({
        ...baseRecord,
        status: 'ignored',
        reason: ignoreCheck.reason,
        ignoreCategory: ignoreCheck.category,
      });
      continue;
    }

    if (elapsedMinutes !== null && elapsedMinutes >= threshold) {
      const entry = {
        ...baseRecord,
        status: 'candidate',
        reason: `Unrecognized process running >= ${threshold} min`,
      };
      candidates.push(entry);
      liveTargetProcesses.push(entry);
    } else {
      liveTargetProcesses.push({
        ...baseRecord,
        status: 'running',
        reason: 'Unrecognized process under threshold',
      });
    }
  }

  // Sort live processes: stale-watched & candidates first, then watched, then longest-running
  const statusRank = {
    'stale-watched': 0,
    candidate: 1,
    watched: 2,
    running: 3,
    protected: 4,
    ignored: 5,
  };
  liveTargetProcesses.sort((a, b) => {
    const r = (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
    if (r !== 0) return r;
    return (b.elapsedMinutes ?? -1) - (a.elapsedMinutes ?? -1);
  });

  otherUserWatched.sort((a, b) => (b.elapsedMinutes ?? -1) - (a.elapsedMinutes ?? -1));

  return {
    toKill,
    blockedKills,
    watchedUnderThreshold,
    otherUserWatched,
    candidates,
    liveTargetProcesses,
    summary: {
      totalProcessesScanned: (processes || []).length,
      targetUserProcesses: liveTargetProcesses.length,
      watchedRunning: toKill.length + watchedUnderThreshold.length + blockedKills.length,
      otherUserWatchedCount: otherUserWatched.length,
      staleWatchedCount: toKill.length,
      candidateCount: candidates.length,
      blockedKillCount: blockedKills.length,
    },
  };
}
