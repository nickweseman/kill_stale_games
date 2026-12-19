import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_WATCHLIST,
  addToCustomIgnored,
  addToWatchlist,
  createDefaultConfig,
  loadConfig,
  normalizeProcessName,
  removeFromCustomIgnored,
  removeFromWatchlist,
  saveConfig,
} from '../src/config.mjs';
import { makeTempDir } from './helpers/sandbox.mjs';

describe('config normalization, validation, and persistence', () => {
  it('committed config.json preserves all 41 original games and Phase 2 defaults', () => {
    const cfg = loadConfig(DEFAULT_CONFIG_PATH);
    assert.equal(cfg.targetUser, 'NickRemote');
    assert.equal(cfg.thresholdMinutes, 180);
    assert.equal(cfg.keepLogDays, 7);
    assert.equal(cfg.bindHost, '127.0.0.1');
    assert.equal(createDefaultConfig().bindHost, '127.0.0.1');
    assert.equal(cfg.watchlist.length, 41);
    assert.deepEqual(cfg.watchlist, DEFAULT_WATCHLIST);
    assert.equal(cfg.filterCategories.windows, true);
    assert.equal(cfg.filterCategories.streaming, true);
    assert.equal(cfg.filterCategories.launchers, true);
    assert.equal(cfg.filterCategories.browsers, true);
    assert.equal(cfg.filterCategories.utilities, true);
  });

  it('normalizes process names while preserving spaces, punctuation, and unicode', () => {
    assert.equal(normalizeProcessName('Cuphead'), 'Cuphead.exe');
    assert.equal(normalizeProcessName('  Rayman Legends.exe  '), 'Rayman Legends.exe');
    assert.equal(
      normalizeProcessName('"Duck Detective - The Ghost of Glamping.exe"'),
      'Duck Detective - The Ghost of Glamping.exe',
    );
    assert.equal(
      normalizeProcessName("Tom & Jerry's (2025) [Deluxe] 100% Fun!"),
      "Tom & Jerry's (2025) [Deluxe] 100% Fun!.exe",
    );
    assert.equal(normalizeProcessName('Café — Story + Co-op.exe'), 'Café — Story + Co-op.exe');
    assert.equal(
      normalizeProcessName('D:\\SteamLibrary\\steamapps\\common\\My Game\\My Game & Friends.exe'),
      'My Game & Friends.exe',
    );
  });

  it('rejects empty, control-char, and forbidden Windows filename characters', () => {
    assert.throws(() => normalizeProcessName(''));
    assert.throws(() => normalizeProcessName('   '));
    assert.throws(() => normalizeProcessName('.exe'));
    assert.throws(() => normalizeProcessName('Bad\nName.exe'));
    assert.throws(() => normalizeProcessName('Bad|Pipe.exe'));
    assert.throws(() => normalizeProcessName('Bad*Wildcard.exe'));
    assert.throws(() => normalizeProcessName('Bad?Mark.exe'));
    assert.throws(() => normalizeProcessName('Bad<Tag>.exe'));
  });

  it('blocks adding protected Windows/streaming processes to the watchlist', () => {
    const cfg = createDefaultConfig();
    assert.throws(() => addToWatchlist(cfg, 'sunshine.exe'), /protected/i);
    assert.throws(() => addToWatchlist(cfg, 'cloudflared.exe'), /protected/i);
    assert.throws(() => addToWatchlist(cfg, 'EXPLORER.EXE'), /protected/i);
    assert.throws(() => addToWatchlist(cfg, 'svchost'), /protected/i);
  });

  it('handles watchlist and customIgnored transitions cleanly', () => {
    let cfg = createDefaultConfig();

    let res = addToCustomIgnored(cfg, "Bob's & Co (2026)");
    assert.equal(res.added, true);
    assert.equal(res.name, "Bob's & Co (2026).exe");
    cfg = res.config;
    assert.ok(cfg.customIgnored.includes("Bob's & Co (2026).exe"));

    // Promoting to watchlist automatically removes it from customIgnored
    res = addToWatchlist(cfg, "bob's & co (2026).exe");
    assert.equal(res.added, true);
    cfg = res.config;
    assert.equal(cfg.customIgnored.length, 0);
    assert.ok(cfg.watchlist.includes("bob's & co (2026).exe"));

    // Removing from watchlist works case-insensitively
    const removed = removeFromWatchlist(cfg, "BOB'S & CO (2026).EXE");
    assert.equal(removed.removed, true);
    assert.equal(
      removed.config.watchlist.some((w) => w.toLowerCase().includes("bob's")),
      false,
    );

    const ignoredAdded = addToCustomIgnored(removed.config, 'SomeTool.exe');
    const ignoredRemoved = removeFromCustomIgnored(ignoredAdded.config, 'sometool.exe');
    assert.equal(ignoredRemoved.removed, true);
    assert.equal(ignoredRemoved.config.customIgnored.length, 0);
  });

  it('saves and reloads config.json atomically in an isolated directory', () => {
    const dir = makeTempDir('ksg-cfg-');
    try {
      const cfgPath = path.join(dir, 'config.json');
      const initial = loadConfig(cfgPath);
      assert.equal(fs.existsSync(cfgPath), true);

      const updated = addToWatchlist(initial, 'New Game (Deluxe) & Co!.exe').config;
      saveConfig({ ...updated, thresholdMinutes: 120 }, cfgPath);

      const reloaded = loadConfig(cfgPath);
      assert.equal(reloaded.thresholdMinutes, 120);
      assert.ok(reloaded.watchlist.includes('New Game (Deluxe) & Co!.exe'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
