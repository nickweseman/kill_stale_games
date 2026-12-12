import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const BAT_PATH = path.join(REPO_ROOT, 'kill_processes.bat');
export const VBS_PATH = path.join(REPO_ROOT, 'kill_processes_wrapper.vbs');
export const START_WEBAPP_BAT_PATH = path.join(REPO_ROOT, 'start_webapp.bat');
export const START_WEBAPP_ADMIN_BAT_PATH = path.join(REPO_ROOT, 'start_webapp_admin.bat');
export const INSTALL_ELEVATED_BAT_PATH = path.join(REPO_ROOT, 'install_elevated_autostart.bat');
export const START_WEBAPP_HIDDEN_VBS_PATH = path.join(REPO_ROOT, 'start_webapp_hidden.vbs');

export function makeTempDir(prefix = 'ksg-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Runs a copy of the real `kill_processes_wrapper.vbs` via `cscript.exe` inside
 * `<tempParent>/<dirName>` with a fast stub `kill_processes.bat`.
 */
export function runWrapperScenario({
  dirName = 'kill_processes',
  stubBatContent = '@echo off\r\necho STUB_STDOUT_LINE\r\necho STUB_STDERR_LINE 1>&2\r\nexit /b 0\r\n',
  precreateLogDir = false,
  seedFiles = [],
} = {}) {
  const tempParent = makeTempDir('ksg-vbs-');
  const scriptDir = path.join(tempParent, dirName);
  const logDir = path.join(scriptDir, 'kill_processes_logs');

  try {
    fs.mkdirSync(scriptDir, { recursive: true });
    if (precreateLogDir) {
      fs.mkdirSync(logDir, { recursive: true });
    }

    const vbsCopy = path.join(scriptDir, 'kill_processes_wrapper.vbs');
    fs.copyFileSync(VBS_PATH, vbsCopy);
    fs.writeFileSync(path.join(scriptDir, 'kill_processes.bat'), stubBatContent, 'utf8');

    const nowMs = Date.now();
    for (const file of seedFiles) {
      const baseDir =
        file.scope === 'logs' ? logDir : file.scope === 'script' ? scriptDir : tempParent;
      fs.mkdirSync(baseDir, { recursive: true });
      const filePath = path.join(baseDir, file.name);
      fs.writeFileSync(filePath, file.content ?? `seed ${file.name}\n`, 'utf8');
      const targetTime = new Date(nowMs - file.ageDays * 24 * 60 * 60 * 1000);
      fs.utimesSync(filePath, targetTime, targetTime);
    }

    const result = spawnSync('cscript.exe', ['//nologo', vbsCopy], {
      cwd: tempParent,
      encoding: 'utf8',
      timeout: 15_000,
    });

    if (result.error) throw result.error;

    const listFiles = (dir) =>
      fs.existsSync(dir)
        ? fs
            .readdirSync(dir)
            .filter((name) => fs.statSync(path.join(dir, name)).isFile())
            .sort()
        : [];

    const logFiles = listFiles(logDir);
    const logContents = Object.fromEntries(
      logFiles.map((name) => [name, fs.readFileSync(path.join(logDir, name), 'utf8')]),
    );

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      logDirExists: fs.existsSync(logDir),
      logFiles,
      logContents,
      scriptDirFiles: listFiles(scriptDir),
      parentDirFiles: listFiles(tempParent),
    };
  } finally {
    fs.rmSync(tempParent, { recursive: true, force: true });
  }
}
