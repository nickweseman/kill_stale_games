import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDefaultConfig } from '../src/config.mjs';
import { classifyIgnoredProcess, isProtectedProcess } from '../src/filters.mjs';

describe('process filters and safety guardrails', () => {
  it('protects core Windows processes and sunshine.exe from termination', () => {
    assert.equal(isProtectedProcess('sunshine.exe'), true);
    assert.equal(isProtectedProcess('SUNSHINE.EXE'), true);
    assert.equal(isProtectedProcess('cloudflared.exe'), true);
    assert.equal(isProtectedProcess('CLOUDFLARED.EXE'), true);
    assert.equal(isProtectedProcess('explorer.exe'), true);
    assert.equal(isProtectedProcess('csrss.exe'), true);
    assert.equal(isProtectedProcess('svchost.exe'), true);
    assert.equal(isProtectedProcess('Cuphead.exe'), false);
    assert.equal(isProtectedProcess('Overcooked All You Can Eat.exe'), false);
  });

  it('filters out Windows system processes (by name and C:\\Windows path), Sunshine, launchers, browsers, and utilities', () => {
    const cfg = createDefaultConfig();

    const shouldIgnore = [
      { name: 'sunshine.exe', executablePath: 'C:\\Program Files\\Sunshine\\sunshine.exe' },
      { name: 'explorer.exe', executablePath: 'C:\\Windows\\explorer.exe' },
      {
        name: 'SomeFutureWinHost.exe',
        executablePath: 'C:\\Windows\\System32\\SomeFutureWinHost.exe',
      },
      { name: 'steam.exe', executablePath: 'C:\\Program Files (x86)\\Steam\\steam.exe' },
      { name: 'steamwebhelper.exe', executablePath: null },
      { name: 'EpicGamesLauncher.exe', executablePath: null },
      { name: 'Playnite.FullscreenApp.exe', executablePath: null },
      { name: 'chrome.exe', executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
      { name: 'Discord.exe', executablePath: null },
      { name: 'OneDrive.exe', executablePath: null },
      { name: 'NVIDIA Share.exe', executablePath: null },
      { name: 'lghub.exe', executablePath: null },
      { name: 'DS4Windows.exe', executablePath: null },
      { name: 'powershell.exe', executablePath: null },
    ];

    for (const proc of shouldIgnore) {
      const res = classifyIgnoredProcess(proc, cfg);
      assert.equal(res.ignored, true, `Expected ${proc.name} to be ignored`);
    }

    const shouldNotIgnore = [
      { name: 'Hades2.exe', executablePath: 'D:\\SteamLibrary\\steamapps\\common\\Hades II\\Hades2.exe' },
      { name: 'Split Fiction (2025).exe', executablePath: 'D:\\Games\\Split Fiction\\Split Fiction (2025).exe' },
      { name: "Baldur's Gate 3 & Friends.exe", executablePath: 'E:\\Games\\BG3\\bg3.exe' },
    ];

    for (const proc of shouldNotIgnore) {
      const res = classifyIgnoredProcess(proc, cfg);
      assert.equal(res.ignored, false, `Expected ${proc.name} NOT to be ignored`);
    }
  });

  it('respects toggled filter categories and customIgnored entries', () => {
    const cfg = createDefaultConfig();
    cfg.filterCategories.browsers = false;
    assert.equal(classifyIgnoredProcess({ name: 'chrome.exe' }, cfg).ignored, false);

    cfg.customIgnored = ['My Custom Overlay (v2).exe'];
    const custom = classifyIgnoredProcess({ name: 'my custom overlay (v2).exe' }, cfg);
    assert.equal(custom.ignored, true);
    assert.equal(custom.category, 'custom');
  });
});
