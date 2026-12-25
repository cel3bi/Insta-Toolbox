// Wires desktop Watch into the app. Watch is the app's home:
// - the Watch window (the dashboard, watch-dashboard.mjs) and its IPC;
// - the Watch engine, running in the main process every minute;
// - the Instagram tab you sign in with (instagram-dock.mjs), which can pop out;
// - the tray (the app keeps running there once setup is done), the app menu
//   and Start with Windows (open at login, started hidden in the tray);
// - Live Like Me (live-like-me.mjs), which reads through Watch's client and
//   clicks in the Instagram page (live-executor.mjs);
// - DM Unsend (dm-unsend.mjs), which works in the same page, and the Mutual
//   Checker (mutual-checker.mjs), which only reads;
// - in-app updates from GitHub releases (packaged app only);
// - the older Watch history window and the Chrome mirror registration, kept
//   for the extension but no longer in any menu.
//
// The classic workspace window (main.mjs) keeps its own session rules; this
// module only opens it on request.

import { execFile as execFileCallback } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { watch as watchFolder } from 'node:fs';
import * as nodeFs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { createAppSettings } from './app-settings.mjs';
import { createJsonKv } from './json-kv.mjs';
import {
  inspectNativeHost, normalizeExtensionIds, planNativeHost, registerNativeHost, unregisterNativeHost,
} from './native-host-registration.mjs';
import {
  CHANGED_CHANNEL, MESSAGE_CHANNEL, WATCH_PAGE_URL, createDashboardCommands, createWatchWindow, handleDashboardMessage,
  isFromWatchPage, isWatchPageUrl, loginItemLabel, trayTemplate,
} from './watch-dashboard.mjs';
import { createMediaKeeper } from './watch-media.mjs';
import { createMirrorReader, matchesQuery, validateEvent } from './watch-mirror.mjs';
import { DESKTOP_WATCH_DIRECTORY, MIRROR_DIRECTORY } from './watch-paths.mjs';
import { createUpdater, loadAutoUpdater } from './watch-updater.mjs';
import { createInstagramDock } from './instagram-dock.mjs';
import { OPEN_SCHEME, OPEN_SECTIONS, openingNotification } from './notifications.mjs';
import {
  INSTAGRAM_PARTITION, configureInstagramSession, createHistoryWindow, isHistoryPageUrl,
} from './watch-window.mjs';

// The dashboard's Instagram tab, and the channel that asks the dashboard to
// show a section.
export const INSTAGRAM_SECTION = 'instagram';
export const SHOW_SECTION_CHANNEL = 'watch-dashboard:show-section';

export const DEFAULT_EXTENSION_IDS = Object.freeze(['finkfnpkhbghbbngmlljfiealdfjalgo']);

export const LOGIN_FLAG = '--watch-background';
export const APP_USER_MODEL_ID = 'com.slaveofsolace.instatoolbox';
export const ENGINE_COMMANDS = Object.freeze([
  'snapshot', 'checkNow', 'addPerson', 'removePerson', 'updateSettings', 'completeSetup', 'markSeen', 'pause', 'resume',
]);
export const DESKTOP_COMMANDS = Object.freeze(['setWatchEnabled', 'setOpenAtLogin', 'registerMirror', 'unregisterMirror', 'openInstagram']);
const HISTORY_LIMIT = 2_000;
const CHANGE_DEBOUNCE_MS = 300;
const DAY = 24 * 60 * 60_000;
const WATCH_BACKGROUND = Object.freeze({ light: '#f6f6f7', dark: '#0f1013' });

// Chrome mirror events and this app's own Watch feed, newest first.
export function mergeHistory({ mirrorEvents = [], appEvents = [], query = '', limit = HISTORY_LIMIT }) {
  const app = appEvents.map(validateEvent).filter((event) => event && matchesQuery(event, query));
  return [
    ...mirrorEvents.map((event) => ({ ...event, source: 'chrome' })),
    ...app.map((event) => ({ ...event, source: 'app' })),
  ].sort((a, b) => b.at - a.at).slice(0, limit);
}

// IPC from anything but the history page's own top frame is refused.
export function isFromHistoryPage(event, historyWindow) {
  if (!historyWindow || historyWindow.isDestroyed?.()) return false;
  if (event?.sender !== historyWindow.webContents) return false;
  const frame = event.senderFrame;
  return Boolean(frame) && !frame.parent && isHistoryPageUrl(frame.url);
}

export function historyOptions(raw) {
  const query = typeof raw?.query === 'string' ? raw.query.slice(0, 200) : '';
  const limit = Number.isSafeInteger(raw?.limit) ? Math.min(Math.max(raw.limit, 1), 5_000) : HISTORY_LIMIT;
  return { query, limit };
}

// Start with Windows / Open at login. Windows starts the app with LOGIN_FLAG,
// so it opens hidden in the tray; an unpackaged run also needs the app folder.
// macOS login items carry no arguments, so it asks to open hidden instead.
// On Windows the entry always has the app's ID as its name: Electron's
// default name follows the app ID set at that moment, and live 2026-12-01 a
// call made before the ID was set left a second entry,
// "electron.app.<name>", so Windows would have started the app twice.
export function loginItemOptions({ openAtLogin, platform, isPackaged, appRoot }) {
  const enabled = openAtLogin === true;
  if (platform === 'win32') {
    return { openAtLogin: enabled, name: APP_USER_MODEL_ID, args: isPackaged ? [LOGIN_FLAG] : [appRoot, LOGIN_FLAG] };
  }
  if (platform === 'darwin') return { openAtLogin: enabled, openAsHidden: true };
  return { openAtLogin: enabled };
}

// Windows entries older builds may have left under Electron's default name.
export function legacyLoginItemNames(appName) {
  return [...new Set([`electron.app.${appName}`, 'electron.app.Insta Toolbox', 'electron.app.insta-toolbox'])];
}

// Was this run started by the login item?
export function wasOpenedAtLogin({ argv = [], platform, loginItemSettings = null }) {
  if (argv.includes(LOGIN_FLAG)) return true;
  return platform === 'darwin' && loginItemSettings?.wasOpenedAtLogin === true;
}

export async function installWatchDesktop({
  electron,
  userDataRoot,
  appRoot,
  iconPath,
  // The classic workspace window.
  openMainWindow = () => {},
  // Loads a window with the app's startup recovery: (window, url) => Promise.
  loadWindow = null,
  platform = process.platform,
  homedir = os.homedir(),
  argv = process.argv,
  fs = nodeFs,
  execFile = promisify(execFileCallback),
  loadUpdater = loadAutoUpdater,
  log = (text) => console.error(text),
}) {
  const {
    app, BaseWindow, BrowserWindow, Menu, MenuItem, Tray, WebContentsView, nativeImage, nativeTheme, Notification, ipcMain,
    session, shell,
  } = electron;
  const settings = createAppSettings({ userDataRoot, fs });
  // Notifications are kept until clicked and, on Windows, open their section
  // even when clicked later in the notification center (notifications.mjs).
  const keptNotifications = new Set();
  const notificationsFor = (section) => openingNotification(Notification, { section, platform, kept: keptNotifications });
  if (platform === 'win32') {
    try { app.setAppUserModelId(APP_USER_MODEL_ID); } catch { /* notifications fall back to the default id */ }
  }
  try {
    if (app.isPackaged) app.setAsDefaultProtocolClient(OPEN_SCHEME);
    else app.setAsDefaultProtocolClient(OPEN_SCHEME, process.execPath, [path.resolve(appRoot)]);
  } catch (error) {
    log(`Notification links could not be registered: ${error?.message || error}`);
  }
  let current = await settings.read();
  const mirrorDir = path.join(userDataRoot, MIRROR_DIRECTORY);
  const watchDataDir = path.join(userDataRoot, DESKTOP_WATCH_DIRECTORY);
  const reader = createMirrorReader({ dir: mirrorDir, fs });
  const preloadPath = path.join(appRoot, 'desktop', 'watch-history-preload.cjs');
  const dashboardPreloadPath = path.join(appRoot, 'desktop', 'watch-dashboard-preload.cjs');
  let token = null;
  let instagramSession = null;
  let historyWindow = null;
  let watchWindow = null;
  let folderWatcher = null;
  let changeTimer = null;
  let service = null;
  let dashboard = null;
  let live = null;
  let unsend = null;
  let mutual = null;
  let media = null;
  let updater = null;
  let setupDone = false;
  let lastMediaPrune = 0;
  let starting = null;
  let tray = null;
  let quitting = false;
  const pendingQueries = new Map();
  const learnedDocIds = new Map();
  const logError = (error) => log(String(error?.message || error));

  app.on('before-quit', () => {
    quitting = true;
    live?.dispose();
    unsend?.dispose();
    mutual?.dispose();
    service?.stop();
  });

  // --- Instagram ---

  function learn(query) {
    if (learnedDocIds.get(query.name) === query.docId) return;
    if (!service) {
      pendingQueries.set(query.name, query);
      return;
    }
    learnedDocIds.set(query.name, query.docId);
    void Promise.resolve(service.learnQuery(query)).catch((error) => log(`Watch could not keep a query ID: ${error.message}`));
  }

  function ensureInstagramSession() {
    if (instagramSession) return instagramSession;
    token = randomBytes(24).toString('hex');
    instagramSession = configureInstagramSession(session.fromPartition(INSTAGRAM_PARTITION), {
      token,
      appName: app.getName(),
      onQuery: learn,
      log,
    });
    return instagramSession;
  }

  function reveal(window) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  // Instagram lives in the Watch window's Instagram tab, and can pop out
  // into a window of its own (instagram-dock.mjs).
  const instagram = createInstagramDock({
    WebContentsView,
    BaseWindow,
    shell,
    iconPath,
    ensureSession: () => ensureInstagramSession(),
    getHost: ({ create = false, show = false } = {}) => {
      if (watchWindow && !watchWindow.isDestroyed()) return watchWindow;
      return create ? openWatchWindow({ show }) : null;
    },
    showTab: () => showSection(INSTAGRAM_SECTION),
    onState: () => announceChange(),
    log,
  });

  function openInstagramWindow(url) {
    // While DM Unsend works, a link shows the page but doesn't move it.
    return instagram.show(unsend?.running ? undefined : url);
  }

  // Live Like Me and DM Unsend work in the Instagram page, which may stay
  // out of sight.
  function instagramWindowForLive({ create = true } = {}) {
    return instagram.forLive({ create });
  }

  // Shows the Watch window on one of its sections.
  function showSection(section) {
    const window = openWatchWindow();
    const contents = window.webContents;
    const send = () => { if (!window.isDestroyed()) contents.send(SHOW_SECTION_CHANNEL, section); };
    // A new window starts loading a moment after it is made, so "not loading"
    // does not mean the page is there yet: wait for the Watch page itself.
    if (contents.isLoading() || !isWatchPageUrl(contents.getURL())) contents.once('did-finish-load', send);
    else send();
  }

  // --- Change notices (the Watch window and the history window) ---

  function announceChange() {
    if (changeTimer) return;
    changeTimer = setTimeout(() => {
      changeTimer = null;
      if (watchWindow && !watchWindow.isDestroyed()) watchWindow.webContents.send(CHANGED_CHANNEL);
      if (historyWindow && !historyWindow.isDestroyed()) historyWindow.webContents.send('watch-history:changed');
    }, CHANGE_DEBOUNCE_MS);
  }

  // --- The Watch window ---

  function otherVisibleWindow(except) {
    return BrowserWindow.getAllWindows().some((window) => window !== except && !window.isDestroyed() && window.isVisible());
  }

  // `show: false` builds it hidden, for the Instagram page Live Like Me uses.
  function openWatchWindow({ show = true } = {}) {
    if (watchWindow && !watchWindow.isDestroyed()) {
      // A load that failed earlier left another page: load Watch again.
      const contents = watchWindow.webContents;
      if (!contents.isLoading() && !isWatchPageUrl(contents.getURL())) void watchWindow.loadURL(WATCH_PAGE_URL).catch(logError);
      if (show) reveal(watchWindow);
      return watchWindow;
    }
    const window = createWatchWindow({
      BrowserWindow,
      shell,
      iconPath,
      preloadPath: dashboardPreloadPath,
      backgroundColor: nativeTheme?.shouldUseDarkColors ? WATCH_BACKGROUND.dark : WATCH_BACKGROUND.light,
      openInstagramUrl: (url) => openInstagramWindow(url),
      // Once set up, Watch keeps running in the tray; quit from the tray or menu.
      hideOnClose: () => setupDone && !quitting,
      showOnReady: show,
      load: loadWindow ? (target) => loadWindow(target, WATCH_PAGE_URL) : null,
    });
    watchWindow = window;
    window.on('session-end', () => { quitting = true; });
    window.on('closed', () => {
      instagram.hostClosed(window);
      if (watchWindow === window) watchWindow = null;
      // Before setup is done there is nothing to keep running.
      if (!setupDone && !quitting && !otherVisibleWindow(window)) app.quit();
    });
    return window;
  }

  ipcMain.removeHandler(MESSAGE_CHANNEL);
  ipcMain.handle(MESSAGE_CHANNEL, async (event, message) => {
    if (!isFromWatchPage(event, watchWindow)) return { ok: false, error: 'Not allowed.' };
    if (!dashboard) return { ok: false, error: 'Watch is not running. Restart Insta Toolbox.' };
    return handleDashboardMessage(message, (name, args) => dashboard.run(name, args));
  });

  // --- Watch history window (kept for the Chrome mirror; not in any menu) ---

  async function watchMirrorFolder() {
    try {
      await fs.mkdir(mirrorDir, { recursive: true });
      if (!historyWindow || folderWatcher) return;
      folderWatcher = watchFolder(mirrorDir, { persistent: false }, () => announceChange());
      folderWatcher.on('error', () => {
        folderWatcher?.close();
        folderWatcher = null;
      });
    } catch (error) {
      log(`Watch history cannot follow the mirror folder: ${error.message}`);
    }
  }

  function openHistoryWindow() {
    if (historyWindow && !historyWindow.isDestroyed()) {
      reveal(historyWindow);
      return historyWindow;
    }
    historyWindow = createHistoryWindow({
      BrowserWindow,
      iconPath,
      preloadPath,
      openInstagramUrl: (url) => openInstagramWindow(url),
    });
    historyWindow.on('closed', () => {
      historyWindow = null;
      folderWatcher?.close();
      folderWatcher = null;
    });
    void watchMirrorFolder();
    return historyWindow;
  }

  // --- Tray ---

  function quitApp() {
    quitting = true;
    app.quit();
  }

  function refreshTray() {
    if (!tray || tray.isDestroyed()) return;
    tray.setContextMenu(Menu.buildFromTemplate(trayTemplate({
      platform,
      running: Boolean(service),
      paused: Boolean(service?.paused),
      openAtLogin: current.openAtLogin,
      actions: {
        openWatch: () => openWatchWindow(),
        openInstagram: () => openInstagramWindow(),
        checkNow: () => service?.run('checkNow').catch(logError),
        pause: () => service?.run('pause').catch(logError),
        resume: () => service?.run('resume').catch(logError),
        toggleOpenAtLogin: (item) => setOpenAtLogin(item.checked).catch(logError),
        openClassic: () => openMainWindow(),
        quit: () => quitApp(),
      },
    })));
  }

  async function refreshTrayStatus() {
    if (!tray || tray.isDestroyed() || !service) return;
    try {
      tray.setToolTip(`Insta Toolbox\n${await service.statusText()}`.slice(0, 127));
    } catch { /* the tooltip is a nicety */ }
  }

  function createTray() {
    if (tray && !tray.isDestroyed()) return;
    const image = nativeImage.createFromPath(iconPath);
    const size = platform === 'darwin' ? 18 : 16;
    tray = new Tray(image.isEmpty() ? image : image.resize({ width: size, height: size, quality: 'best' }));
    tray.setToolTip('Insta Toolbox');
    if (platform !== 'darwin') tray.on('click', () => openWatchWindow());
    refreshTray();
    void refreshTrayStatus();
  }

  // --- Watch engine ---

  async function refreshSetupDone() {
    if (!service) return;
    try {
      setupDone = (await service.store.read('meta')).setupDone === true;
    } catch { /* keep the last known value */ }
  }

  // After each engine run: save media copies, and once a day drop old ones.
  async function afterTick() {
    if (!media || !service) return;
    await media.keepPending();
    if (Date.now() - lastMediaPrune < DAY) return;
    lastMediaPrune = Date.now();
    const { retention } = (await service.store.read('meta')).settings;
    await media.prune({ feedDays: retention?.feedDays });
  }

  async function startWatch() {
    if (service) return service;
    if (starting) return starting;
    starting = (async () => {
      const { createWatchService } = await import('./watch-service.mjs');
      const ses = ensureInstagramSession();
      if (platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
      const created = createWatchService({
        session: ses,
        token,
        dataDir: watchDataDir,
        Notification: notificationsFor('feed'),
        paused: current.watchPaused,
        onChange: (docs) => {
          announceChange();
          if (docs.includes('meta')) {
            void refreshSetupDone();
            void live?.refreshAccount().catch(logError);
          }
          if (docs.includes('tick') || docs.includes('paused') || docs.includes('meta')) void refreshTrayStatus();
        },
        onPausedChange: (value) => {
          void settings.update({ watchPaused: value }).then((next) => { current = next; }, logError);
          refreshTray();
        },
        onAlertClick: () => showSection('feed'),
        afterTick,
        log,
      });
      media = createMediaKeeper({
        kv: createJsonKv({ dir: path.join(watchDataDir, 'media'), fs }),
        store: created.store,
        fetchImpl: (url, init) => ses.fetch(url, init),
        nativeImage,
      });
      live = await createLive(created);
      ({ unsend, mutual } = await createTools(created, ses));
      dashboard = createDashboardCommands({
        service: created,
        platform,
        readOpenAtLogin: async () => current.openAtLogin,
        setOpenAtLogin: (enabled) => setOpenAtLogin(enabled),
        openInstagram: () => openInstagramWindow(),
        instagram,
        beep: () => shell.beep(),
        notify: ({ title, body }) => {
          const Opening = notificationsFor('feed');
          if (!Opening?.isSupported()) throw new Error('This computer is not showing app notifications.');
          const note = new Opening({ title, body });
          note.on('click', () => showSection('feed'));
          note.show();
          return true;
        },
        updater,
        media,
        live,
        unsend,
        mutual,
      });
      service = created;
      await refreshSetupDone();
      try {
        updater?.setAutoInstall((await created.store.read('meta')).settings.updateCheck !== false);
      } catch (error) {
        logError(error);
      }
      for (const query of pendingQueries.values()) learn(query);
      pendingQueries.clear();
      // Live Like Me may resume before Watch's first check, so the request
      // budget learns the last hour's requests first.
      await created.engine.seedBudget().catch(() => {});
      created.start();
      createTray();
      await live?.init().catch((error) => log(`Live Like Me could not load: ${error?.message || error}`));
      await mutual?.init().catch((error) => log(`The last Mutual Checker result could not be read: ${error?.message || error}`));
      return created;
    })();
    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  // Live Like Me loads on demand, so a failure there never stops Watch.
  async function createLive(created) {
    try {
      const [{ createLiveLikeMe }, { createLiveExecutor, accountCheckFor }] = await Promise.all([
        import('./live-like-me.mjs'),
        import('./live-executor.mjs'),
      ]);
      return createLiveLikeMe({
        kv: createJsonKv({ dir: path.join(watchDataDir, 'live'), fs }),
        store: created.store,
        client: created.client,
        executor: createLiveExecutor({
          getWindow: instagramWindowForLive,
          showWindow: () => openInstagramWindow(),
          checkAccount: accountCheckFor({ client: created.client, store: created.store }),
        }),
        Notification: notificationsFor('live'),
        onChange: () => announceChange(),
        onNotificationClick: () => showSection('live'),
        log,
      });
    } catch (error) {
      log(`Live Like Me could not start: ${error?.message || error}`);
      return null;
    }
  }

  // DM Unsend and the Mutual Checker load on demand too.
  async function createTools(created, ses) {
    try {
      const [{ createDmUnsend }, { createMutualChecker, REQUESTS_PER_HOUR }, { accountCheckFor }, { createSessionFetch }, clients] = await Promise.all([
        import('./dm-unsend.mjs'),
        import('./mutual-checker.mjs'),
        import('./live-executor.mjs'),
        import('./watch-service.mjs'),
        import('../extension/watch/client.js'),
      ]);
      return {
        unsend: createDmUnsend({
          getWindow: instagramWindowForLive,
          checkAccount: accountCheckFor({ client: created.client, store: created.store }),
          store: created.store,
          busyReason: () => (live?.running ? 'Live Like Me is using the Instagram tab. Stop it first.' : ''),
          appRoot,
          Notification: notificationsFor('unsend'),
          onNotificationClick: () => showSection('unsend'),
          onChange: () => announceChange(),
          log,
        }),
        mutual: createMutualChecker({
          client: clients.createInstagramClient({
            fetchImpl: createSessionFetch({ session: ses, token }),
            budget: clients.createRequestBudget({ perHour: REQUESTS_PER_HOUR }),
          }),
          store: created.store,
          kv: createJsonKv({ dir: path.join(watchDataDir, 'tools'), fs }),
          Notification: notificationsFor('mutual'),
          onNotificationClick: () => showSection('mutual'),
          onChange: () => announceChange(),
          log,
        }),
      };
    } catch (error) {
      log(`DM Unsend and the Mutual Checker could not start: ${error?.message || error}`);
      return { unsend: null, mutual: null };
    }
  }

  function stopWatch() {
    live?.dispose();
    live = null;
    unsend?.dispose();
    unsend = null;
    mutual?.dispose();
    mutual = null;
    service?.stop();
    service = null;
    dashboard = null;
    media = null;
    if (tray && !tray.isDestroyed()) tray.destroy();
    tray = null;
  }

  // --- Updates (packaged app only) ---

  async function createAppUpdater() {
    if (!app.isPackaged) return null;
    try {
      const autoUpdater = await loadUpdater();
      if (!autoUpdater) return null;
      return createUpdater({
        autoUpdater,
        version: app.getVersion(),
        platform,
        Notification: notificationsFor('feed'),
        onChange: () => announceChange(),
        onNotificationClick: () => showSection('feed'),
        beforeInstall: () => {
          quitting = true;
          service?.stop();
        },
        log,
      });
    } catch (error) {
      log(`Insta Toolbox updates are unavailable: ${error?.message || error}`);
      return null;
    }
  }

  // --- Settings: Watch on/off, open at login ---

  function syncMenu() {
    const menu = Menu.getApplicationMenu();
    const login = menu?.getMenuItemById('watch-open-at-login');
    if (login) login.checked = current.openAtLogin;
  }

  async function setWatchEnabled(enabled) {
    current = await settings.update({ watchEnabled: enabled });
    if (enabled) {
      await startWatch();
      openInstagramWindow();
    } else {
      stopWatch();
    }
    announceChange();
  }

  async function setOpenAtLogin(enabled) {
    current = await settings.update({ openAtLogin: enabled === true });
    app.setLoginItemSettings(loginItemOptions({ openAtLogin: current.openAtLogin, platform, isPackaged: app.isPackaged, appRoot }));
    syncMenu();
    refreshTray();
    announceChange();
  }

  // --- Chrome mirror registration ---

  function hostPaths() {
    const unpacked = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : appRoot;
    return {
      userDataRoot,
      homedir,
      executablePath: process.execPath,
      hostScriptPath: path.join(unpacked, 'desktop', 'native-host.mjs'),
      systemRoot: process.env.SystemRoot,
    };
  }

  async function registerMirror(ids) {
    // The Insta Toolbox extension has a fixed ID (its manifest key).
    const extensionIds = normalizeExtensionIds(Array.isArray(ids) && ids.length ? ids : DEFAULT_EXTENSION_IDS);
    const result = await registerNativeHost({ platform, fs, execFile, paths: hostPaths(), extensionIds });
    current = await settings.update({ mirrorExtensionIds: extensionIds });
    announceChange();
    return { allowedOrigins: result.allowedOrigins };
  }

  async function unregisterMirror() {
    await unregisterNativeHost({ platform, fs, execFile, paths: hostPaths() });
    current = await settings.update({ mirrorExtensionIds: [] });
    announceChange();
    return true;
  }

  // After an update the executable or script may have moved: rewrite the
  // launcher and manifest when they no longer match.
  async function refreshMirrorRegistration() {
    if (!current.mirrorExtensionIds.length) return;
    try {
      const plan = planNativeHost({ platform, ...hostPaths(), extensionIds: current.mirrorExtensionIds });
      const state = await inspectNativeHost({ fs, plan });
      if (!state.current) await registerNativeHost({ platform, fs, execFile, paths: hostPaths(), extensionIds: current.mirrorExtensionIds });
    } catch (error) {
      log(`Watch mirror registration could not be refreshed: ${error.message}`);
    }
  }

  // --- IPC for the history page ---

  const desktopCommands = {
    setWatchEnabled: async ({ enabled }) => { await setWatchEnabled(enabled === true); return true; },
    setOpenAtLogin: async ({ enabled }) => { await setOpenAtLogin(enabled === true); return true; },
    registerMirror: ({ extensionIds }) => registerMirror(extensionIds),
    unregisterMirror: () => unregisterMirror(),
    openInstagram: async () => { openInstagramWindow(); return true; },
  };

  ipcMain.removeHandler('watch-history:get');
  ipcMain.handle('watch-history:get', async (event, raw) => {
    if (!isFromHistoryPage(event, historyWindow)) throw new Error('Not allowed.');
    const { query, limit } = historyOptions(raw);
    const mirror = await reader.read({ query, limit });
    const appEvents = service ? await service.historyEvents() : [];
    return {
      events: mergeHistory({ mirrorEvents: mirror.events, appEvents, query, limit }),
      total: mirror.total + appEvents.length,
      mirror: {
        status: mirror.status,
        total: mirror.total,
        clipped: mirror.clipped,
        extensionIds: current.mirrorExtensionIds,
      },
      app: {
        watchEnabled: current.watchEnabled,
        running: Boolean(service),
        paused: service ? service.paused : current.watchPaused,
        statusText: service ? await service.statusText() : '',
        total: appEvents.length,
      },
      settings: { openAtLogin: current.openAtLogin, watchEnabled: current.watchEnabled },
    };
  });

  ipcMain.removeHandler('watch-history:command');
  ipcMain.handle('watch-history:command', async (event, request) => {
    if (!isFromHistoryPage(event, historyWindow)) return { ok: false, error: 'Not allowed.' };
    const name = typeof request?.name === 'string' ? request.name : '';
    const args = request?.args && typeof request.args === 'object' && !Array.isArray(request.args) ? request.args : {};
    try {
      if (ENGINE_COMMANDS.includes(name)) {
        if (!service) throw new Error('Turn on "Run Watch in this app" first.');
        return { ok: true, value: await service.run(name, args) };
      }
      if (DESKTOP_COMMANDS.includes(name)) return { ok: true, value: await desktopCommands[name](args) };
      return { ok: false, error: 'Unknown command.' };
    } catch (error) {
      return { ok: false, error: String(error?.message || error).slice(0, 300) };
    }
  });

  // --- Menu ---

  function installMenu() {
    const watchMenu = new MenuItem({
      label: 'Watch',
      id: 'watch-menu',
      submenu: [
        { label: 'Open Watch', id: 'watch-open', click: () => openWatchWindow() },
        { label: 'Instagram', id: 'watch-instagram', click: () => openInstagramWindow() },
        { label: 'Classic workspace', id: 'watch-classic', click: () => openMainWindow() },
        { type: 'separator' },
        {
          label: loginItemLabel(platform),
          id: 'watch-open-at-login',
          type: 'checkbox',
          checked: current.openAtLogin,
          click: (item) => { void setOpenAtLogin(item.checked).catch(logError); },
        },
        { type: 'separator' },
        { label: 'Quit Insta Toolbox', id: 'watch-quit', click: () => quitApp() },
      ],
    });
    const menu = Menu.getApplicationMenu();
    if (!menu) {
      Menu.setApplicationMenu(Menu.buildFromTemplate([watchMenu]));
      return;
    }
    const before = menu.items.findIndex((item) => ['windowmenu', 'help'].includes(String(item.role || '').toLowerCase()));
    if (before >= 0) menu.insert(before, watchMenu);
    else menu.append(watchMenu);
    Menu.setApplicationMenu(menu);
  }

  // --- Start ---

  installMenu();
  if (platform === 'win32') {
    for (const name of legacyLoginItemNames(app.getName())) {
      try {
        app.setLoginItemSettings({ openAtLogin: false, name });
      } catch (error) {
        log(`An old startup entry could not be removed: ${error.message}`);
      }
    }
  }
  if (current.openAtLogin) {
    try {
      app.setLoginItemSettings(loginItemOptions({ openAtLogin: true, platform, isPackaged: app.isPackaged, appRoot }));
    } catch (error) {
      log(`Open at login could not be refreshed: ${error.message}`);
    }
  }
  void refreshMirrorRegistration();
  let loginItemSettings = null;
  try {
    loginItemSettings = platform === 'darwin' ? app.getLoginItemSettings() : null;
  } catch { /* only a hint */ }
  const openedAtLogin = wasOpenedAtLogin({ argv, platform, loginItemSettings });
  updater = await createAppUpdater();
  // Watch is the app's home, so it always runs.
  try {
    await startWatch();
  } catch (error) {
    log(`Watch could not start: ${error.message}`);
  }
  updater?.start();

  return Object.freeze({
    // Watch could not start: the app falls back to the classic workspace.
    get ready() { return Boolean(service); },
    // Started at login after setup: stay in the tray, no window.
    startHidden: openedAtLogin && Boolean(service) && setupDone,
    keepsAppRunning: () => Boolean(service) && setupDone && !quitting,
    openWatchWindow,
    openHistoryWindow,
    openInstagramWindow,
    // A notification's open address: Watch on that section.
    openSection(section) {
      if (!service || !OPEN_SECTIONS.includes(section)) return openWatchWindow();
      return showSection(section);
    },
  });
}
