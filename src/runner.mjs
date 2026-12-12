import path from 'node:path';
import { DEFAULT_CONFIG_PATH, REPO_ROOT, loadConfig } from './config.mjs';
import { evaluateProcesses } from './evaluator.mjs';
import { DEFAULT_STATE_PATH, loadState, mergeRunIntoState, saveState } from './state.mjs';
import { killProcessByPid, listWindowsProcesses, pruneOldLogs } from './windows-processes.mjs';

export const DEFAULT_LOG_DIR = path.join(REPO_ROOT, 'kill_processes_logs');

/**
 * Runs a full process check (or dry-run scan), updates `data/state.json`,
 * optionally kills stale watched processes owned by `config.targetUser`,
 * and prunes old log files in `kill_processes_logs/`.
 */
export function runCheck({
  configPath = DEFAULT_CONFIG_PATH,
  statePath = DEFAULT_STATE_PATH,
  logDir = DEFAULT_LOG_DIR,
  dryRun = false,
  source = 'scheduled',
  listProcesses = listWindowsProcesses,
  killProcess = killProcessByPid,
  nowMs = Date.now(),
  selfPid = process.pid,
} = {}) {
  const startedAt = Date.now();
  const config = loadConfig(configPath);
  const prevState = loadState(statePath);

  const snapshot = listProcesses();
  const processes = snapshot.processes || [];
  const warnings = [...(snapshot.warnings || [])];

  const evaluation = evaluateProcesses({
    processes,
    config,
    nowMs,
    selfPid,
  });

  for (const blocked of evaluation.blockedKills) {
    warnings.push(
      `Refused to kill protected process "${blocked.name}" (PID ${blocked.pid}): ${blocked.reason}.`,
    );
  }

  const killResults = [];
  if (!dryRun) {
    for (const target of evaluation.toKill) {
      const outcome = killProcess(target.pid);
      killResults.push({
        pid: target.pid,
        name: target.name,
        owner: target.owner,
        elapsedMinutes: target.elapsedMinutes,
        ok: Boolean(outcome?.ok),
        error: outcome?.error || null,
      });
    }
  }

  const prunedLogs = !dryRun && logDir ? pruneOldLogs(logDir, config.keepLogDays, nowMs) : [];

  const runMeta = {
    timestamp: new Date(nowMs).toISOString(),
    source,
    dryRun: Boolean(dryRun),
    durationMs: Math.max(0, Date.now() - startedAt),
    targetUser: config.targetUser,
    thresholdMinutes: config.thresholdMinutes,
    watchlistCount: config.watchlist.length,
    totalProcessesScanned: evaluation.summary.totalProcessesScanned,
    targetUserProcesses: evaluation.summary.targetUserProcesses,
    watchedRunning: evaluation.summary.watchedRunning,
    otherUserWatchedCount: evaluation.summary.otherUserWatchedCount,
    staleWatchedCount: evaluation.summary.staleWatchedCount,
    killedCount: killResults.filter((k) => k.ok).length,
    failedKillCount: killResults.filter((k) => !k.ok).length,
    candidateCount: evaluation.summary.candidateCount,
    prunedLogCount: prunedLogs.length,
    warnings,
  };

  const state = saveState(
    mergeRunIntoState(prevState, { evaluation, killResults, runMeta, config }),
    statePath,
  );

  return { config, state, evaluation, killResults, runMeta, prunedLogs };
}

export function formatMinutes(minutes) {
  if (minutes == null || !Number.isFinite(minutes)) return 'unknown';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs === 0) return `${mins}m`;
  return `${hrs}h ${mins}m (${minutes}m)`;
}

export function formatRunReport({ evaluation, killResults, runMeta, prunedLogs }) {
  const lines = [];
  lines.push(
    `[${runMeta.timestamp}] Kill Stale Games (${runMeta.source}${runMeta.dryRun ? ', dry-run' : ''})`,
  );
  lines.push(
    `Target user: ${runMeta.targetUser} | Threshold: ${runMeta.thresholdMinutes}m | Watchlist: ${runMeta.watchlistCount} games`,
  );
  lines.push(
    `Scanned ${runMeta.totalProcessesScanned} processes (${runMeta.targetUserProcesses} owned by ${runMeta.targetUser}) in ${runMeta.durationMs}ms.`,
  );

  for (const w of runMeta.warnings) {
    lines.push(`WARNING: ${w}`);
  }

  if (evaluation.watchedUnderThreshold.length > 0) {
    lines.push('Watched games still under threshold:');
    for (const p of evaluation.watchedUnderThreshold) {
      lines.push(`  - ${p.name} (PID ${p.pid}): ${formatMinutes(p.elapsedMinutes)}`);
    }
  }

  if (runMeta.dryRun && evaluation.toKill.length > 0) {
    lines.push('Stale watched games (would kill, dry-run enabled):');
    for (const p of evaluation.toKill) {
      lines.push(`  - ${p.name} (PID ${p.pid}): ${formatMinutes(p.elapsedMinutes)}`);
    }
  }

  if (killResults.length > 0) {
    lines.push('Kill actions:');
    for (const k of killResults) {
      const status = k.ok ? 'KILLED' : `FAILED (${k.error})`;
      lines.push(`  - ${k.name} (PID ${k.pid}, ${formatMinutes(k.elapsedMinutes)}): ${status}`);
    }
  } else if (!runMeta.dryRun) {
    lines.push('No stale watched games to terminate.');
  }

  if (evaluation.candidates.length > 0) {
    lines.push('Auto-detected candidates (not watched, not ignored, >= threshold):');
    for (const c of evaluation.candidates) {
      const extra = c.windowTitle ? ` — "${c.windowTitle}"` : '';
      lines.push(`  - ${c.name} (PID ${c.pid}, ${formatMinutes(c.elapsedMinutes)})${extra}`);
    }
  }

  if (prunedLogs.length > 0) {
    lines.push(`Pruned ${prunedLogs.length} old log file(s).`);
  }

  return lines.join('\n');
}
