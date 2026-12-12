import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { formatRunReport, runCheck } from '../src/runner.mjs';
import { parseProcessSnapshotJson } from '../src/windows-processes.mjs';
import { makeTempDir } from './helpers/sandbox.mjs';

const NOW = Date.parse('2026-12-12T20:00:00.000Z');
const minsAgo = (m) => new Date(NOW - m * 60_000).toISOString();

describe('runner orchestration, log pruning, and PowerShell JSON parser', () => {
  it('parseProcessSnapshotJson handles single object, array, BOM, and special characters', () => {
    const single = parseProcessSnapshotJson(
      '\uFEFF{"processes":{"pid":42,"name":"Duck Detective - The Secret Salami.exe","owner":"PC\\\\NickRemote","startTime":"2026-12-12T15:00:00.000Z","executablePath":"D:\\\\Games\\\\Duck Detective.exe","windowTitle":"Duck Detective"},"warnings":"Sample warning"}',
    );
    assert.equal(single.processes.length, 1);
    assert.equal(single.processes[0].name, 'Duck Detective - The Secret Salami.exe');
    assert.equal(single.warnings.length, 1);

    const empty = parseProcessSnapshotJson('');
    assert.equal(empty.processes.length, 0);
    assert.equal(empty.warnings.length, 1);
  });

  it('runs enforcement, updates state.json, kills by integer PID, and prunes old logs', () => {
    const dir = makeTempDir('ksg-run-');
    try {
      const configPath = path.join(dir, 'config.json');
      const statePath = path.join(dir, 'data', 'state.json');
      const logDir = path.join(dir, 'kill_processes_logs');
      fs.mkdirSync(logDir, { recursive: true });

      // Seed old & recent logs + unrelated file
      const oldLog = path.join(logDir, 'kill_process_20250101_000000.log');
      const newLog = path.join(logDir, 'kill_process_20261211_120000.log');
      const otherFile = path.join(logDir, 'notes.log');
      for (const f of [oldLog, newLog, otherFile]) fs.writeFileSync(f, 'log\n');
      const oldTime = new Date(NOW - 10 * 24 * 60 * 60 * 1000);
      const recentTime = new Date(NOW - 2 * 24 * 60 * 60 * 1000);
      fs.utimesSync(oldLog, oldTime, oldTime);
      fs.utimesSync(otherFile, oldTime, oldTime);
      fs.utimesSync(newLog, recentTime, recentTime);

      const killedPids = [];
      const res = runCheck({
        configPath,
        statePath,
        logDir,
        dryRun: false,
        source: 'scheduled',
        nowMs: NOW,
        listProcesses: () => ({
          processes: [
            { pid: 4001, name: 'Rayman Legends.exe', owner: 'PC\\NickRemote', startTime: minsAgo(240) },
            { pid: 4002, name: 'New Co-op Game & More!.exe', owner: 'PC\\NickRemote', startTime: minsAgo(190), windowTitle: 'New Co-op Game' },
          ],
          warnings: [],
        }),
        killProcess: (pid) => {
          killedPids.push(pid);
          return { ok: true, error: null };
        },
      });

      assert.deepEqual(killedPids, [4001]);
      assert.equal(res.runMeta.killedCount, 1);
      assert.equal(res.runMeta.candidateCount, 1);
      assert.equal(res.state.killHistory.length, 1);
      assert.equal(res.state.killHistory[0].name, 'Rayman Legends.exe');
      assert.ok(res.state.candidates['new co-op game & more!.exe']);

      // Old log deleted, recent log and unrelated file kept
      assert.equal(fs.existsSync(oldLog), false);
      assert.equal(fs.existsSync(newLog), true);
      assert.equal(fs.existsSync(otherFile), true);

      const report = formatRunReport(res);
      assert.match(report, /Rayman Legends\.exe \(PID 4001.*KILLED/);
      assert.match(report, /New Co-op Game & More!\.exe/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('dry-run scan never calls killProcess and still detects candidates', () => {
    const dir = makeTempDir('ksg-dry-');
    try {
      let killCalled = false;
      const res = runCheck({
        configPath: path.join(dir, 'config.json'),
        statePath: path.join(dir, 'data', 'state.json'),
        logDir: path.join(dir, 'logs'),
        dryRun: true,
        source: 'webapp-scan',
        nowMs: NOW,
        listProcesses: () => ({
          processes: [
            { pid: 5001, name: 'Cuphead.exe', owner: 'NickRemote', startTime: minsAgo(250) },
            { pid: 5002, name: 'Mysterious Game.exe', owner: 'NickRemote', startTime: minsAgo(200) },
          ],
          warnings: [],
        }),
        killProcess: () => {
          killCalled = true;
          return { ok: true };
        },
      });

      assert.equal(killCalled, false);
      assert.equal(res.runMeta.dryRun, true);
      assert.equal(res.runMeta.staleWatchedCount, 1);
      assert.equal(res.runMeta.candidateCount, 1);
      assert.ok(res.state.candidates['mysterious game.exe']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
