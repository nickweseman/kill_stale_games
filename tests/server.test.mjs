import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createAppServer, createWebappLogger, listenWithRetry } from '../src/server.mjs';
import { makeTempDir } from './helpers/sandbox.mjs';

const NOW = Date.parse('2026-12-12T20:00:00.000Z');
const minsAgo = (m) => new Date(NOW - m * 60_000).toISOString();

describe('local webapp HTTP server & API', () => {
  let tempDir;
  let server;
  let baseUrl;
  const killedPids = [];

  const mockProcesses = [
    {
      pid: 7001,
      name: "Tom & Jerry's (Deluxe) #1 100%!.exe",
      owner: 'PC\\NickRemote',
      startTime: minsAgo(210),
      executablePath: "D:\\Games\\Tom & Jerry\\Tom & Jerry's (Deluxe) #1 100%!.exe",
      windowTitle: "Tom & Jerry's Deluxe",
    },
    {
      pid: 7002,
      name: 'Random Background App.exe',
      owner: 'PC\\NickRemote',
      startTime: minsAgo(220),
      executablePath: 'C:\\Tools\\Random Background App.exe',
      windowTitle: null,
    },
    {
      pid: 7003,
      name: 'sunshine.exe',
      owner: 'PC\\NickRemote',
      startTime: minsAgo(500),
      executablePath: 'C:\\Program Files\\Sunshine\\sunshine.exe',
    },
    {
      pid: 7004,
      name: 'Cuphead.exe',
      owner: 'PC\\NickRemote',
      startTime: minsAgo(5),
      executablePath: 'D:\\Games\\Cuphead\\Cuphead.exe',
    },
    {
      pid: 7005,
      name: 'Pikuniku.exe',
      owner: 'PC\\nickw',
      startTime: minsAgo(10),
      executablePath: 'D:\\Games\\Pikuniku\\Pikuniku.exe',
    },
  ];

  before(async () => {
    tempDir = makeTempDir('ksg-http-');
    server = createAppServer({
      configPath: path.join(tempDir, 'config.json'),
      statePath: path.join(tempDir, 'data', 'state.json'),
      logDir: path.join(tempDir, 'logs'),
      nowFn: () => NOW,
      listProcesses: () => ({ processes: mockProcesses, warnings: [] }),
      killProcess: (pid) => {
        killedPids.push(pid);
        return { ok: true, error: null };
      },
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function req(method, urlPath, body) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON response
    }
    return { status: res.status, text, json };
  }

  it('serves the webapp HTML and blocks path traversal', async () => {
    const home = await req('GET', '/');
    assert.equal(home.status, 200);
    assert.ok(home.text.includes('Kill Stale Games'));

    const traversal = await req('GET', '/../config.json');
    assert.ok(traversal.status === 403 || traversal.status === 404);
  });

  it('scans live processes, detects candidates with special characters, and lets user watch or ignore them', async () => {
    const scan = await req('POST', '/api/scan');
    assert.equal(scan.status, 200);
    assert.equal(scan.json.ok, true);
    assert.equal(killedPids.length, 0);
    // Immediately detects freshly started watched game (5 min < 180 min) and other-user watched game
    assert.equal(scan.json.runMeta.watchedRunning, 1);
    assert.equal(scan.json.runMeta.otherUserWatchedCount, 1);
    assert.ok(
      scan.json.state.liveProcesses.some(
        (p) => p.name === 'Cuphead.exe' && p.status === 'watched' && p.elapsedMinutes === 5,
      ),
    );
    assert.ok(
      scan.json.state.otherUserWatched.some((p) => p.name === 'Pikuniku.exe' && p.pid === 7005),
    );

    const specialName = "Tom & Jerry's (Deluxe) #1 100%!.exe";
    assert.ok(scan.json.state.candidates[specialName.toLowerCase()]);
    assert.ok(scan.json.state.candidates['random background app.exe']);
    assert.equal(scan.json.state.candidates['sunshine.exe'], undefined);

    // Promote special-character candidate to watchlist
    const watch = await req('POST', '/api/candidates/watch', { name: specialName });
    assert.equal(watch.status, 200);
    assert.equal(watch.json.name, specialName);
    assert.ok(watch.json.config.watchlist.includes(specialName));
    assert.equal(watch.json.state.candidates[specialName.toLowerCase()], undefined);

    // Ignore the other candidate
    const ignore = await req('POST', '/api/candidates/ignore', { name: 'Random Background App.exe' });
    assert.equal(ignore.status, 200);
    assert.ok(ignore.json.config.customIgnored.includes('Random Background App.exe'));
    assert.equal(ignore.json.state.candidates['random background app.exe'], undefined);

    // Enforce now kills the newly watched special-character game by PID!
    const enforce = await req('POST', '/api/enforce');
    assert.equal(enforce.status, 200);
    assert.deepEqual(killedPids, [7001]);

    // Remove the special-character game via JSON body cleanly
    const remove = await req('POST', '/api/watchlist/remove', { name: specialName });
    assert.equal(remove.status, 200);
    assert.equal(remove.json.removed, true);
    assert.equal(remove.json.config.watchlist.includes(specialName), false);
  });

  it('rejects protected processes on watchlist and manual kill endpoints', async () => {
    const addProtected = await req('POST', '/api/watchlist', { name: 'sunshine.exe' });
    assert.equal(addProtected.status, 400);
    assert.match(addProtected.json.error, /protected/i);

    const addCloudflared = await req('POST', '/api/watchlist', { name: 'cloudflared.exe' });
    assert.equal(addCloudflared.status, 400);
    assert.match(addCloudflared.json.error, /protected/i);

    const killProtected = await req('POST', '/api/kill', { pid: 7003, name: 'sunshine.exe' });
    assert.equal(killProtected.status, 403);
    assert.match(killProtected.json.error, /protected/i);

    const killCloudflared = await req('POST', '/api/kill', { pid: 9001, name: 'cloudflared.exe' });
    assert.equal(killCloudflared.status, 403);
    assert.match(killCloudflared.json.error, /protected/i);
  });

  it('verifies live PID-to-name match on /api/kill and /api/kill-all to block recycled PIDs and spoofed names', async () => {
    killedPids.length = 0;

    // Missing process name
    const missingName = await req('POST', '/api/kill', { pid: 7004 });
    assert.equal(missingName.status, 400);
    assert.match(missingName.json.error, /name is required/i);

    // Recycled PID mismatch (PID 7004 is Cuphead.exe, not DifferentGame.exe)
    const recycled = await req('POST', '/api/kill', { pid: 7004, name: 'DifferentGame.exe' });
    assert.equal(recycled.status, 409);
    assert.match(recycled.json.error, /mismatch/i);

    // Spoofed name targeting a live protected process (PID 7003 is sunshine.exe)
    const spoofed = await req('POST', '/api/kill', { pid: 7003, name: 'Cuphead.exe' });
    assert.equal(spoofed.status, 403);
    assert.match(spoofed.json.error, /protected/i);

    // Non-existent PID (e.g. already exited or Session 0 service)
    const missingPid = await req('POST', '/api/kill', { pid: 99999, name: 'Cuphead.exe' });
    assert.equal(missingPid.status, 409);
    assert.match(missingPid.json.error, /no longer running/i);

    assert.deepEqual(killedPids, []);

    // /api/kill-all rejects mismatched and spoofed targets while killing verified ones
    const batch = await req('POST', '/api/kill-all', {
      targets: [
        { pid: 7004, name: 'WrongName.exe' },
        { pid: 7003, name: 'Cuphead.exe' },
        { pid: 7005, name: 'Pikuniku.exe' },
      ],
    });
    assert.equal(batch.status, 200);
    assert.equal(batch.json.killedCount, 1);
    assert.equal(batch.json.failedCount, 2);
    assert.deepEqual(killedPids, [7005]);
  });

  it('reports loopback-only networkUrls when bound to 127.0.0.1', async () => {
    const status = await req('GET', '/api/status');
    assert.equal(status.status, 200);
    assert.equal(status.json.loopbackOnly, true);
    assert.equal(status.json.networkUrls.length, 1);
    assert.match(status.json.networkUrls[0], /^http:\/\/localhost:\d+$/);
  });

  it('force-kills single other-user watched PID and batch kill-all while still protecting sunshine.exe', async () => {
    killedPids.length = 0;

    // Kill PID 7005 (in otherUserWatched) and confirm it is removed immediately
    const killOther = await req('POST', '/api/kill', { pid: 7005, name: 'Pikuniku.exe', elapsedMinutes: 10 });
    assert.equal(killOther.status, 200);
    assert.equal(killOther.json.ok, true);
    assert.deepEqual(killedPids, [7005]);
    assert.equal(killOther.json.state.otherUserWatched.some((p) => p.pid === 7005), false);

    // Batch kill-all kills Cuphead (7004) but refuses sunshine.exe (7003)
    const killAll = await req('POST', '/api/kill-all', {
      targets: [
        { pid: 7004, name: 'Cuphead.exe', elapsedMinutes: 5 },
        { pid: 7003, name: 'sunshine.exe', elapsedMinutes: 500 },
      ],
    });
    assert.equal(killAll.status, 200);
    assert.equal(killAll.json.killedCount, 1);
    assert.equal(killAll.json.failedCount, 1);
    assert.deepEqual(killedPids, [7005, 7004]);
    assert.equal(killAll.json.state.liveProcesses.some((p) => p.pid === 7004), false);
  });

  it('updates settings and filter category toggles', async () => {
    const patch = await req('PATCH', '/api/settings', {
      thresholdMinutes: 150,
      keepLogDays: 14,
      filterCategories: { browsers: false },
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.json.config.thresholdMinutes, 150);
    assert.equal(patch.json.config.keepLogDays, 14);
    assert.equal(patch.json.config.filterCategories.browsers, false);
    assert.equal(patch.json.config.filterCategories.windows, true);
  });

  it('listenWithRetry binds cleanly once a previous server releases the port', async () => {
    const s1 = createAppServer({
      configPath: path.join(tempDir, 'config.json'),
      statePath: path.join(tempDir, 'data', 'state.json'),
      listProcesses: () => ({ processes: [], warnings: [] }),
    });
    await listenWithRetry(s1, { port: 0, host: '127.0.0.1', maxAttempts: 1 });
    const occupiedPort = s1.address().port;

    const s2 = createAppServer({
      configPath: path.join(tempDir, 'config.json'),
      statePath: path.join(tempDir, 'data', 'state.json'),
      listProcesses: () => ({ processes: [], warnings: [] }),
    });

    // Release s1 after 150ms while s2 is retrying
    setTimeout(() => s1.close(), 150);
    await listenWithRetry(s2, { port: occupiedPort, host: '127.0.0.1', maxAttempts: 15, delayMs: 50 });
    assert.equal(s2.address().port, occupiedPort);
    await new Promise((resolve) => s2.close(resolve));
  });

  it('createWebappLogger writes timestamped entries, error stacks, and rotates to .prev', () => {
    const logPath = path.join(tempDir, 'nested', 'webapp.log');
    const logger = createWebappLogger(logPath, {
      maxBytes: 120,
      mirrorConsole: false,
      nowFn: () => NOW,
    });

    logger.info('Server started');
    logger.error('Boom', new Error('Simulated crash'));

    const firstText = fs.readFileSync(logPath, 'utf8');
    assert.ok(firstText.includes('[2026-12-12T20:00:00.000Z] [INFO] Server started'));
    assert.ok(firstText.includes('[2026-12-12T20:00:00.000Z] [ERROR] Boom'));
    assert.ok(firstText.includes('Simulated crash'));

    // Next write exceeds maxBytes (120) and rotates previous content to webapp.log.prev
    logger.warn('After rotation');
    assert.equal(fs.existsSync(`${logPath}.prev`), true);
    const rotated = fs.readFileSync(`${logPath}.prev`, 'utf8');
    assert.ok(rotated.includes('Server started'));
    const current = fs.readFileSync(logPath, 'utf8');
    assert.ok(current.includes('[WARN] After rotation'));
    assert.equal(current.includes('Server started'), false);
  });
});
