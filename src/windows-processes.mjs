import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Single-call PowerShell 5.1 script that resolves process owners in one native
 * Win32 WTS call (~130ms, vs ~50s for per-process WMI GetOwner RPCs) and joins
 * them with `Win32_Process` (SessionId > 0) for exact `.exe` names, UTC ISO-8601
 * CreationDate, ExecutablePath, and MainWindowTitle.
 *
 * Emits UTF-8 JSON so spaces, quotes, and Unicode in game names survive losslessly.
 * Falls back cleanly to Get-Process if CIM is unavailable (e.g. restricted sandbox).
 */
const PS_LIST_PROCESSES_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class KsgWtsHelper {
    [StructLayout(LayoutKind.Sequential)]
    struct WTS_PROCESS_INFO {
        public int SessionId;
        public int ProcessId;
        public IntPtr pProcessName;
        public IntPtr pUserSid;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WTS_SESSION_INFO {
        public int SessionId;
        public IntPtr pWinStationName;
        public int State;
    }

    const int WTSUserName = 5;
    const int WTSDomainName = 7;

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool WTSEnumerateProcessesW(IntPtr hServer, int Reserved, int Version, out IntPtr ppProcessInfo, out int pCount);

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool WTSEnumerateSessionsW(IntPtr hServer, int Reserved, int Version, out IntPtr ppSessionInfo, out int pCount);

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool WTSQuerySessionInformationW(IntPtr hServer, int sessionId, int wtsInfoClass, out IntPtr ppBuffer, out int pBytesReturned);

    [DllImport("wtsapi32.dll")]
    static extern void WTSFreeMemory(IntPtr pMemory);

    static string QuerySessionString(int sessionId, int infoClass) {
        IntPtr buf;
        int bytes;
        if (!WTSQuerySessionInformationW(IntPtr.Zero, sessionId, infoClass, out buf, out bytes) || buf == IntPtr.Zero) {
            return null;
        }
        try {
            return Marshal.PtrToStringUni(buf);
        } finally {
            WTSFreeMemory(buf);
        }
    }

    public static Dictionary<int, string> GetSessionOwners() {
        var map = new Dictionary<int, string>();
        IntPtr pInfo;
        int count;
        if (!WTSEnumerateSessionsW(IntPtr.Zero, 0, 1, out pInfo, out count)) return map;
        try {
            int sz = Marshal.SizeOf(typeof(WTS_SESSION_INFO));
            for (int i = 0; i < count; i++) {
                var si = (WTS_SESSION_INFO)Marshal.PtrToStructure(IntPtr.Add(pInfo, i * sz), typeof(WTS_SESSION_INFO));
                string user = QuerySessionString(si.SessionId, WTSUserName);
                if (!string.IsNullOrEmpty(user)) {
                    string domain = QuerySessionString(si.SessionId, WTSDomainName);
                    map[si.SessionId] = string.IsNullOrEmpty(domain) ? user : (domain + "\\\\" + user);
                }
            }
        } finally {
            WTSFreeMemory(pInfo);
        }
        return map;
    }

    public static Dictionary<int, string> GetProcessOwners() {
        var map = new Dictionary<int, string>();
        var sidCache = new Dictionary<string, string>();
        IntPtr pInfo;
        int count;
        if (!WTSEnumerateProcessesW(IntPtr.Zero, 0, 1, out pInfo, out count)) return map;
        try {
            int sz = Marshal.SizeOf(typeof(WTS_PROCESS_INFO));
            for (int i = 0; i < count; i++) {
                var pi = (WTS_PROCESS_INFO)Marshal.PtrToStructure(IntPtr.Add(pInfo, i * sz), typeof(WTS_PROCESS_INFO));
                if (pi.pUserSid == IntPtr.Zero) continue;
                try {
                    var sid = new SecurityIdentifier(pi.pUserSid);
                    string s = sid.Value;
                    string acct;
                    if (!sidCache.TryGetValue(s, out acct)) {
                        acct = sid.Translate(typeof(NTAccount)).Value;
                        sidCache[s] = acct;
                    }
                    map[pi.ProcessId] = acct;
                } catch {}
            }
        } finally {
            WTSFreeMemory(pInfo);
        }
        return map;
    }
}
"@ -ErrorAction SilentlyContinue

$titles = @{}
foreach ($gp in (Get-Process -ErrorAction SilentlyContinue)) {
    if ($gp.MainWindowTitle) {
        $titles[$gp.Id] = $gp.MainWindowTitle
    }
}

$warnings = New-Object System.Collections.Generic.List[string]
$items = New-Object System.Collections.Generic.List[object]

$isElevated = $false
try {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    $isElevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} catch {}

$procOwners = @{}
$sessionOwners = @{}
try {
    $procOwners = [KsgWtsHelper]::GetProcessOwners()
    $sessionOwners = [KsgWtsHelper]::GetSessionOwners()
} catch {
    $warnings.Add("WTS owner lookup unavailable ($($_.Exception.Message)).")
}

$unknownOwnerCount = 0
try {
    $cimProcs = Get-CimInstance -ClassName Win32_Process -Filter 'SessionId > 0' -ErrorAction Stop
    foreach ($p in $cimProcs) {
        $pidInt = [int]$p.ProcessId
        $sessInt = [int]$p.SessionId
        $ownerStr = $null
        if ($procOwners.ContainsKey($pidInt)) {
            $ownerStr = $procOwners[$pidInt]
        } elseif ($sessionOwners.ContainsKey($sessInt)) {
            $ownerStr = $sessionOwners[$sessInt]
        } else {
            $unknownOwnerCount++
        }

        $startIso = $null
        if ($p.CreationDate) {
            try {
                $startIso = ([datetime]$p.CreationDate).ToUniversalTime().ToString('o')
            } catch {}
        }

        $winTitle = $null
        if ($titles.ContainsKey($pidInt)) {
            $winTitle = $titles[$pidInt]
        }

        $items.Add([pscustomobject]@{
            pid            = $pidInt
            name           = [string]$p.Name
            owner          = $ownerStr
            startTime      = $startIso
            executablePath = if ($p.ExecutablePath) { [string]$p.ExecutablePath } else { $null }
            windowTitle    = $winTitle
        })
    }
    if (-not $isElevated -and $unknownOwnerCount -gt 0) {
        $warnings.Add("Webapp is running without Administrator privileges ($unknownOwnerCount process(es) in other Windows sessions show unknown user and cannot be force-killed). Run install_elevated_autostart.bat once to enable elevated auto-start.")
    }
} catch {
    $warnings.Add("CIM Win32_Process query unavailable ($($_.Exception.Message)); fell back to Get-Process without cross-user owner details.")
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    foreach ($gp in (Get-Process -ErrorAction SilentlyContinue)) {
        $startIso = $null
        $exePath = $null
        $ownerStr = $null
        try {
            if ($gp.StartTime) {
                $startIso = $gp.StartTime.ToUniversalTime().ToString('o')
                $ownerStr = $currentUser
            }
        } catch {}
        try {
            if ($gp.Path) { $exePath = [string]$gp.Path }
        } catch {}

        $exeName = if ($exePath) { [System.IO.Path]::GetFileName($exePath) } else { "$($gp.ProcessName).exe" }
        $items.Add([pscustomobject]@{
            pid            = [int]$gp.Id
            name           = $exeName
            owner          = $ownerStr
            startTime      = $startIso
            executablePath = $exePath
            windowTitle    = if ($gp.MainWindowTitle) { [string]$gp.MainWindowTitle } else { $null }
        })
    }
}

$payload = @{
    processes = $items.ToArray()
    warnings  = $warnings.ToArray()
}
$payload | ConvertTo-Json -Depth 4 -Compress
`.trim();

/**
 * Pure parser for the UTF-8 JSON emitted by `PS_LIST_PROCESSES_SCRIPT`.
 * Handles PowerShell's single-object vs array ConvertTo-Json edge case.
 */
export function parseProcessSnapshotJson(stdout) {
  const trimmed = (stdout || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { processes: [], warnings: ['PowerShell returned empty output while listing processes.'] };
  }

  const parsed = JSON.parse(trimmed);
  const rawProcs = parsed?.processes == null
    ? []
    : Array.isArray(parsed.processes)
      ? parsed.processes
      : [parsed.processes];

  const rawWarnings = parsed?.warnings == null
    ? []
    : Array.isArray(parsed.warnings)
      ? parsed.warnings
      : [parsed.warnings];

  const processes = rawProcs
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({
      pid: Number(p.pid),
      name: typeof p.name === 'string' ? p.name : '',
      owner: typeof p.owner === 'string' && p.owner.trim() ? p.owner.trim() : null,
      startTime: typeof p.startTime === 'string' && p.startTime.trim() ? p.startTime.trim() : null,
      executablePath:
        typeof p.executablePath === 'string' && p.executablePath.trim()
          ? p.executablePath.trim()
          : null,
      windowTitle:
        typeof p.windowTitle === 'string' && p.windowTitle.trim() ? p.windowTitle.trim() : null,
    }));

  const warnings = rawWarnings.filter((w) => typeof w === 'string' && w.trim());
  return { processes, warnings };
}

/**
 * Queries running Windows processes via one PowerShell invocation.
 */
export function listWindowsProcesses({ timeoutMs = 20_000 } = {}) {
  const encoded = Buffer.from(PS_LIST_PROCESSES_SCRIPT, 'utf16le').toString('base64');
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    },
  );

  if (result.error) {
    throw new Error(`Failed to invoke PowerShell process query: ${result.error.message}`);
  }
  if (result.status !== 0 && !result.stdout?.trim()) {
    throw new Error(
      `PowerShell process query failed (exit ${result.status}): ${(result.stderr || '').trim()}`,
    );
  }

  return parseProcessSnapshotJson(result.stdout);
}

/**
 * Force-terminates a single Windows process strictly by integer PID.
 * Killing by PID avoids all filename quoting/special-character issues and
 * ensures we only kill the exact stale instance owned by the target user.
 */
export function killProcessByPid(pid) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    return { ok: false, error: `Invalid PID: ${pid}` };
  }

  const result = spawnSync('taskkill.exe', ['/F', '/PID', String(numericPid)], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });

  if (result.error) {
    return { ok: false, error: result.error.message };
  }
  if (result.status === 0) {
    return { ok: true, error: null, output: (result.stdout || '').trim() };
  }
  return {
    ok: false,
    error: (result.stderr || result.stdout || `taskkill exited with code ${result.status}`).trim(),
  };
}

/**
 * Deletes `kill_process_*.log` files older than `keepDays` inside `logDir`.
 */
export function pruneOldLogs(logDir, keepDays, nowMs = Date.now()) {
  if (!logDir || !fs.existsSync(logDir)) return [];
  const cutoffMs = nowMs - Math.max(1, keepDays) * 24 * 60 * 60 * 1000;
  const deleted = [];

  for (const entry of fs.readdirSync(logDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (!lower.startsWith('kill_process_') || !lower.endsWith('.log')) continue;

    const fullPath = path.join(logDir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
        deleted.push(entry.name);
      }
    } catch {
      // Skip locked or already-removed files
    }
  }

  return deleted;
}
