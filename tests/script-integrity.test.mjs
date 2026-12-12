import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { BAT_PATH, VBS_PATH, parseProcessList } from './helpers/sandbox.mjs';

const batContent = fs.readFileSync(BAT_PATH, 'utf8');
const vbsContent = fs.readFileSync(VBS_PATH, 'utf8');

describe('script integrity and Phase 1 invariants', () => {
  it('both scripts exist and use CRLF line endings', () => {
    assert.ok(batContent.length > 0, 'kill_processes.bat should not be empty');
    assert.ok(vbsContent.length > 0, 'kill_processes_wrapper.vbs should not be empty');

    assert.ok(batContent.includes('\r\n'), 'kill_processes.bat should use CRLF');
    assert.equal(
      batContent.replace(/\r\n/g, '').includes('\n'),
      false,
      'kill_processes.bat should not contain bare LF line endings',
    );

    assert.ok(vbsContent.includes('\r\n'), 'kill_processes_wrapper.vbs should use CRLF');
    assert.equal(
      vbsContent.replace(/\r\n/g, '').includes('\n'),
      false,
      'kill_processes_wrapper.vbs should not contain bare LF line endings',
    );
  });

  it('processList has balanced quotes, valid .exe entries, and no duplicates', () => {
    const { tokens } = parseProcessList(batContent);
    assert.equal(tokens.length, 41, 'Phase 1 baseline watchlist contains 41 executables');

    const seen = new Set();
    for (const token of tokens) {
      assert.ok(token.value.length > 4, `Entry too short: ${token.raw}`);
      assert.equal(
        token.value.trim(),
        token.value,
        `Entry should not have leading/trailing spaces: ${token.raw}`,
      );
      assert.ok(
        token.value.toLowerCase().endsWith('.exe'),
        `Entry must end with .exe: ${token.raw}`,
      );
      if (token.value.includes(' ')) {
        assert.equal(
          token.quoted,
          true,
          `Process name with spaces must be double-quoted: ${token.raw}`,
        );
      }

      const key = token.value.toLowerCase();
      assert.equal(seen.has(key), false, `Duplicate process entry found: ${token.value}`);
      seen.add(key);
    }
  });

  it('pins Phase 1 threshold, target username, timeout, and wrapper constants', () => {
    assert.match(batContent, /if\s+!elapsedMinutes!\s+geq\s+180/i);
    assert.match(batContent, /taskkill\s+\/F\s+\/FI\s+"USERNAME eq NickRemote"\s+\/IM\s+"!processName!"/);
    assert.match(batContent, /timeout\s+\/t\s+60\s+\/nobreak\s+>nul/i);

    assert.match(vbsContent, /Const\s+KEEP_DAYS\s*=\s*7\b/);
    assert.match(vbsContent, /SCRIPT_DIR\s*&\s*"\\kill_processes_logs"/);
    assert.match(vbsContent, /kill_process_/);
    assert.match(vbsContent, /kill_processes\.bat/);
  });
});
