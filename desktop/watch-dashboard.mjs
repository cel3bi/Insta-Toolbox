// The Watch window: the app's home. It is the dashboard the browser
// extension ships (browser-extension/dashboard.*), loaded from the app's own
// protocol with a preload that stands in for the extension's messaging. The
// main process answers the dashboard's commands from the desktop Watch
// service, with the same snapshot every Watch host draws from.
//
// - IPC is answered only for the Watch page's own top frame in the Watch
//   window; anything else is refused.
// - The page never navigates. Instagram links open in the app's Instagram
//   window; GitHub release links open in the system browser; nothing else
//   opens.
// - Closing the window hides it to the tray once setup is done.
//
// Everything takes Electron objects as arguments, so the pure parts run
// under plain Node.

import { importFriendWatch47 } from '../extension/watch/import-47.js';
import { estimateFriendCycle } from '../extension/watch/scheduler.js';
import { TEST_NOTIFICATION } from '../extension/watch/snapshot.js';
import { unseenCount } from '../extension/watch/store.js';
import { sanitizeSettingsPatch } from './watch-service.mjs';
import { allowInstagramNavigation, externalUrl } from './watch-window.mjs';

export const WATCH_PAGE_URL = 'insta-toolbox://app/browser-extension/dashboard.html';
export const MESSAGE_CHANNEL = 'watch-dashboard:message';
export const CHANGED_CHANNEL = 'watch-dashboard:changed';
// What the dashboard's permission-dependent controls see: the app needs no
// browser permission for background checks or images, and has no mirror.
export const DESKTOP_PERMISSIONS = Object.freeze({ background: true, nativeMessaging: false, media: true });
// Live Like Me's commands (desktop only; the page sends them only here).
export const LIVE_DASHBOARD_COMMANDS = Object.freeze([
  'liveSnapshot', 'liveStart', 'liveStop', 'liveResume', 'liveUpdateSettings', 'liveShowWindow', 'liveExportLog',
]);
// The Instagram tab's commands (desktop only).
export const INSTAGRAM_DASHBOARD_COMMANDS = Object.freeze(['instagramFrame', 'instagramPopOut', 'instagramDock', 'instagramNavigate']);
// DM Unsend and the Mutual Checker (desktop only).
export const TOOL_DASHBOARD_COMMANDS = Object.freeze([
  'unsendSnapshot', 'unsendStart', 'unsendStop', 'unsendOpenChat', 'mutualSnapshot', 'mutualStart', 'mutualStop', 'mutualResult',
]);
// Every command the dashboard sends, plus the app's own.
export const DASHBOARD_COMMANDS = Object.freeze([
  'snapshot', 'checkNow', 'addPerson', 'removePerson', 'updateSettings', 'completeSetup', 'markSeen',
  'import47', 'exportAll', 'clearAll', 'estimateCycle', 'testSound', 'testNotification', 'keptMedia', 'checkForUpdate',
  'installUpdate', 'openInstagram', 'pause', 'resume', ...LIVE_DASHBOARD_COMMANDS, ...INSTAGRAM_DASHBOARD_COMMANDS,
  ...TOOL_DASHBOARD_COMMANDS,
]);
const EXPORT_DOCS = Object.freeze(['meta', 'lists', 'events', 'dm', 'stories', 'profiles']);
const NO_UPDATE = Object.freeze({ version: '', latest: '', available: false, ready: false, download: null });

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parseUrl(raw) {
  try {
    return new URL(String(raw));
  } catch {
    return null;
  }
}

export function isWatchPageUrl(raw) {
  const url = parseUrl(raw);
  const page = new URL(WATCH_PAGE_URL);
  return Boolean(url) && url.protocol === page.protocol && url.host === page.host && url.pathname === page.pathname;
}

// IPC from anything but the Watch page's own top frame is refused.
export function isFromWatchPage(event, watchWindow) {
  if (!watchWindow || watchWindow.isDestroyed?.()) return false;
  if (event?.sender !== watchWindow.webContents) return false;
  const frame = event.senderFrame;
  return Boolean(frame) && !frame.parent && isWatchPageUrl(frame.url);
}

// Where a link from the Watch page may go.
export function watchLinkTarget(raw) {
  if (allowInstagramNavigation(raw)) return { kind: 'instagram', url: new URL(raw).href };
  const url = externalUrl(raw);
  if (url && new URL(url).hostname === 'github.com') return { kind: 'external', url };
  return { kind: 'deny' };
}

// Start with Windows / Open at login: the tray and the dashboard use one name.
export function loginItemLabel(platform) {
  return platform === 'darwin' ? 'Open at login' : 'Start with Windows';
}

// A dashboard settings patch, split into what the engine keeps and what the
// app applies itself. `runWhenChromeClosed` carries Start with Windows;
// the Chrome mirror does not exist here.
export function splitSettingsPatch(patch) {
  const engine = sanitizeSettingsPatch(patch);
  delete engine.desktopMirror;
  return {
    engine,
    openAtLogin: typeof engine.runWhenChromeClosed === 'boolean' ? engine.runWhenChromeClosed : undefined,
    autoUpdate: typeof engine.updateCheck === 'boolean' ? engine.updateCheck : undefined,
  };
}

// The extension's snapshot, from the shared builder, with the app's own facts.
export async function buildDashboardSnapshot({ service, platform, openAtLogin = false, update = null, instagram = null }) {
  const snapshot = await service.run('snapshot');
  snapshot.meta.settings = {
    ...snapshot.meta.settings,
    runWhenChromeClosed: openAtLogin === true,
    desktopMirror: false,
  };
  return {
    ...snapshot,
    paused: service.paused === true,
    permissions: { ...DESKTOP_PERMISSIONS },
    update: { ...NO_UPDATE, ...(update || {}) },
    host: 'desktop',
    hostInfo: {
      kind: 'desktop',
      platform: String(platform || ''),
      // Where the Instagram page is: in its tab, or popped out.
      instagram: { mode: instagram?.mode === 'popped' ? 'popped' : 'docked' },
    },
  };
}

export function createDashboardCommands({
  service,
  now = Date.now,
  platform = process.platform,
  readOpenAtLogin = async () => false,
  setOpenAtLogin = async () => {},
  openInstagram = () => {},
  beep = () => {},
  // Shows one notification that opens the feed when clicked.
  notify = null,
  updater = null,
  media = null,
  // The Live Like Me runner (live-like-me.mjs), when it runs.
  live = null,
  // The Instagram page's dock (instagram-dock.mjs).
  instagram = null,
  // DM Unsend (dm-unsend.mjs) and the Mutual Checker (mutual-checker.mjs).
  unsend = null,
  mutual = null,
}) {
  const store = service.store;
  const requireInstagram = () => {
    if (!instagram) throw new Error('Instagram is not available. Restart Insta Toolbox.');
    return instagram;
  };
  const requireLive = () => {
    if (!live) throw new Error('Live Like Me is not running in this app. Restart Insta Toolbox.');
    return live;
  };
  const requireTool = (tool, name) => {
    if (!tool) throw new Error(`${name} is not running in this app. Restart Insta Toolbox.`);
    return tool;
  };
  // DM Unsend works in the Instagram page, so nothing else may move it.
  const requireFreePage = () => {
    if (unsend?.running) throw new Error('DM Unsend is using the Instagram tab. Stop it first.');
  };
  const commands = {
    snapshot: async () => buildDashboardSnapshot({
      service,
      platform,
      openAtLogin: await readOpenAtLogin(),
      update: updater?.snapshot() ?? null,
      instagram: instagram?.state() ?? null,
    }),
    checkNow: () => service.run('checkNow'),
    addPerson: (args) => service.run('addPerson', args),
    removePerson: (args) => service.run('removePerson', args),
    updateSettings: async ({ patch }) => {
      const { engine, openAtLogin, autoUpdate } = splitSettingsPatch(patch);
      await service.run('updateSettings', { patch: engine });
      if (openAtLogin !== undefined) await setOpenAtLogin(openAtLogin);
      if (autoUpdate !== undefined) updater?.setAutoInstall(autoUpdate);
      return true;
    },
    completeSetup: () => service.run('completeSetup'),
    markSeen: (args) => service.run('markSeen', args),
    pause: () => service.run('pause'),
    resume: () => service.run('resume'),
    import47: async ({ snapshot }) => {
      const current = await store.read('meta');
      const imported = importFriendWatch47(snapshot, { at: now(), ownerId: current.owner?.id });
      await store.transact(['meta', 'lists', 'events'], ({ meta, lists, events }) => {
        if (meta.owner && meta.owner.id !== imported.owner.id) throw new Error('That 4.7 download belongs to a different account.');
        meta.owner = meta.owner || imported.owner;
        for (const person of imported.people) if (!meta.people.some((entry) => entry.id === person.id)) meta.people.push(person);
        for (const [key, value] of Object.entries(imported.lists)) if (!lists[key]?.baseline) lists[key] = value;
        const known = new Set(events.items.map((item) => item.id));
        events.items = [...imported.events.filter((item) => !known.has(item.id)), ...events.items].sort((a, b) => a.at - b.at);
        meta.unseen = unseenCount(events);
      });
      return { people: imported.people.length, lists: Object.keys(imported.lists).length, events: imported.events.length, withLists: imported.withLists };
    },
    exportAll: async () => {
      const docs = {};
      for (const doc of EXPORT_DOCS) docs[doc] = await store.read(doc);
      // Query IDs and their variables stay in the app.
      docs.meta.queries = {};
      return { format: 'insta-toolbox-watch', version: 1, exportedAt: now(), docs };
    },
    clearAll: async ({ confirm }) => {
      if (confirm !== 'clear-watch') throw new Error('Clearing needs confirmation.');
      await store.clearAll();
      await media?.clear();
      await mutual?.clear();
      return true;
    },
    // For the "unlimited friends" pop-up: how often each friend would be read.
    estimateCycle: async ({ count }) => {
      const meta = await store.read('meta');
      const sizes = meta.people.map((person) => person.largestList || 300);
      const wanted = Math.min(Number(count) || sizes.length, 5_000);
      while (sizes.length < wanted) sizes.push(300);
      return { hours: estimateFriendCycle(sizes, meta.settings) };
    },
    testSound: async () => { beep(); return true; },
    testNotification: async () => {
      if (!notify) throw new Error('Notifications are not available in this app.');
      return notify({ ...TEST_NOTIFICATION });
    },
    keptMedia: async ({ messageId }) => (media ? media.read(String(messageId ?? '')) : null),
    checkForUpdate: async () => (updater ? updater.check() : { ...NO_UPDATE }),
    installUpdate: async () => {
      if (!updater) throw new Error('No update is ready to install yet.');
      return updater.install();
    },
    openInstagram: async () => { openInstagram(); return true; },
    liveSnapshot: async () => (live ? live.snapshot() : { available: false }),
    liveStart: async () => { requireFreePage(); return requireLive().start(); },
    liveStop: () => requireLive().stop(),
    liveResume: async () => { requireFreePage(); return requireLive().resume(); },
    liveUpdateSettings: ({ patch }) => requireLive().updateSettings(isPlainObject(patch) ? patch : {}),
    liveShowWindow: async () => requireLive().showWindow(),
    liveExportLog: async () => requireLive().exportLog(),
    instagramFrame: async ({ rect }) => (instagram ? instagram.setFrame(rect ?? null) : { mode: 'docked' }),
    instagramPopOut: async () => requireInstagram().popOut(),
    instagramDock: async () => requireInstagram().dockBack(),
    instagramNavigate: async ({ action }) => { requireFreePage(); return requireInstagram().navigate(String(action || '')); },
    unsendSnapshot: async () => (unsend ? unsend.snapshot() : { available: false }),
    unsendStart: async (args) => requireTool(unsend, 'DM Unsend').start(args),
    unsendStop: async () => requireTool(unsend, 'DM Unsend').stop(),
    unsendOpenChat: async () => requireTool(unsend, 'DM Unsend').openChat(),
    mutualSnapshot: async () => (mutual ? mutual.snapshot() : { available: false }),
    mutualStart: async (args) => requireTool(mutual, 'The Mutual Checker').start(args),
    mutualStop: async () => requireTool(mutual, 'The Mutual Checker').stop(),
    mutualResult: async (args) => requireTool(mutual, 'The Mutual Checker').readResult(args),
  };
  return Object.freeze({
    commands,
    async run(name, args = {}) {
      if (!DASHBOARD_COMMANDS.includes(name)) throw new Error('Unknown command.');
      return commands[name](isPlainObject(args) ? args : {});
    },
  });
}

// One dashboard message to one answer, shaped like the extension worker's.
export async function handleDashboardMessage(message, run) {
  if (!isPlainObject(message) || message.type !== 'watch:command') return { ok: false, error: 'Unknown message.' };
  const name = typeof message.command === 'string' ? message.command : '';
  if (!DASHBOARD_COMMANDS.includes(name)) return { ok: false, error: 'Unknown command.' };
  try {
    return { ok: true, value: await run(name, isPlainObject(message.args) ? message.args : {}) };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 300) };
  }
}

// The tray menu, top to bottom. `actions` holds the click handlers.
export function trayTemplate({ platform, running = false, paused = false, openAtLogin = false, actions = {} }) {
  const call = (name) => (item) => { void Promise.resolve(actions[name]?.(item)).catch(() => {}); };
  return [
    { id: 'open-watch', label: 'Open Watch', click: call('openWatch') },
    { id: 'instagram', label: 'Instagram', click: call('openInstagram') },
    { type: 'separator' },
    { id: 'check-now', label: 'Check now', enabled: running, click: call('checkNow') },
    { id: 'pause', label: paused ? 'Resume Watch' : 'Pause Watch', enabled: running, click: call(paused ? 'resume' : 'pause') },
    { type: 'separator' },
    { id: 'open-at-login', label: loginItemLabel(platform), type: 'checkbox', checked: openAtLogin === true, click: call('toggleOpenAtLogin') },
    { id: 'classic', label: 'Classic workspace', click: call('openClassic') },
    { type: 'separator' },
    { id: 'quit', label: 'Quit Insta Toolbox', click: call('quit') },
  ];
}

export function createWatchWindow({
  BrowserWindow,
  shell,
  iconPath,
  preloadPath,
  backgroundColor = '#f6f6f7',
  openInstagramUrl = () => {},
  hideOnClose = () => false,
  showOnReady = true,
  load = null,
}) {
  const window = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 420,
    minHeight: 560,
    show: false,
    title: 'Watch · Insta Toolbox',
    backgroundColor,
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: true,
    },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    const target = watchLinkTarget(url);
    if (target.kind === 'instagram') openInstagramUrl(target.url);
    else if (target.kind === 'external') void shell.openExternal(target.url);
    return { action: 'deny' };
  });
  // The page is local and never navigates (its sections are #hash changes).
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  window.on('close', (event) => {
    if (!hideOnClose()) return;
    event.preventDefault();
    window.hide();
  });
  window.once('ready-to-show', () => { if (showOnReady && !window.isDestroyed()) window.show(); });
  const loading = load ? Promise.resolve().then(() => load(window)) : window.loadURL(WATCH_PAGE_URL);
  void loading.catch(() => {
    if (!window.isDestroyed() && !window.isVisible()) window.show();
  });
  return window;
}
