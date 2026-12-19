/**
 * Built-in process filters and non-killable safety guardrails.
 *
 * Protected processes can NEVER be terminated by the enforcer, even if
 * accidentally added to the watchlist.
 */

export const PROTECTED_PROCESSES = new Set([
  'system',
  'system idle process',
  'idle',
  'registry',
  'memory compression',
  'ntoskrnl.exe',
  'smss.exe',
  'csrss.exe',
  'wininit.exe',
  'services.exe',
  'lsass.exe',
  'lsaiso.exe',
  'winlogon.exe',
  'svchost.exe',
  'dwm.exe',
  'fontdrvhost.exe',
  'explorer.exe',
  'sihost.exe',
  'taskhostw.exe',
  'conhost.exe',
  'audiodg.exe',
  'spoolsv.exe',
  'msmpeng.exe',
  'nissrv.exe',
  'securityhealthservice.exe',
  'sunshine.exe',
  'sunshinesvc.exe',
  'sunshine-service.exe',
  'cloudflared.exe',
]);

export const WINDOWS_SYSTEM_PATH_PREFIXES = [
  'c:\\windows\\',
  'c:\\program files\\common files\\microsoft shared\\',
  'c:\\program files (x86)\\common files\\microsoft shared\\',
  'c:\\programdata\\microsoft\\windows defender\\',
];

export const BUILTIN_FILTER_CATEGORIES = {
  windows: {
    id: 'windows',
    label: 'Windows System & Core',
    description: 'Core Windows OS processes, shell hosts, and anything running from C:\\Windows\\',
    pathPrefixes: WINDOWS_SYSTEM_PATH_PREFIXES,
    processes: [
      'system',
      'system idle process',
      'idle',
      'registry',
      'memory compression',
      'ntoskrnl.exe',
      'smss.exe',
      'csrss.exe',
      'wininit.exe',
      'services.exe',
      'lsass.exe',
      'lsaiso.exe',
      'winlogon.exe',
      'svchost.exe',
      'dwm.exe',
      'fontdrvhost.exe',
      'explorer.exe',
      'sihost.exe',
      'ctfmon.exe',
      'taskhostw.exe',
      'runtimebroker.exe',
      'searchhost.exe',
      'searchapp.exe',
      'searchindexer.exe',
      'searchprotocolhost.exe',
      'searchfilterhost.exe',
      'shellexperiencehost.exe',
      'startmenuexperiencehost.exe',
      'textinputhost.exe',
      'applicationframehost.exe',
      'conhost.exe',
      'dllhost.exe',
      'widgetservice.exe',
      'widgets.exe',
      'phoneexperiencehost.exe',
      'lockapp.exe',
      'securityhealthsystray.exe',
      'securityhealthservice.exe',
      'backgroundtaskhost.exe',
      'smartscreen.exe',
      'msedgewebview2.exe',
      'systemsettings.exe',
      'taskmgr.exe',
      'spoolsv.exe',
      'audiodg.exe',
      'wmiprvse.exe',
      'wuauclt.exe',
      'trustedinstaller.exe',
      'tiworker.exe',
      'msmpeng.exe',
      'nissrv.exe',
      'compattelrunner.exe',
      'mousocoreworker.exe',
      'usoclient.exe',
      'consent.exe',
      'prevhost.exe',
      'wudfhost.exe',
      'dashost.exe',
      'aggregatorhost.exe',
      'crossdeviceresume.exe',
      'gamebar.exe',
      'gamebarftserver.exe',
      'gamebarpresencewriter.exe',
      'gamingservices.exe',
      'gamingservicesnet.exe',
      'copilot.exe',
      'screenclippinghost.exe',
      'snippingtool.exe',
      'calculatorapp.exe',
      'notepad.exe',
      'wt.exe',
      'windowsterminal.exe',
      'openconsole.exe',
      'useroobebroker.exe',
      'pickerhost.exe',
      'credentialuibroker.exe',
      'rdpclip.exe',
      'mstsc.exe',
      'logonui.exe',
      'msiexec.exe',
      'wermgr.exe',
      'werfault.exe',
      'unsecapp.exe',
      'sppsvc.exe',
      'vds.exe',
      'chkdsk.exe',
      'cleanmgr.exe',
    ],
  },
  streaming: {
    id: 'streaming',
    label: 'Remote Streaming (Sunshine)',
    description: 'Sunshine host, Moonlight, Parsec, and virtual display helpers',
    pathPrefixes: [],
    processes: [
      'sunshine.exe',
      'sunshinesvc.exe',
      'sunshine-service.exe',
      'moonlight.exe',
      'parsec.exe',
      'parsecd.exe',
      'virtualdisplaydriver.exe',
      'vddcontrol.exe',
      'vigembus.exe',
    ],
  },
  launchers: {
    id: 'launchers',
    label: 'Game Launchers & Stores',
    description: 'Steam, Epic Games, Playnite, EA, Ubisoft, Battle.net, GOG, Xbox app, Riot, Rockstar',
    pathPrefixes: [],
    processes: [
      'steam.exe',
      'steamwebhelper.exe',
      'steamservice.exe',
      'steamerrorreporter.exe',
      'gameoverlayui.exe',
      'streaming_client.exe',
      'epicgameslauncher.exe',
      'epicwebhelper.exe',
      'eosoverlayrenderer-win64-shipping.exe',
      'eosoverlayrenderer-win32-shipping.exe',
      'playnite.desktopapp.exe',
      'playnite.fullscreenapp.exe',
      'eadesktop.exe',
      'eabackgroundservice.exe',
      'ealocalhostsvc.exe',
      'ealauncher.exe',
      'origin.exe',
      'upc.exe',
      'ubisoftgamelauncher.exe',
      'ubisoftconnect.exe',
      'uplaywebcore.exe',
      'battle.net.exe',
      'agent.exe',
      'galaxyclient.exe',
      'galaxyclientservice.exe',
      'galaxycommunication.exe',
      'xboxpcapp.exe',
      'xboxpcappft.exe',
      'xboxappservices.exe',
      'itch.exe',
      'riotclientservices.exe',
      'riotclientux.exe',
      'riotclientuxrender.exe',
      'rockstarlauncher.exe',
      'launcherpatcher.exe',
      'socialclubhelper.exe',
      'heroic.exe',
      'prismlauncher.exe',
      'curseforge.exe',
      'overwolf.exe',
      'overwolfbrowser.exe',
      'overwolfhelper.exe',
      'wemod.exe',
    ],
  },
  browsers: {
    id: 'browsers',
    label: 'Browsers & Chat',
    description: 'Web browsers, Discord, chat apps, and Spotify',
    pathPrefixes: [],
    processes: [
      'chrome.exe',
      'msedge.exe',
      'firefox.exe',
      'brave.exe',
      'opera.exe',
      'vivaldi.exe',
      'arc.exe',
      'waterfox.exe',
      'discord.exe',
      'discordptb.exe',
      'discordcanary.exe',
      'update.exe',
      'slack.exe',
      'teams.exe',
      'ms-teams.exe',
      'spotify.exe',
      'telegram.exe',
      'whatsapp.exe',
      'signal.exe',
    ],
  },
  utilities: {
    id: 'utilities',
    label: 'Background Utilities, Drivers & Shells',
    description: 'OneDrive, GPU overlays, peripheral/controller tools, shells, and dev runtimes',
    pathPrefixes: [],
    processes: [
      'onedrive.exe',
      'onedrivestandaloneupdater.exe',
      'filesyncshell64.exe',
      'dropbox.exe',
      'googledrivesync.exe',
      'nvcontainer.exe',
      'nvdisplay.container.exe',
      'nvidia share.exe',
      'nvidia web helper.exe',
      'nvidia overlay.exe',
      'nvtelemetrycontainer.exe',
      'nvsphelper64.exe',
      'radeonsoftware.exe',
      'amdrsserv.exe',
      'amdow.exe',
      'igfxem.exe',
      'igfxtray.exe',
      'lghub.exe',
      'lghub_agent.exe',
      'lghub_updater.exe',
      'lghub_system_tray.exe',
      'razercentral.exe',
      'razer synapse 3.exe',
      'rzsdkservice.exe',
      'icue.exe',
      'corsair.service.exe',
      'steelseriesgg.exe',
      'steelseriesggclient.exe',
      'ds4windows.exe',
      'joytokey.exe',
      'rewasd.exe',
      'antimicrox.exe',
      'hidhideclient.exe',
      'voicemeeter.exe',
      'voicemeeterpro.exe',
      'voicemeeter8.exe',
      'rtkauduservice64.exe',
      'ravbg64.exe',
      'powertoys.exe',
      'powertoys.runner.exe',
      'powertoys.settings.exe',
      'autohotkey.exe',
      'autohotkey64.exe',
      'autohotkeyu64.exe',
      'everything.exe',
      'sharex.exe',
      'obs64.exe',
      'rtss.exe',
      'rtsshooksloader64.exe',
      'msiafterburner.exe',
      'hwinfo64.exe',
      'fancontrol.exe',
      'wallpaper32.exe',
      'wallpaper64.exe',
      'ui32.exe',
      'cmd.exe',
      'powershell.exe',
      'pwsh.exe',
      'wscript.exe',
      'cscript.exe',
      'node.exe',
      'python.exe',
      'pythonw.exe',
      'git.exe',
      'ssh-agent.exe',
      'tailscaled.exe',
      'tailscale-ipn.exe',
    ],
  },
};

const CATEGORY_SETS = Object.fromEntries(
  Object.entries(BUILTIN_FILTER_CATEGORIES).map(([id, cat]) => [
    id,
    new Set(cat.processes.map((p) => p.toLowerCase())),
  ]),
);

export function isProtectedProcess(name) {
  if (!name || typeof name !== 'string') return false;
  return PROTECTED_PROCESSES.has(name.trim().toLowerCase());
}

/**
 * Checks whether a process should be ignored for candidate auto-detection.
 * Returns `{ ignored: true, reason, category }` or `{ ignored: false }`.
 *
 * Note: Watchlist matching runs BEFORE this check in the evaluator, so explicitly
 * watched executables (e.g. `Launcher.exe`) are always enforced regardless of ignore lists.
 */
export function classifyIgnoredProcess(proc, config) {
  const lowerName = (proc.name || '').trim().toLowerCase();
  const lowerPath = (proc.executablePath || '').trim().toLowerCase().replace(/\//g, '\\');

  if (!lowerName) {
    return { ignored: true, reason: 'Empty process name', category: 'windows' };
  }

  if (isProtectedProcess(lowerName)) {
    return { ignored: true, reason: 'Protected system/streaming process', category: 'protected' };
  }

  const customSet = new Set((config.customIgnored || []).map((n) => n.toLowerCase()));
  if (customSet.has(lowerName)) {
    return { ignored: true, reason: 'Custom ignored list', category: 'custom' };
  }

  const enabled = config.filterCategories || {};
  for (const [catId, cat] of Object.entries(BUILTIN_FILTER_CATEGORIES)) {
    if (enabled[catId] === false) continue;

    if (CATEGORY_SETS[catId].has(lowerName)) {
      return { ignored: true, reason: cat.label, category: catId };
    }

    if (lowerPath && cat.pathPrefixes.some((prefix) => lowerPath.startsWith(prefix))) {
      return { ignored: true, reason: `${cat.label} (system path)`, category: catId };
    }
  }

  return { ignored: false, reason: null, category: null };
}

export function getFilterCategorySummaries() {
  return Object.values(BUILTIN_FILTER_CATEGORIES).map((cat) => ({
    id: cat.id,
    label: cat.label,
    description: cat.description,
    count: cat.processes.length,
    processes: [...cat.processes].sort(),
  }));
}
