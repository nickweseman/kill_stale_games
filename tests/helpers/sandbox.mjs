import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const BAT_PATH = path.join(REPO_ROOT, 'kill_processes.bat');
export const VBS_PATH = path.join(REPO_ROOT, 'kill_processes_wrapper.vbs');

const CSC_CANDIDATES = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
];

const MOCK_TOOL_CS = `
using System;
using System.IO;
using System.Text.RegularExpressions;

class MockTool {
    static string RawArgs() {
        string line = Environment.CommandLine.TrimStart();
        if (line.StartsWith("\\"")) {
            int end = line.IndexOf('"', 1);
            return end >= 0 ? line.Substring(end + 1).Trim() : "";
        }
        int sp = line.IndexOfAny(new[] { ' ', '\\t' });
        return sp >= 0 ? line.Substring(sp + 1).Trim() : "";
    }

    static int Main(string[] args) {
        string tool = Path.GetFileNameWithoutExtension(Environment.GetCommandLineArgs()[0]).ToLowerInvariant();
        string raw = RawArgs();

        if (tool == "taskkill") {
            string log = Environment.GetEnvironmentVariable("MOCK_TASKKILL_LOG");
            if (!string.IsNullOrEmpty(log)) File.AppendAllText(log, raw + Environment.NewLine);
            Console.WriteLine("SUCCESS: Mock taskkill " + raw);
            return 0;
        }

        if (tool == "timeout") {
            string log = Environment.GetEnvironmentVariable("MOCK_TIMEOUT_LOG");
            if (!string.IsNullOrEmpty(log)) File.AppendAllText(log, raw + Environment.NewLine);
            return 0;
        }

        if (tool == "powershell") {
            string log = Environment.GetEnvironmentVariable("MOCK_PS_LOG");
            if (!string.IsNullOrEmpty(log)) File.AppendAllText(log, raw + Environment.NewLine);

            if (raw.IndexOf("Get-Date", StringComparison.OrdinalIgnoreCase) >= 0) {
                Console.WriteLine(Environment.GetEnvironmentVariable("MOCK_NOW") ?? "");
                return 0;
            }

            Match m = Regex.Match(raw, @"-Name\\s+'([^']+)'");
            if (m.Success) {
                string target = m.Groups[1].Value;
                string procsFile = Environment.GetEnvironmentVariable("MOCK_PROCS_FILE");
                if (!string.IsNullOrEmpty(procsFile) && File.Exists(procsFile)) {
                    foreach (string entry in File.ReadAllLines(procsFile)) {
                        int sep = entry.IndexOf('|');
                        if (sep <= 0) continue;
                        string name = entry.Substring(0, sep);
                        string startTime = entry.Substring(sep + 1);
                        if (string.Equals(name, target, StringComparison.OrdinalIgnoreCase)) {
                            Console.WriteLine(startTime);
                            return 0;
                        }
                    }
                }
            }
            return 0;
        }

        Console.Error.WriteLine("Unknown mock tool: " + tool);
        return 2;
    }
}
`;

let cachedMockExe = null;
let cachedBuildDir = null;

function getMockToolExe() {
  if (cachedMockExe && fs.existsSync(cachedMockExe)) {
    return cachedMockExe;
  }

  const csc = CSC_CANDIDATES.find((p) => fs.existsSync(p));
  if (!csc) {
    throw new Error('Could not find Windows .NET csc.exe to compile test mock executables');
  }

  cachedBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ksg-mockbuild-'));
  const csPath = path.join(cachedBuildDir, 'MockTool.cs');
  const exePath = path.join(cachedBuildDir, 'mocktool.exe');
  fs.writeFileSync(csPath, MOCK_TOOL_CS, 'utf8');

  const build = spawnSync(csc, ['/nologo', '/optimize+', `/out:${exePath}`, csPath], {
    encoding: 'utf8',
    timeout: 30_000,
  });

  if (build.error) throw build.error;
  if (build.status !== 0) {
    throw new Error(`Failed to compile mock tool:\n${build.stdout}\n${build.stderr}`);
  }

  cachedMockExe = exePath;
  process.once('exit', () => {
    try {
      if (cachedBuildDir) fs.rmSync(cachedBuildDir, { recursive: true, force: true });
    } catch {
      // best-effort temp cleanup
    }
  });

  return cachedMockExe;
}

/**
 * Extracts the raw `processList` value and parsed tokens from `kill_processes.bat`.
 */
export function parseProcessList(batContent) {
  const match = batContent.match(/^set\s+"processList=(.*)"\r?$/m);
  if (!match) {
    throw new Error('Could not find set "processList=..." line in kill_processes.bat');
  }
  const raw = match[1];
  const tokens = [];
  let i = 0;

  while (i < raw.length) {
    while (i < raw.length && raw[i] === ' ') i++;
    if (i >= raw.length) break;

    if (raw[i] === '"') {
      const start = i;
      i++;
      while (i < raw.length && raw[i] !== '"') i++;
      if (i >= raw.length) {
        throw new Error(`Unclosed double quote in processList starting at offset ${start}`);
      }
      const value = raw.slice(start + 1, i);
      tokens.push({ raw: raw.slice(start, i + 1), value, quoted: true });
      i++;
    } else {
      const start = i;
      while (i < raw.length && raw[i] !== ' ') {
        if (raw[i] === '"') {
          throw new Error(`Unexpected quote inside unquoted token at offset ${i}`);
        }
        i++;
      }
      const value = raw.slice(start, i);
      tokens.push({ raw: value, value, quoted: false });
    }
  }

  return { raw, tokens };
}

function readLogLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const text = fs.readFileSync(filePath, 'utf8');
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Runs a copy of the real `kill_processes.bat` in a temp directory with compiled
 * stub executables (`powershell.exe`, `taskkill.exe`, `timeout.exe`) ahead of
 * System32 on PATH. Never touches real running processes or real logs.
 *
 * @param {object} options
 * @param {Record<string, string>} [options.processes] Map of process basename (without .exe) -> start time string (`MM/dd/yyyy hh:mm:ss tt`)
 * @param {string} [options.now] Current 24-hour time string (`HH mm ss`), e.g. `14 30 00`
 */
export function runBatchScenario({ processes = {}, now = '14 00 00' } = {}) {
  const mockExe = getMockToolExe();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ksg-bat-'));
  const mockBin = path.join(tempRoot, 'mockbin');
  const workDir = path.join(tempRoot, 'work');
  fs.mkdirSync(mockBin);
  fs.mkdirSync(workDir);

  const psLog = path.join(tempRoot, 'powershell.log');
  const tkLog = path.join(tempRoot, 'taskkill.log');
  const toLog = path.join(tempRoot, 'timeout.log');
  const procsFile = path.join(tempRoot, 'procs.txt');

  try {
    const batCopy = path.join(workDir, 'kill_processes.bat');
    fs.copyFileSync(BAT_PATH, batCopy);

    fs.copyFileSync(mockExe, path.join(mockBin, 'powershell.exe'));
    fs.copyFileSync(mockExe, path.join(mockBin, 'taskkill.exe'));
    fs.copyFileSync(mockExe, path.join(mockBin, 'timeout.exe'));

    const procLines = Object.entries(processes).map(([name, start]) => `${name}|${start}`);
    fs.writeFileSync(procsFile, procLines.join('\r\n'), 'utf8');

    const env = {
      ...process.env,
      PATH: `${mockBin};${process.env.PATH || ''}`,
      MOCK_NOW: now,
      MOCK_PROCS_FILE: procsFile,
      MOCK_PS_LOG: psLog,
      MOCK_TASKKILL_LOG: tkLog,
      MOCK_TIMEOUT_LOG: toLog,
    };

    const result = spawnSync('cmd.exe', ['/d', '/c', batCopy], {
      cwd: workDir,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });

    if (result.error) throw result.error;

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      powershellCalls: readLogLines(psLog),
      taskkillCalls: readLogLines(tkLog),
      timeoutCalls: readLogLines(toLog),
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

/**
 * Runs a copy of the real `kill_processes_wrapper.vbs` via `cscript.exe` inside
 * `<tempParent>/<dirName>` with a fast stub `kill_processes.bat`.
 *
 * @param {object} options
 * @param {string} [options.dirName] Subfolder name under the temp parent (supports spaces)
 * @param {string} [options.stubBatContent] Contents of stub `kill_processes.bat`
 * @param {boolean} [options.precreateLogDir] Whether to create `kill_processes_logs` beforehand
 * @param {Array<{ scope: 'logs'|'script'|'parent', name: string, ageDays: number, content?: string }>} [options.seedFiles]
 */
export function runWrapperScenario({
  dirName = 'kill_processes',
  stubBatContent = '@echo off\r\necho STUB_STDOUT_LINE\r\necho STUB_STDERR_LINE 1>&2\r\n',
  precreateLogDir = false,
  seedFiles = [],
} = {}) {
  const tempParent = fs.mkdtempSync(path.join(os.tmpdir(), 'ksg-vbs-'));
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
      cwd: tempParent, // intentionally different from scriptDir to verify relative path resolution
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
