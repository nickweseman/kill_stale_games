import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addToWatchlist, createDefaultConfig } from '../src/config.mjs';
import { computeElapsedMinutes, evaluateProcesses, extractUsername } from '../src/evaluator.mjs';

const NOW = Date.parse('2026-12-12T20:00:00.000Z');
const minsAgo = (m) => new Date(NOW - m * 60_000).toISOString();

describe('evaluator core logic (all Phase 1 quirks fixed)', () => {
  it('extracts usernames from DOMAIN\\User and bare User strings', () => {
    assert.equal(extractUsername('DESKTOP-123\\NickRemote'), 'nickremote');
    assert.equal(extractUsername('NickRemote'), 'nickremote');
    assert.equal(extractUsername(''), '');
    assert.equal(extractUsername(null), '');
  });

  it('computes multi-day elapsed minutes without 24-hour wraparound (fixes Phase 1 quirk)', () => {
    // 25 hours = 1500 minutes (Phase 1 wrapped this to 60 minutes and skipped killing!)
    assert.equal(computeElapsedMinutes(minsAgo(25 * 60), NOW), 1500);
    // 3 days + 15 minutes = 4335 minutes
    assert.equal(computeElapsedMinutes(minsAgo(72 * 60 + 15), NOW), 4335);
    // Boundary checks
    assert.equal(computeElapsedMinutes(minsAgo(179), NOW), 179);
    assert.equal(computeElapsedMinutes(minsAgo(180), NOW), 180);
  });

  it('kills watched games >= 180 min including 25h+ runtimes and special characters, strictly for targetUser', () => {
    const specialGame = "Bob's & Alice's (Co-op) [100%]!.exe";
    const cfg = addToWatchlist(createDefaultConfig(), specialGame).config;

    const res = evaluateProcesses({
      config: cfg,
      nowMs: NOW,
      selfPid: 99999,
      processes: [
        // Stale watched (exact 180 min) -> KILL
        { pid: 101, name: 'Cuphead.exe', owner: 'GAMINGPC\\NickRemote', startTime: minsAgo(180) },
        // Stale watched (25 hours = 1500 min) -> KILL (multi-day bug fixed!)
        { pid: 102, name: 'HogwartsLegacy.exe', owner: 'NickRemote', startTime: minsAgo(1500) },
        // Stale watched with spaces & special characters -> KILL
        { pid: 103, name: specialGame, owner: 'GAMINGPC\\NickRemote', startTime: minsAgo(210) },
        // Fresh watched (179 min) -> KEEP
        { pid: 104, name: 'Rayman Legends.exe', owner: 'NickRemote', startTime: minsAgo(179) },
        // Another user running Cuphead for 400 min -> IGNORE (owner mismatch fixed!)
        { pid: 105, name: 'Cuphead.exe', owner: 'GAMINGPC\\nickw', startTime: minsAgo(400) },
        // Multi-instance: second fresh Cuphead under NickRemote -> KEEP PID 106, only kill PID 101!
        { pid: 106, name: 'Cuphead.exe', owner: 'GAMINGPC\\NickRemote', startTime: minsAgo(25) },
      ],
    });

    assert.deepEqual(
      res.toKill.map((p) => ({ pid: p.pid, name: p.name, elapsed: p.elapsedMinutes })),
      [
        { pid: 101, name: 'Cuphead.exe', elapsed: 180 },
        { pid: 102, name: 'HogwartsLegacy.exe', elapsed: 1500 },
        { pid: 103, name: specialGame, elapsed: 210 },
      ],
    );
    assert.deepEqual(
      res.watchedUnderThreshold.map((p) => p.pid).sort((a, b) => a - b),
      [104, 106],
    );
    // Watched game owned by another user is reported separately and NEVER killed
    assert.deepEqual(
      res.otherUserWatched.map((p) => ({ pid: p.pid, name: p.name, owner: p.owner })),
      [{ pid: 105, name: 'Cuphead.exe', owner: 'GAMINGPC\\nickw' }],
    );
  });

  it('detects watched games immediately at 0 minutes elapsed without waiting for threshold', () => {
    const cfg = createDefaultConfig();
    const res = evaluateProcesses({
      config: cfg,
      nowMs: NOW,
      selfPid: 99999,
      processes: [
        { pid: 801, name: 'Rayman Legends.exe', owner: 'PC\\NickRemote', startTime: minsAgo(0) },
      ],
    });

    assert.equal(res.toKill.length, 0);
    assert.equal(res.watchedUnderThreshold.length, 1);
    assert.equal(res.watchedUnderThreshold[0].elapsedMinutes, 0);
    assert.equal(res.summary.watchedRunning, 1);
    assert.equal(res.liveTargetProcesses[0].status, 'watched');
  });

  it('auto-detects unrecognized NickRemote processes >= 180 min as candidates while filtering system/Sunshine/launchers/browsers/utilities', () => {
    const cfg = createDefaultConfig();

    const res = evaluateProcesses({
      config: cfg,
      nowMs: NOW,
      selfPid: 99999,
      processes: [
        // Should be detected as CANDIDATES
        {
          pid: 201,
          name: 'Split Fiction (2025).exe',
          owner: 'PC\\NickRemote',
          startTime: minsAgo(195),
          executablePath: 'D:\\Games\\Split Fiction\\Split Fiction (2025).exe',
          windowTitle: 'Split Fiction',
        },
        {
          pid: 202,
          name: 'Hades & Friends!.exe',
          owner: 'NickRemote',
          startTime: minsAgo(180),
          executablePath: 'D:\\Games\\Hades\\Hades & Friends!.exe',
          windowTitle: null,
        },
        // Unrecognized under 180 min -> NOT yet a candidate (still visible in liveTargetProcesses)
        {
          pid: 203,
          name: 'BrandNewGame.exe',
          owner: 'NickRemote',
          startTime: minsAgo(45),
          executablePath: 'D:\\Games\\BrandNewGame.exe',
        },
        // Unrecognized >= 180 min owned by ANOTHER user -> NOT a candidate
        {
          pid: 204,
          name: 'OtherUsersApp.exe',
          owner: 'PC\\nickw',
          startTime: minsAgo(400),
          executablePath: 'C:\\Tools\\OtherUsersApp.exe',
        },
        // Built-in ignored categories running > 500 min -> NOT candidates
        { pid: 301, name: 'sunshine.exe', owner: 'NickRemote', startTime: minsAgo(600), executablePath: 'C:\\Program Files\\Sunshine\\sunshine.exe' },
        { pid: 302, name: 'explorer.exe', owner: 'NickRemote', startTime: minsAgo(600), executablePath: 'C:\\Windows\\explorer.exe' },
        { pid: 303, name: 'UnknownWinHelper.exe', owner: 'NickRemote', startTime: minsAgo(600), executablePath: 'C:\\Windows\\System32\\UnknownWinHelper.exe' },
        { pid: 304, name: 'steam.exe', owner: 'NickRemote', startTime: minsAgo(600), executablePath: 'C:\\Program Files (x86)\\Steam\\steam.exe' },
        { pid: 305, name: 'chrome.exe', owner: 'NickRemote', startTime: minsAgo(600), executablePath: 'C:\\Program Files\\Google\\Chrome\\chrome.exe' },
        { pid: 306, name: 'Discord.exe', owner: 'NickRemote', startTime: minsAgo(600), executablePath: 'C:\\Users\\NickRemote\\AppData\\Local\\Discord\\Discord.exe' },
        { pid: 307, name: 'OneDrive.exe', owner: 'NickRemote', startTime: minsAgo(600), executablePath: 'C:\\Users\\NickRemote\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe' },
        // Watched `Launcher.exe` still takes precedence over ignore lists
        { pid: 308, name: 'Launcher.exe', owner: 'NickRemote', startTime: minsAgo(200), executablePath: 'D:\\Games\\SomeGame\\Launcher.exe' },
      ],
    });

    assert.deepEqual(
      res.candidates.map((c) => c.name),
      ['Split Fiction (2025).exe', 'Hades & Friends!.exe'],
    );
    assert.deepEqual(
      res.toKill.map((p) => p.name),
      ['Launcher.exe'],
    );
    assert.ok(res.liveTargetProcesses.some((p) => p.name === 'BrandNewGame.exe' && p.status === 'running'));
  });

  it('refuses to kill protected processes or selfPid even if manually placed in config.json watchlist', () => {
    const cfg = createDefaultConfig();
    cfg.watchlist.push('sunshine.exe', 'explorer.exe', 'MyChecker.exe');

    const res = evaluateProcesses({
      config: cfg,
      nowMs: NOW,
      selfPid: 5555,
      processes: [
        { pid: 5001, name: 'sunshine.exe', owner: 'NickRemote', startTime: minsAgo(900) },
        { pid: 5002, name: 'explorer.exe', owner: 'NickRemote', startTime: minsAgo(900) },
        { pid: 5555, name: 'MyChecker.exe', owner: 'NickRemote', startTime: minsAgo(900) },
      ],
    });

    assert.equal(res.toKill.length, 0);
    assert.equal(res.blockedKills.length, 3);
  });
});
