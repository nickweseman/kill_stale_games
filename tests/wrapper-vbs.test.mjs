import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runWrapperScenario } from './helpers/sandbox.mjs';

describe('kill_processes_wrapper.vbs execution (sandboxed)', () => {
  it('creates kill_processes_logs and captures both stdout and stderr into a timestamped log', () => {
    const res = runWrapperScenario({
      precreateLogDir: false,
      stubBatContent: [
        '@echo off',
        'echo WRAPPER_TEST_STDOUT',
        'echo WRAPPER_TEST_STDERR 1>&2',
        '',
      ].join('\r\n'),
    });

    assert.equal(res.status, 0);
    assert.equal(res.stderr.trim(), '');
    assert.equal(res.logDirExists, true);
    assert.equal(res.logFiles.length, 1);
    assert.match(res.logFiles[0], /^kill_process_\d{8}_\d{6}\.log$/);

    const logText = res.logContents[res.logFiles[0]];
    assert.ok(logText.includes('WRAPPER_TEST_STDOUT'), 'Log should capture stdout');
    assert.ok(logText.includes('WRAPPER_TEST_STDERR'), 'Log should capture stderr');
  });

  it('handles folder paths containing spaces cleanly', () => {
    const res = runWrapperScenario({
      dirName: 'kill processes with spaces',
      stubBatContent: '@echo off\r\necho SPACED_PATH_OK\r\n',
    });

    assert.equal(res.status, 0);
    assert.equal(res.logFiles.length, 1);
    assert.ok(res.logContents[res.logFiles[0]].includes('SPACED_PATH_OK'));
  });

  it('prunes kill_process_*.log older than 7 days in logs, script, and parent dirs while preserving recent and unrelated files', () => {
    const res = runWrapperScenario({
      precreateLogDir: true,
      seedFiles: [
        // Should be DELETED (> 7 days, matching prefix + .log)
        { scope: 'logs', name: 'kill_process_20250101_000001.log', ageDays: 10 },
        { scope: 'script', name: 'kill_process_20250101_000002.log', ageDays: 10 },
        { scope: 'parent', name: 'kill_process_20250101_000003.log', ageDays: 10 },
        // Case-insensitive match should also be DELETED
        { scope: 'logs', name: 'KILL_PROCESS_20250101_000004.LOG', ageDays: 12 },

        // Should be KEPT (< 7 days)
        { scope: 'logs', name: 'kill_process_20261210_120000.log', ageDays: 2 },
        { scope: 'script', name: 'kill_process_20261211_120000.log', ageDays: 1 },

        // Should be KEPT (wrong prefix or wrong extension, even when old)
        { scope: 'logs', name: 'other_tool_20250101.log', ageDays: 30 },
        { scope: 'logs', name: 'kill_process_20250101_000005.txt', ageDays: 30 },
        { scope: 'parent', name: 'unrelated_parent.log', ageDays: 30 },
      ],
    });

    assert.equal(res.status, 0);

    // Deleted old logs
    assert.equal(res.logFiles.includes('kill_process_20250101_000001.log'), false);
    assert.equal(res.logFiles.includes('KILL_PROCESS_20250101_000004.LOG'), false);
    assert.equal(res.scriptDirFiles.includes('kill_process_20250101_000002.log'), false);
    assert.equal(res.parentDirFiles.includes('kill_process_20250101_000003.log'), false);

    // Preserved recent logs and unrelated files
    assert.equal(res.logFiles.includes('kill_process_20261210_120000.log'), true);
    assert.equal(res.logFiles.includes('other_tool_20250101.log'), true);
    assert.equal(res.logFiles.includes('kill_process_20250101_000005.txt'), true);
    assert.equal(res.scriptDirFiles.includes('kill_process_20261211_120000.log'), true);
    assert.equal(res.parentDirFiles.includes('unrelated_parent.log'), true);

    // Plus the newly created log from this run
    const createdLogs = res.logFiles.filter(
      (f) => /^kill_process_\d{8}_\d{6}\.log$/.test(f) && f !== 'kill_process_20261210_120000.log',
    );
    assert.equal(createdLogs.length, 1);
  });
});
