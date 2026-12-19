(() => {
  const app = {
    tab: 'running',
    searchWatchlist: '',
    showIgnoredLive: false,
    busy: false,
    data: null,
    toastTimer: null,
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDuration(minutes) {
    if (minutes == null || !Number.isFinite(minutes)) return 'unknown';
    const hrs = Math.floor(minutes / 60);
    const mins = minutes % 60;
    if (hrs === 0) return `${mins}m`;
    return `${hrs}h ${mins}m`;
  }

  function formatTimeAgo(iso) {
    if (!iso) return 'never';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 48) return `${diffHr}h ${diffMin % 60}m ago`;
    return new Date(ms).toLocaleString();
  }

  function toast(message, isError = false) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.className = `toast ${isError ? 'toast-error' : ''}`;
    clearTimeout(app.toastTimer);
    app.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 3600);
  }

  async function api(method, url, body) {
    const opts = {
      method,
      headers: { Accept: 'application/json' },
    };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || json.ok === false) {
      throw new Error(json.error || `Request failed (${res.status})`);
    }
    return json;
  }

  async function refreshStatus() {
    app.data = await api('GET', '/api/status');
    render();
  }

  function setBusy(flag) {
    app.busy = flag;
    document.getElementById('btn-scan').disabled = flag;
    document.getElementById('btn-enforce').disabled = flag;
  }

  function getRunningWatched() {
    if (!app.data) return [];
    const { config, state } = app.data;
    const watchSet = new Set((config.watchlist || []).map((n) => n.toLowerCase()));
    return (state.liveProcesses || [])
      .filter((p) => p.status !== 'protected' && watchSet.has(p.name.toLowerCase()))
      .sort((a, b) => (b.elapsedMinutes ?? -1) - (a.elapsedMinutes ?? -1));
  }

  function renderProgressBar(elapsedMinutes, thresholdMinutes) {
    if (elapsedMinutes == null || !thresholdMinutes) return '';
    const pct = Math.max(2, Math.min(100, Math.round((elapsedMinutes / thresholdMinutes) * 100)));
    const cls =
      elapsedMinutes >= thresholdMinutes
        ? 'progress-stale'
        : pct >= 75
          ? 'progress-warn'
          : '';
    return `<div class="progress-track" title="${pct}% of ${thresholdMinutes}m limit"><div class="progress-fill ${cls}" style="width:${pct}%"></div></div>`;
  }

  function renderHeader() {
    if (!app.data) return;
    const { config, state } = app.data;
    const last = state.lastRun;
    const runningWatched = getRunningWatched();
    const staleCount = runningWatched.filter(
      (p) => (p.elapsedMinutes ?? 0) >= config.thresholdMinutes,
    ).length;

    const lastText = last
      ? `Last ${last.source} ${formatTimeAgo(last.timestamp)} (${last.targetUserProcesses} ${config.targetUser} procs, ${last.durationMs}ms)`
      : 'No scan yet — click Scan Now';
    document.getElementById('status-line').textContent =
      `Account: ${config.targetUser} · Limit: ${config.thresholdMinutes}m · Running watched: ${runningWatched.length} · ${lastText}`;

    const banner = document.getElementById('warning-banner');
    const warnings = last?.warnings || [];
    if (warnings.length > 0) {
      banner.innerHTML = warnings.map((w) => `<div>Warning: ${esc(w)}</div>`).join('');
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }

    const candidates = Object.values(state.candidates || {});
    const liveActive = (state.liveProcesses || []).filter((p) => p.status !== 'ignored');
    const otherWatchedCount = (state.otherUserWatched || []).length;
    const totalRunningBadge = runningWatched.length + otherWatchedCount;

    const runningBadge = document.getElementById('badge-running');
    runningBadge.textContent = String(totalRunningBadge);
    runningBadge.className = `badge ${
      staleCount > 0
        ? 'badge-red'
        : runningWatched.length > 0
          ? 'badge-green'
          : otherWatchedCount > 0
            ? 'badge-amber'
            : ''
    }`;

    document.getElementById('badge-candidates').textContent = String(candidates.length);
    document.getElementById('badge-watchlist').textContent = String((config.watchlist || []).length);
    document.getElementById('badge-live').textContent = String(liveActive.length);

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === app.tab);
    });
  }

  function renderRunning() {
    const { config, state } = app.data;
    const running = getRunningWatched();
    const otherUserWatched = state.otherUserWatched || [];

    const runningRows =
      running.length === 0
        ? `<div class="empty-state">
            No watched games are currently running under <strong>${esc(config.targetUser)}</strong>.<br />
            Click <strong>Scan Now</strong> anytime — watched games appear here immediately as soon as they start (no need to wait ${config.thresholdMinutes} minutes).
          </div>`
        : `<div class="item-list">
            ${running
              .map((p) => {
                const elapsed = p.elapsedMinutes ?? 0;
                const isStale = elapsed >= config.thresholdMinutes;
                const remaining = config.thresholdMinutes - elapsed;
                const countdownText = isStale
                  ? `OVERDUE by ${formatDuration(elapsed - config.thresholdMinutes)} — ready to kill`
                  : `Auto-kills in ${formatDuration(remaining)}`;
                const pill = isStale
                  ? `<span class="pill pill-red">STALE · ${esc(formatDuration(elapsed))}</span>`
                  : `<span class="pill pill-green">RUNNING · ${esc(formatDuration(elapsed))}</span>`;
                const meta = [
                  `PID ${p.pid}`,
                  countdownText,
                  p.windowTitle ? `Window: "${esc(p.windowTitle)}"` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                return `
                  <div class="item-row ${isStale ? 'item-row-stale' : 'item-row-running'}">
                    <div class="item-info">
                      <div>
                        <span class="exe-name">${esc(p.name)}</span>
                        ${pill}
                      </div>
                      <div class="item-meta">${meta}</div>
                      ${p.executablePath ? `<div class="item-meta">${esc(p.executablePath)}</div>` : ''}
                      ${renderProgressBar(elapsed, config.thresholdMinutes)}
                    </div>
                    <div class="item-actions">
                      <button type="button" class="btn btn-danger btn-sm" data-action="live-kill" data-pid="${p.pid}" data-name="${esc(p.name)}" data-elapsed="${elapsed}">Force Kill</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`;

    const otherUserSection =
      otherUserWatched.length === 0
        ? ''
        : `
          <section class="card">
            <div class="toolbar">
              <div>
                <h2 style="margin:0">Watched Games Under Other / Unknown Accounts (${otherUserWatched.length})</h2>
                <p class="card-desc" style="margin:4px 0 0">
                  These match your watchlist, but their owner could not be verified as <strong>${esc(config.targetUser)}</strong> (scheduled checks won't auto-kill them; if the webapp isn't running as Administrator, another session's games appear here as "Unknown user").
                </p>
              </div>
              <button type="button" class="btn btn-danger btn-sm" data-action="kill-all-other">Force Kill All (${otherUserWatched.length})</button>
            </div>
            <div class="item-list">
              ${otherUserWatched
                .map((p) => {
                  const elapsed = p.elapsedMinutes ?? 0;
                  const ownerLabel = p.owner || 'Unknown user (needs Admin)';
                  return `
                    <div class="item-row item-row-other-user">
                      <div class="item-info">
                        <div>
                          <span class="exe-name">${esc(p.name)}</span>
                          <span class="pill pill-amber">${esc(ownerLabel)} · ${esc(formatDuration(elapsed))}</span>
                        </div>
                        <div class="item-meta">
                          PID ${p.pid}${p.windowTitle ? ` · Window: "${esc(p.windowTitle)}"` : ''}${p.executablePath ? ` · ${esc(p.executablePath)}` : ''}
                        </div>
                        ${renderProgressBar(elapsed, config.thresholdMinutes)}
                      </div>
                      <div class="item-actions">
                        <button type="button" class="btn btn-danger btn-sm" data-action="live-kill" data-pid="${p.pid}" data-name="${esc(p.name)}" data-elapsed="${elapsed}">Force Kill</button>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </section>
        `;

    return `
      <section class="card">
        <div class="toolbar">
          <div>
            <h2 style="margin:0">Running Watchlist Games (${running.length})</h2>
            <p class="card-desc" style="margin:4px 0 0">
              Shows any watched game running under <strong>${esc(config.targetUser)}</strong> immediately — even before it reaches the ${config.thresholdMinutes}-minute auto-kill limit.
            </p>
          </div>
          ${running.length > 0 ? `<button type="button" class="btn btn-danger btn-sm" data-action="kill-all-running">Force Kill All (${running.length})</button>` : ''}
        </div>
        ${runningRows}
      </section>
      ${otherUserSection}
    `;
  }

  function renderCandidates() {
    const { config, state } = app.data;
    const candidates = Object.values(state.candidates || {}).sort((a, b) => {
      if (a.currentlyRunning !== b.currentlyRunning) return a.currentlyRunning ? -1 : 1;
      return (b.lastElapsedMinutes ?? 0) - (a.lastElapsedMinutes ?? 0);
    });

    const rows =
      candidates.length === 0
        ? `<div class="empty-state">
            No unrecognized ${esc(config.targetUser)} processes have crossed ${config.thresholdMinutes} minutes yet.<br />
            Click <strong>Scan Now</strong> to inspect live processes, or check the <strong>Live</strong> tab to add games before they hit 3 hours.
          </div>`
        : `<div class="item-list">
            ${candidates
              .map((c) => {
                const runPill = c.currentlyRunning
                  ? `<span class="pill pill-amber">RUNNING · ${esc(formatDuration(c.lastElapsedMinutes))}</span>`
                  : `<span class="pill pill-muted">SEEN ${esc(formatTimeAgo(c.lastSeen))} · max ${esc(formatDuration(c.maxElapsedMinutes))}</span>`;
                const details = [
                  c.windowTitle ? `Window: "${esc(c.windowTitle)}"` : '',
                  c.executablePath ? esc(c.executablePath) : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                return `
                  <div class="item-row">
                    <div class="item-info">
                      <div>
                        <span class="exe-name">${esc(c.name)}</span>
                        ${runPill}
                      </div>
                      ${details ? `<div class="item-meta">${details}</div>` : ''}
                    </div>
                    <div class="item-actions">
                      <button type="button" class="btn btn-green btn-sm" data-action="candidate-watch" data-name="${esc(c.name)}">+ Watch</button>
                      <button type="button" class="btn btn-secondary btn-sm" data-action="candidate-ignore" data-name="${esc(c.name)}">Ignore</button>
                      <button type="button" class="btn btn-ghost btn-sm" data-action="candidate-dismiss" data-name="${esc(c.name)}">Dismiss</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`;

    return `
      <section class="card">
        <h2>Auto-Detected Game Candidates</h2>
        <p class="card-desc">
          Processes owned by <strong>${esc(config.targetUser)}</strong> running ${config.thresholdMinutes}+ minutes that are not on your watchlist and not filtered out as Windows system, Sunshine, launchers, browsers, or utilities.
        </p>
        ${rows}
      </section>
    `;
  }

  function renderWatchlist() {
    const { config, state } = app.data;
    const liveByKey = new Map();
    for (const p of state.liveProcesses || []) {
      const k = p.name.toLowerCase();
      const prev = liveByKey.get(k);
      if (!prev || (p.elapsedMinutes ?? 0) > (prev.elapsedMinutes ?? 0)) {
        liveByKey.set(k, p);
      }
    }

    const filter = app.searchWatchlist.trim().toLowerCase();
    const sorted = [...(config.watchlist || [])].sort((a, b) => {
      const la = liveByKey.has(a.toLowerCase()) ? 0 : 1;
      const lb = liveByKey.has(b.toLowerCase()) ? 0 : 1;
      if (la !== lb) return la - lb;
      return a.localeCompare(b, undefined, { sensitivity: 'base' });
    });
    const visible = filter ? sorted.filter((name) => name.toLowerCase().includes(filter)) : sorted;

    const runningCount = sorted.filter((name) => liveByKey.has(name.toLowerCase())).length;

    const listHtml =
      visible.length === 0
        ? `<div class="empty-state">No watched games match "${esc(app.searchWatchlist)}".</div>`
        : `<div class="item-list">
            ${visible
              .map((name) => {
                const live = liveByKey.get(name.toLowerCase());
                let statusPill = '';
                let rowClass = '';
                let liveMeta = '';
                let killBtn = '';
                if (live) {
                  const elapsed = live.elapsedMinutes ?? 0;
                  const isStale = elapsed >= config.thresholdMinutes;
                  rowClass = isStale ? 'item-row-stale' : 'item-row-running';
                  statusPill = isStale
                    ? `<span class="pill pill-red">STALE · ${esc(formatDuration(elapsed))}</span>`
                    : `<span class="pill pill-green">RUNNING · ${esc(formatDuration(elapsed))}</span>`;
                  const countdown = isStale
                    ? `Overdue by ${formatDuration(elapsed - config.thresholdMinutes)}`
                    : `Auto-kills in ${formatDuration(config.thresholdMinutes - elapsed)}`;
                  liveMeta = `<div class="item-meta">PID ${live.pid} · ${esc(countdown)}</div>${renderProgressBar(elapsed, config.thresholdMinutes)}`;
                  if (live.status !== 'protected') {
                    killBtn = `<button type="button" class="btn btn-danger btn-sm" data-action="live-kill" data-pid="${live.pid}" data-name="${esc(live.name)}" data-elapsed="${elapsed}">Force Kill</button>`;
                  }
                }
                return `
                  <div class="item-row ${rowClass}">
                    <div class="item-info">
                      <div>
                        <span class="exe-name">${esc(name)}</span>
                        ${statusPill}
                      </div>
                      ${liveMeta}
                    </div>
                    <div class="item-actions">
                      ${killBtn}
                      <button type="button" class="btn btn-secondary btn-sm" data-action="watchlist-remove" data-name="${esc(name)}">Remove</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`;

    return `
      <section class="card">
        <h2>Add a Game to Watchlist</h2>
        <p class="card-desc">
          Spaces and special characters (hyphens, apostrophes, <code>&amp;</code>, parentheses, etc.) are preserved safely. You can paste a bare name, an <code>.exe</code> name, or a full Windows path.
        </p>
        <form id="form-add-watch" class="row-form">
          <input
            type="text"
            id="input-add-watch"
            class="input input-mono"
            placeholder="e.g. Duck Detective - The Secret Salami.exe"
            autocomplete="off"
            required
          />
          <button type="submit" class="btn btn-primary">Add Game</button>
        </form>
      </section>

      <section class="card">
        <div class="toolbar">
          <h2 style="margin:0">
            Watched Games (${config.watchlist.length})
            ${runningCount > 0 ? `<span class="pill pill-green">${runningCount} running now</span>` : ''}
          </h2>
          <input
            type="search"
            id="input-search-watch"
            class="input"
            style="flex:0 1 260px;padding:7px 10px"
            placeholder="Filter watched games…"
            value="${esc(app.searchWatchlist)}"
          />
        </div>
        ${listHtml}
      </section>
    `;
  }

  function renderLive() {
    const { config, state } = app.data;
    const allLive = state.liveProcesses || [];
    const shown = app.showIgnoredLive ? allLive : allLive.filter((p) => p.status !== 'ignored');

    const statusBadge = (p) => {
      if (p.status === 'stale-watched') return `<span class="pill pill-red">STALE WATCHED</span>`;
      if (p.status === 'candidate') return `<span class="pill pill-amber">CANDIDATE</span>`;
      if (p.status === 'watched') return `<span class="pill pill-green">WATCHED</span>`;
      if (p.status === 'protected') return `<span class="pill pill-muted">PROTECTED</span>`;
      if (p.status === 'ignored') return `<span class="pill pill-muted">IGNORED</span>`;
      return `<span class="pill pill-muted">UNWATCHED</span>`;
    };

    const rows =
      shown.length === 0
        ? `<div class="empty-state">
            No matching ${esc(config.targetUser)} processes in the last scan. Click <strong>Scan Now</strong> to refresh.
          </div>`
        : `<div class="item-list">
            ${shown
              .map((p) => {
                const canWatch = p.status === 'running' || p.status === 'candidate' || p.status === 'ignored';
                const canIgnore = p.status === 'running' || p.status === 'candidate';
                const canKill = p.status !== 'protected';
                const meta = [
                  `PID ${p.pid}`,
                  `Runtime: ${formatDuration(p.elapsedMinutes)}`,
                  p.windowTitle ? `Window: "${esc(p.windowTitle)}"` : '',
                  p.reason ? esc(p.reason) : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                return `
                  <div class="item-row">
                    <div class="item-info">
                      <div>
                        <span class="exe-name">${esc(p.name)}</span>
                        ${statusBadge(p)}
                      </div>
                      <div class="item-meta">${meta}</div>
                      ${p.executablePath ? `<div class="item-meta">${esc(p.executablePath)}</div>` : ''}
                    </div>
                    <div class="item-actions">
                      ${canWatch ? `<button type="button" class="btn btn-green btn-sm" data-action="live-watch" data-name="${esc(p.name)}">+ Watch</button>` : ''}
                      ${canIgnore ? `<button type="button" class="btn btn-secondary btn-sm" data-action="live-ignore" data-name="${esc(p.name)}">Ignore</button>` : ''}
                      ${canKill ? `<button type="button" class="btn btn-danger btn-sm" data-action="live-kill" data-pid="${p.pid}" data-name="${esc(p.name)}" data-elapsed="${p.elapsedMinutes ?? ''}">Force Kill</button>` : ''}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`;

    return `
      <section class="card">
        <div class="toolbar">
          <div>
            <h2 style="margin:0">Live Processes (${esc(config.targetUser)})</h2>
            <p class="card-desc" style="margin:4px 0 0">
              Add new games or ignore background apps proactively before they reach ${config.thresholdMinutes} minutes.
            </p>
          </div>
          <label class="checkbox-inline">
            <input type="checkbox" id="toggle-show-ignored" ${app.showIgnoredLive ? 'checked' : ''} />
            Show ignored system/app processes (${allLive.filter((p) => p.status === 'ignored').length})
          </label>
        </div>
        ${rows}
      </section>
    `;
  }

  function renderSettings() {
    const { config, state, filterCategories, protectedProcesses, networkUrls } = app.data;

    const categoryRows = (filterCategories || [])
      .map((cat) => {
        const checked = config.filterCategories?.[cat.id] !== false;
        return `
          <div class="toggle-row">
            <label>
              <input type="checkbox" data-filter-cat="${esc(cat.id)}" ${checked ? 'checked' : ''} />
              <div>
                <strong>${esc(cat.label)}</strong> <span class="badge">${cat.count}</span>
                <div class="item-meta">${esc(cat.description)}</div>
                <details class="details-list">
                  <summary>View built-in process list</summary>
                  <div class="code-chips">
                    ${cat.processes.map((p) => `<span class="code-chip">${esc(p)}</span>`).join('')}
                  </div>
                </details>
              </div>
            </label>
          </div>
        `;
      })
      .join('');

    const customIgnoredRows =
      (config.customIgnored || []).length === 0
        ? `<div class="empty-state">No custom ignored processes yet. Clicking <strong>Ignore</strong> on any candidate adds it here.</div>`
        : `<div class="item-list">
            ${[...config.customIgnored]
              .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
              .map(
                (name) => `
                  <div class="item-row">
                    <span class="exe-name">${esc(name)}</span>
                    <button type="button" class="btn btn-secondary btn-sm" data-action="ignored-remove" data-name="${esc(name)}">Un-ignore</button>
                  </div>
                `,
              )
              .join('')}
          </div>`;

    const history = (state.killHistory || []).slice(0, 30);
    const historyRows =
      history.length === 0
        ? `<div class="empty-state">No processes have been terminated since Phase 2 started.</div>`
        : `<div class="item-list">
            ${history
              .map(
                (k) => `
                  <div class="item-row">
                    <div class="item-info">
                      <div>
                        <span class="exe-name">${esc(k.name)}</span>
                        <span class="pill ${k.ok ? 'pill-green' : 'pill-red'}">${k.ok ? 'KILLED' : 'FAILED'}</span>
                      </div>
                      <div class="item-meta">
                        ${esc(new Date(k.timestamp).toLocaleString())} · PID ${k.pid} · ${esc(formatDuration(k.elapsedMinutes))} · ${esc(k.source)}${k.error ? ` · ${esc(k.error)}` : ''}
                      </div>
                    </div>
                  </div>
                `,
              )
              .join('')}
          </div>`;

    return `
      <section class="card">
        <h2>Core Settings</h2>
        <form id="form-settings">
          <div class="settings-grid">
            <div class="field">
              <label for="set-user">Target Windows Account</label>
              <input id="set-user" class="input input-mono" value="${esc(config.targetUser)}" required />
            </div>
            <div class="field">
              <label for="set-threshold">Stale Limit (minutes)</label>
              <input id="set-threshold" type="number" min="1" max="10080" class="input" value="${config.thresholdMinutes}" required />
            </div>
            <div class="field">
              <label for="set-keep-days">Keep Logs (days)</label>
              <input id="set-keep-days" type="number" min="1" max="365" class="input" value="${config.keepLogDays}" required />
            </div>
          </div>
          <button type="submit" class="btn btn-primary">Save Settings</button>
        </form>
      </section>

      <section class="card">
        <h2>Auto-Detect Filter Categories</h2>
        <p class="card-desc">
          Processes matching enabled categories are excluded from Auto-Detected Candidates (watched games always take precedence).
        </p>
        <div class="toggle-list">${categoryRows}</div>
      </section>

      <section class="card">
        <h2>Custom Ignored Processes (${(config.customIgnored || []).length})</h2>
        <form id="form-add-ignore" class="row-form" style="margin-bottom:12px">
          <input
            type="text"
            id="input-add-ignore"
            class="input input-mono"
            placeholder="e.g. SomeUtility.exe"
            autocomplete="off"
            required
          />
          <button type="submit" class="btn btn-secondary">Add to Ignore</button>
        </form>
        ${customIgnoredRows}
      </section>

      <section class="card">
        <h2>Protected Safety Blocklist</h2>
        <p class="card-desc">
          Hardcoded non-killable processes (Windows core &amp; Sunshine). Even if requested manually, the enforcer refuses to terminate these.
        </p>
        <div class="code-chips">
          ${(protectedProcesses || []).map((p) => `<span class="code-chip">${esc(p)}</span>`).join('')}
        </div>
      </section>

      <section class="card">
        <h2>Recent Kill History</h2>
        ${historyRows}
      </section>

      <section class="card">
        <h2>${app.data.loopbackOnly ? 'Local URL' : 'Local &amp; Home Wi-Fi URLs'}</h2>
        <p class="card-desc">${
          app.data.loopbackOnly
            ? 'Bound to loopback (127.0.0.1) on this PC. Use the custom domain for remote or phone access:'
            : 'Bookmark any of these on this PC or your phone on the same Wi-Fi network:'
        }</p>
        <div class="code-chips">
          ${(networkUrls || []).map((u) => `<span class="code-chip">${esc(u)}</span>`).join('')}
        </div>
      </section>
    `;
  }

  function render() {
    if (!app.data) return;
    renderHeader();
    const view = document.getElementById('view');
    if (app.tab === 'running') view.innerHTML = renderRunning();
    else if (app.tab === 'candidates') view.innerHTML = renderCandidates();
    else if (app.tab === 'watchlist') view.innerHTML = renderWatchlist();
    else if (app.tab === 'live') view.innerHTML = renderLive();
    else view.innerHTML = renderSettings();
  }

  // Event delegation for tabs
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    app.tab = btn.dataset.tab;
    render();
  });

  // Topbar actions
  document.getElementById('btn-scan').addEventListener('click', async () => {
    setBusy(true);
    try {
      const res = await api('POST', '/api/scan');
      app.data.config = res.config;
      app.data.state = res.state;
      render();
      const parts = [
        `${res.runMeta.watchedRunning} watched running${res.runMeta.staleWatchedCount ? ` (${res.runMeta.staleWatchedCount} stale)` : ''}`,
        `${res.runMeta.candidateCount} candidate(s)`,
      ];
      if (res.runMeta.otherUserWatchedCount > 0) {
        parts.push(`${res.runMeta.otherUserWatchedCount} watched on another account`);
      }
      toast(`Scan done: ${parts.join(', ')}.`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  });

  document.getElementById('btn-enforce').addEventListener('click', async () => {
    if (!confirm('Run a live check and force-close any watched games past the time limit?')) {
      return;
    }
    setBusy(true);
    try {
      const res = await api('POST', '/api/enforce');
      app.data.config = res.config;
      app.data.state = res.state;
      render();
      toast(`Check complete: terminated ${res.runMeta.killedCount} stale game(s).`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  });

  // Delegated clicks inside #view (never uses inline onclick with process names)
  document.getElementById('view').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const name = btn.dataset.name;

    try {
      if (action === 'candidate-watch' || action === 'live-watch') {
        const res = await api('POST', '/api/candidates/watch', { name });
        app.data.config = res.config;
        app.data.state = res.state;
        render();
        toast(`Added "${res.name}" to watchlist.`);
      } else if (action === 'candidate-ignore' || action === 'live-ignore') {
        const res = await api('POST', '/api/candidates/ignore', { name });
        app.data.config = res.config;
        app.data.state = res.state;
        render();
        toast(`Ignored "${res.name}".`);
      } else if (action === 'candidate-dismiss') {
        const res = await api('POST', '/api/candidates/dismiss', { name });
        app.data.state = res.state;
        render();
        toast(`Dismissed "${name}".`);
      } else if (action === 'watchlist-remove') {
        const res = await api('POST', '/api/watchlist/remove', { name });
        app.data.config = res.config;
        render();
        toast(`Removed "${res.name}" from watchlist.`);
      } else if (action === 'ignored-remove') {
        const res = await api('POST', '/api/ignored/remove', { name });
        app.data.config = res.config;
        render();
        toast(`Removed "${res.name}" from custom ignore list.`);
      } else if (action === 'live-kill') {
        const pid = Number(btn.dataset.pid);
        if (!confirm(`Force-close "${name}" (PID ${pid}) right now?`)) return;
        const res = await api('POST', '/api/kill', {
          pid,
          name,
          elapsedMinutes: btn.dataset.elapsed ? Number(btn.dataset.elapsed) : null,
        });
        app.data.state = res.state;
        render();
        toast(`Force-killed "${name}" (PID ${pid}).`);
      } else if (action === 'kill-all-running' || action === 'kill-all-other') {
        const list =
          action === 'kill-all-running'
            ? getRunningWatched()
            : app.data?.state?.otherUserWatched || [];
        if (list.length === 0) return;
        const label = list.map((p) => p.name).join(', ');
        if (!confirm(`Force-close ${list.length} running game(s) right now?\n\n${label}`)) return;
        const res = await api('POST', '/api/kill-all', {
          targets: list.map((p) => ({
            pid: p.pid,
            name: p.name,
            elapsedMinutes: p.elapsedMinutes,
          })),
        });
        app.data.state = res.state;
        render();
        toast(`Force-killed ${res.killedCount} game(s).`);
      }
    } catch (err) {
      toast(err.message, true);
    }
  });

  // Delegated forms & inputs inside #view
  document.getElementById('view').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      if (e.target.id === 'form-add-watch') {
        const input = document.getElementById('input-add-watch');
        const res = await api('POST', '/api/watchlist', { name: input.value });
        app.data.config = res.config;
        app.data.state = res.state;
        render();
        toast(res.added ? `Added "${res.name}" to watchlist.` : `"${res.name}" is already watched.`);
      } else if (e.target.id === 'form-add-ignore') {
        const input = document.getElementById('input-add-ignore');
        const res = await api('POST', '/api/ignored', { name: input.value });
        app.data.config = res.config;
        app.data.state = res.state;
        render();
        toast(res.added ? `Added "${res.name}" to custom ignored list.` : `"${res.name}" is already ignored.`);
      } else if (e.target.id === 'form-settings') {
        const targetUser = document.getElementById('set-user').value.trim();
        const thresholdMinutes = Number(document.getElementById('set-threshold').value);
        const keepLogDays = Number(document.getElementById('set-keep-days').value);
        const res = await api('PATCH', '/api/settings', {
          targetUser,
          thresholdMinutes,
          keepLogDays,
        });
        app.data.config = res.config;
        render();
        toast('Settings saved.');
      }
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('view').addEventListener('input', (e) => {
    if (e.target.id === 'input-search-watch') {
      app.searchWatchlist = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const next = document.getElementById('input-search-watch');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }
  });

  document.getElementById('view').addEventListener('change', async (e) => {
    if (e.target.id === 'toggle-show-ignored') {
      app.showIgnoredLive = e.target.checked;
      render();
    } else if (e.target.dataset.filterCat) {
      const catId = e.target.dataset.filterCat;
      const enabled = e.target.checked;
      try {
        const res = await api('PATCH', '/api/settings', {
          filterCategories: { [catId]: enabled },
        });
        app.data.config = res.config;
        toast(`${enabled ? 'Enabled' : 'Disabled'} filter category.`);
      } catch (err) {
        toast(err.message, true);
        render();
      }
    }
  });

  refreshStatus().catch((err) => {
    toast(`Failed to load status: ${err.message}`, true);
  });
})();
