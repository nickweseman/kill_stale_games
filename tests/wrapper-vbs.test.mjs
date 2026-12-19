import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  BAT_PATH,
  INSTALL_ELEVATED_BAT_PATH,
  START_WEBAPP_ADMIN_BAT_PATH,
  START_WEBAPP_BAT_PATH,
  START_WEBAPP_HIDDEN_VBS_PATH,
  VBS_PATH,
  runWrapperScenario,
} from './helpers/sandbox.mjs';

describe('Windows .bat and .vbs Task Scheduler wrappers', () => {
  it('batch and VBS files use CRLF line endings and no headless 60s timeout', () => {
    for (const filePath of [
      BAT_PATH,
      VBS_PATH,
      START_WEBAPP_BAT_PATH,
      START_WEBAPP_ADMIN_BAT_PATH,
      INSTALL_ELEVATED_BAT_PATH,
      START_WEBAPP_HIDDEN_VBS_PATH,
    ]) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(content.includes('\r\n'), `${filePath} should use CRLF`);
      assert.equal(
        content.replace(/\r\n/g, '').includes('\n'),
        false,
        `${filePath} should not contain bare LF`,
      );
    }

    const bat = fs.readFileSync(BAT_PATH, 'utf8');
    assert.equal(/timeout\s+\/t\s+60/i.test(bat), false, '60-second headless timeout should be removed');
    assert.match(bat, /src\\cli\.mjs/);

    const hiddenVbs = fs.readFileSync(START_WEBAPP_HIDDEN_VBS_PATH, 'utf8');
    assert.match(hiddenVbs, /objShell\.Run\(.*,\s*0,\s*True\)/i, 'hidden webapp VBS should wait for exit code');
    assert.match(hiddenVbs, /WScript\.Quit\s+exitCode/i, 'hidden webapp VBS should propagate exit code');

    const installBat = fs.readFileSync(INSTALL_ELEVATED_BAT_PATH, 'utf8');
    assert.match(installBat, /-RestartCount\s+999/, 'installer should configure RestartCount');
    assert.match(installBat, /-RestartInterval\s+\(New-TimeSpan\s+-Minutes\s+1\)/, 'installer should configure RestartInterval');
    assert.match(installBat, /_Nick/, 'installer should set Task Scheduler Author to _Nick');
  });

  it('creates kill_processes_logs, captures stdout+stderr, handles spaces in path, and propagates exit codes', () => {
    const okRes = runWrapperScenario({
      dirName: 'kill processes with spaces',
      stubBatContent: [
        '@echo off',
        'echo WRAPPER_STDOUT_OK',
        'echo WRAPPER_STDERR_OK 1>&2',
        'exit /b 0',
        '',
      ].join('\r\n'),
      seedFiles: [
        // Legacy parent-folder files should NOT be touched by Phase 2 wrapper
        { scope: 'parent', name: 'kill_process_20250101_000001.log', ageDays: 30 },
      ],
    });

    assert.equal(okRes.status, 0);
    assert.equal(okRes.logDirExists, true);
    assert.equal(okRes.logFiles.length, 1);
    assert.match(okRes.logFiles[0], /^kill_process_\d{8}_\d{6}\.log$/);

    const logText = okRes.logContents[okRes.logFiles[0]];
    assert.ok(logText.includes('WRAPPER_STDOUT_OK'));
    assert.ok(logText.includes('WRAPPER_STDERR_OK'));
    assert.equal(
      okRes.parentDirFiles.includes('kill_process_20250101_000001.log'),
      true,
      'Phase 2 wrapper should no longer touch parent folder files',
    );

    // Non-zero exit code propagation (fixes Phase 1 quirk 10)
    const failRes = runWrapperScenario({
      stubBatContent: '@echo off\r\necho FAIL_TEST 1>&2\r\nexit /b 7\r\n',
    });
    assert.equal(failRes.status, 7);
  });
});
