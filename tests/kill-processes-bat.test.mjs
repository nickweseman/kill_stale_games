import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { BAT_PATH, parseProcessList, runBatchScenario } from './helpers/sandbox.mjs';

const expectedProcesses = parseProcessList(fs.readFileSync(BAT_PATH, 'utf8')).tokens.map(
  (t) => t.value,
);

describe('kill_processes.bat execution (sandboxed with mocked commands)', () => {
  it('checks all 41 processes, kills nothing, and calls timeout when no games are running', () => {
    const res = runBatchScenario({ processes: {}, now: '14 30 00' });

    assert.equal(res.status, 0);
    assert.equal(res.taskkillCalls.length, 0);
    assert.equal(res.timeoutCalls.length, 1);
    assert.equal(res.timeoutCalls[0], '/t 60 /nobreak');

    // One Get-Process PowerShell invocation per watched executable (no Get-Date calls).
    assert.equal(res.powershellCalls.length, expectedProcesses.length);

    for (const proc of expectedProcesses) {
      assert.ok(
        res.stdout.includes(`Checking process: ${proc}`),
        `Expected stdout to log check for ${proc}`,
      );
    }

    // Documented Phase 1 quirk: `for /f` skips blank lines so the `else` branch never runs.
    assert.equal(res.stdout.includes('is not currently running'), false);
  });

  it('does not kill a process running for 179 minutes (just under threshold)', () => {
    const res = runBatchScenario({
      processes: { Cuphead: '12/12/2026 11:01:00 AM' },
      now: '14 00 00',
    });

    assert.equal(res.status, 0);
    assert.equal(res.taskkillCalls.length, 0);
    assert.match(res.stdout, /Process Cuphead\.exe has been running for 179 minutes\./);
    assert.match(res.stdout, /Process Cuphead\.exe has not been running for over 180 minutes\./);
  });

  it('kills a process at exactly 180 minutes with NickRemote user filter', () => {
    const res = runBatchScenario({
      processes: { Cuphead: '12/12/2026 11:00:00 AM' },
      now: '14 00 00',
    });

    assert.equal(res.status, 0);
    assert.deepEqual(res.taskkillCalls, ['/F /FI "USERNAME eq NickRemote" /IM "Cuphead.exe"']);
    assert.match(res.stdout, /Process Cuphead\.exe has been running for 180 minutes\./);
    assert.match(res.stdout, /Killing Cuphead\.exe since it has been running for over 180 minutes\./);
  });

  it('handles executable names containing spaces when querying and killing', () => {
    const res = runBatchScenario({
      processes: {
        'Rayman Legends': '12/12/2026 10:00:00 AM',
        'Duck Detective - The Ghost of Glamping': '12/12/2026 01:00:00 PM',
        'Dumb Ways to Build': '12/12/2026 09:30:00 AM',
      },
      now: '14 00 00',
    });

    assert.equal(res.status, 0);
    assert.deepEqual(res.taskkillCalls, [
      '/F /FI "USERNAME eq NickRemote" /IM "Rayman Legends.exe"',
      '/F /FI "USERNAME eq NickRemote" /IM "Dumb Ways to Build.exe"',
    ]);
    assert.match(
      res.stdout,
      /Process Duck Detective - The Ghost of Glamping\.exe has been running for 60 minutes\./,
    );
  });

  it('handles leading zeros in hours and minutes (08/09) without octal errors', () => {
    const res = runBatchScenario({
      processes: {
        Pikuniku: '12/12/2026 08:08:00 AM',
        Untitled: '12/12/2026 09:09:00 AM',
      },
      now: '11 09 00',
    });

    assert.equal(res.status, 0);
    assert.equal(res.stderr.trim(), '');
    assert.deepEqual(res.taskkillCalls, ['/F /FI "USERNAME eq NickRemote" /IM "Pikuniku.exe"']);
    assert.match(res.stdout, /Process Pikuniku\.exe has been running for 181 minutes\./);
    assert.match(res.stdout, /Process Untitled\.exe has been running for 120 minutes\./);
  });

  it('converts 12 AM (midnight) and 12 PM (noon) correctly', () => {
    const resMidnight = runBatchScenario({
      processes: { TMNT: '12/12/2026 12:15:00 AM' },
      now: '03 15 00',
    });
    assert.equal(resMidnight.status, 0);
    assert.deepEqual(resMidnight.taskkillCalls, ['/F /FI "USERNAME eq NickRemote" /IM "TMNT.exe"']);
    assert.match(resMidnight.stdout, /converted startHour=0 startMinute=15/);
    assert.match(resMidnight.stdout, /Process TMNT\.exe has been running for 180 minutes\./);

    const resNoonFresh = runBatchScenario({
      processes: { TMNT: '12/12/2026 12:15:00 PM' },
      now: '15 14 00',
    });
    assert.equal(resNoonFresh.status, 0);
    assert.equal(resNoonFresh.taskkillCalls.length, 0);
    assert.match(resNoonFresh.stdout, /converted startHour=12 startMinute=15/);
    assert.match(resNoonFresh.stdout, /Process TMNT\.exe has been running for 179 minutes\./);

    const resNoonStale = runBatchScenario({
      processes: { TMNT: '12/12/2026 12:15:00 PM' },
      now: '15 15 00',
    });
    assert.equal(resNoonStale.status, 0);
    assert.deepEqual(resNoonStale.taskkillCalls, ['/F /FI "USERNAME eq NickRemote" /IM "TMNT.exe"']);
  });

  it('handles midnight crossover by adding 1440 minutes when elapsed is negative', () => {
    const res = runBatchScenario({
      processes: {
        hollow_knight: '12/11/2026 11:00:00 PM', // 185 min by 02:05 -> kill
        DELTARUNE: '12/11/2026 11:30:00 PM', // 155 min by 02:05 -> keep
      },
      now: '02 05 00',
    });

    assert.equal(res.status, 0);
    assert.deepEqual(res.taskkillCalls, [
      '/F /FI "USERNAME eq NickRemote" /IM "hollow_knight.exe"',
    ]);
    assert.match(res.stdout, /Process hollow_knight\.exe has been running for 185 minutes\./);
    assert.match(res.stdout, /Process DELTARUNE\.exe has been running for 155 minutes\./);
  });

  it('documents Phase 1 quirk: multi-day startDate is ignored (25h runtime wraps to 60m)', () => {
    const res = runBatchScenario({
      processes: { HogwartsLegacy: '12/11/2026 01:00:00 PM' },
      now: '14 00 00',
    });

    assert.equal(res.status, 0);
    // In Phase 1, startDate is unused so 25 hours computes as 60 minutes and is NOT killed.
    // Update this test when fixing the multi-day wraparound bug in Phase 2.
    assert.equal(res.taskkillCalls.length, 0);
    assert.match(res.stdout, /Process HogwartsLegacy\.exe has been running for 60 minutes\./);
  });
});
