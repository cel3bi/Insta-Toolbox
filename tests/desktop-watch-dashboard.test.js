import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import {
  CHANGED_CHANNEL, DASHBOARD_COMMANDS, DESKTOP_PERMISSIONS, MESSAGE_CHANNEL, TOOL_DASHBOARD_COMMANDS, WATCH_PAGE_URL, buildDashboardSnapshot,
  createDashboardCommands, createWatchWindow, handleDashboardMessage, isFromWatchPage, isWatchPageUrl, loginItemLabel,
  splitSettingsPatch, trayTemplate, watchLinkTarget,
} from '../desktop/watch-dashboard.mjs';
import { APP_USER_MODEL_ID, LOGIN_FLAG, legacyLoginItemNames, loginItemOptions, wasOpenedAtLogin } from '../desktop/watch-desktop.mjs';
import { createWatchService } from '../desktop/watch-service.mjs';
import { createWatchHost } from '../browser-extension/watch-host.js';
import { buildSnapshot } from '../extension/watch/snapshot.js';

const TOKEN = 'b'.repeat(48);
const NOW = 1_764_600_000_000;
const repoFile = (name) => new URL(`../${name}`, import.meta.url);

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'insta-toolbox-watch-dashboard-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const quietTimers = {
  setInterval: () => ({}), clearInterval: () => {}, setTimeout: () => ({}), clearTimeout: () => {},
};

async function fakeService(t) {
  const dir = await tempDir(t);
  const session = { fetch: async () => ({ status: 200, url: 'https://www.instagram.com/', headers: { get: () => null }, text: async () => '' }) };
  return createWatchService({ session, token: TOKEN, dataDir: path.join(dir, 'watch-desktop'), timers: quietTimers, now: () => NOW, log: () => {} });
}

// The commands the dashboard page sends.
async function dashboardSends() {
  const page = await readFile(repoFile('browser-extension/dashboard.js'), 'utf8');
  return [...new Set([...page.matchAll(/send\('([A-Za-z0-9]+)'/g)].map((match) => match[1]))];
}

test('Watch IPC answers only the Watch page\'s own top frame in the Watch window', () => {
  const contents = {};
  const window = { webContents: contents, isDestroyed: () => false };
  const frame = { url: WATCH_PAGE_URL, parent: null };
  assert.equal(isFromWatchPage({ sender: contents, senderFrame: frame }, window), true);
  assert.equal(isFromWatchPage({ sender: contents, senderFrame: { url: `${WATCH_PAGE_URL}#settings`, parent: null } }, window), true);
  assert.equal(isFromWatchPage({ sender: {}, senderFrame: frame }, window), false, 'another window');
  assert.equal(isFromWatchPage({ sender: contents, senderFrame: { url: WATCH_PAGE_URL, parent: frame } }, window), false, 'a subframe');
  assert.equal(isFromWatchPage({ sender: contents, senderFrame: { url: 'insta-toolbox://app/', parent: null } }, window), false, 'the classic workspace');
  assert.equal(isFromWatchPage({ sender: contents, senderFrame: { url: 'insta-toolbox://app/desktop/watch-history.html', parent: null } }, window), false);
  assert.equal(isFromWatchPage({ sender: contents, senderFrame: null }, window), false);
  assert.equal(isFromWatchPage({ sender: contents, senderFrame: frame }, null), false);
  assert.equal(isFromWatchPage({ sender: contents, senderFrame: frame }, { ...window, isDestroyed: () => true }), false);
  assert.equal(isWatchPageUrl('https://www.instagram.com/browser-extension/dashboard.html'), false);
  assert.equal(isWatchPageUrl('insta-toolbox://other/browser-extension/dashboard.html'), false);
  assert.equal(isWatchPageUrl('not a url'), false);
  assert.equal(MESSAGE_CHANNEL, 'watch-dashboard:message');
  assert.equal(CHANGED_CHANNEL, 'watch-dashboard:changed');
});

test('every command the dashboard sends is handled by the app', async (t) => {
  const sent = await dashboardSends();
  assert.ok(sent.length >= 10, 'the page sends its commands through send()');
  for (const name of sent) assert.ok(DASHBOARD_COMMANDS.includes(name), `the app handles ${name}`);
  for (const name of ['snapshot', 'checkNow', 'addPerson', 'removePerson', 'updateSettings', 'completeSetup', 'markSeen',
    'import47', 'exportAll', 'clearAll', 'estimateCycle', 'testSound', 'keptMedia', 'checkForUpdate', 'installUpdate', 'openInstagram']) {
    assert.ok(DASHBOARD_COMMANDS.includes(name), name);
  }
  const { commands } = createDashboardCommands({ service: await fakeService(t) });
  assert.deepEqual(Object.keys(commands).sort(), [...DASHBOARD_COMMANDS].sort());
  // Parity with the extension worker for everything the page uses.
  const host = createWatchHost({ chrome: { storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } }, runtime: {} }, fetchImpl: async () => null });
  const appOnly = new Set(['installUpdate', 'openInstagram', 'instagramFrame', 'instagramPopOut', 'instagramDock', 'instagramNavigate',
    ...TOOL_DASHBOARD_COMMANDS]);
  for (const name of sent.filter((command) => !appOnly.has(command))) {
    assert.equal(typeof host.commands[name], 'function', `the extension also handles ${name}`);
  }
});

test('dashboard messages get the extension worker\'s answer shape', async () => {
  const calls = [];
  const run = async (name, args) => {
    calls.push([name, args]);
    if (name === 'clearAll') throw new Error('Clearing needs confirmation.');
    return { done: name };
  };
  assert.deepEqual(await handleDashboardMessage({ type: 'watch:command', command: 'snapshot' }, run), { ok: true, value: { done: 'snapshot' } });
  assert.deepEqual(calls, [['snapshot', {}]]);
  assert.deepEqual(await handleDashboardMessage({ type: 'watch:command', command: 'clearAll', args: { confirm: 'no' } }, run),
    { ok: false, error: 'Clearing needs confirmation.' });
  assert.deepEqual(await handleDashboardMessage({ type: 'watch:command', command: 'setWatchEnabled' }, run), { ok: false, error: 'Unknown command.' });
  assert.deepEqual(await handleDashboardMessage({ type: 'watch:command', command: 'toString' }, run), { ok: false, error: 'Unknown command.' });
  assert.deepEqual(await handleDashboardMessage({ type: 'toolbox:open-tab', url: 'https://example.com/' }, run), { ok: false, error: 'Unknown message.' });
  assert.deepEqual(await handleDashboardMessage(null, run), { ok: false, error: 'Unknown message.' });
  await handleDashboardMessage({ type: 'watch:command', command: 'markSeen', args: ['x'] }, run);
  assert.deepEqual(calls.at(-1), ['markSeen', {}], 'arguments are always a plain object');
});

test('the desktop snapshot is the shared snapshot plus the app\'s facts', async (t) => {
  const service = await fakeService(t);
  const shared = await buildSnapshot(service.store, { now: NOW });
  const update = { version: '5.0.0', latest: '5.0.1', available: true, ready: true, download: null };
  const snapshot = await buildDashboardSnapshot({ service, platform: 'win32', openAtLogin: true, update });
  assert.deepEqual(Object.keys(snapshot).sort(), [...Object.keys(shared), 'paused', 'permissions', 'update', 'host', 'hostInfo'].sort());
  assert.equal(snapshot.host, 'desktop');
  assert.deepEqual(snapshot.hostInfo, { kind: 'desktop', platform: 'win32', instagram: { mode: 'docked' } });
  assert.deepEqual(snapshot.permissions, { background: true, nativeMessaging: false, media: true });
  assert.deepEqual(snapshot.permissions, DESKTOP_PERMISSIONS);
  assert.deepEqual(snapshot.update, update);
  assert.equal(snapshot.paused, false);
  assert.equal(snapshot.statusText, 'Setting up.');
  assert.equal(snapshot.meta.settings.runWhenChromeClosed, true, 'Start with Windows shows the app\'s login item');
  assert.equal(snapshot.meta.settings.desktopMirror, false);
  assert.deepEqual(snapshot.meta.settings.alerts, shared.meta.settings.alerts);

  const quiet = await buildDashboardSnapshot({ service, platform: 'darwin' });
  assert.deepEqual(quiet.update, { version: '', latest: '', available: false, ready: false, download: null });
  assert.equal(quiet.meta.settings.runWhenChromeClosed, false);
  await service.run('pause');
  const paused = await buildDashboardSnapshot({ service, platform: 'win32' });
  assert.equal(paused.paused, true);
  assert.equal(paused.statusText, 'Paused. Resume Watch to check again.');
});

test('commands reach the service and the app, with the extension\'s data commands ported', async (t) => {
  const service = await fakeService(t);
  const calls = [];
  const media = {
    read: async (id) => (id === 'm1' ? { at: 1, type: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AA==' } : null),
    clear: async () => { calls.push('media-clear'); },
  };
  const updater = {
    snapshot: () => ({ version: '5.0.0', latest: '', available: false, ready: false, download: null }),
    check: async () => ({ version: '5.0.0', latest: '5.0.1', available: true, ready: false, download: null }),
    setAutoInstall: (value) => calls.push(['auto-install', value]),
    install: () => { calls.push('install'); return true; },
  };
  let openAtLogin = false;
  const dashboard = createDashboardCommands({
    service,
    now: () => NOW,
    platform: 'win32',
    readOpenAtLogin: async () => openAtLogin,
    setOpenAtLogin: async (value) => { openAtLogin = value; calls.push(['open-at-login', value]); },
    openInstagram: () => calls.push('instagram'),
    beep: () => calls.push('beep'),
    updater,
    media,
  });

  // Start with Windows rides on runWhenChromeClosed; the mirror never reaches the engine.
  await dashboard.run('updateSettings', { patch: { runWhenChromeClosed: true, desktopMirror: true, updateCheck: false, alerts: { sound: true } } });
  assert.deepEqual(calls.splice(0), [['open-at-login', true], ['auto-install', false]]);
  const settings = (await service.store.read('meta')).settings;
  assert.equal(settings.desktopMirror, false);
  assert.equal(settings.alerts.sound, true);
  assert.equal(settings.updateCheck, false);
  assert.equal((await dashboard.run('snapshot')).meta.settings.runWhenChromeClosed, true);
  await dashboard.run('updateSettings', { patch: { alerts: { badge: false } } });
  assert.deepEqual(calls.splice(0), [], 'other settings leave the login item alone');

  await dashboard.run('testSound');
  await dashboard.run('openInstagram');
  assert.deepEqual(calls.splice(0), ['beep', 'instagram']);
  await assert.rejects(() => dashboard.run('testNotification'), /Notifications are not available/);
  const notified = [];
  const withNotes = createDashboardCommands({ service, notify: (message) => { notified.push(message); return true; } });
  assert.equal(await withNotes.run('testNotification'), true);
  assert.deepEqual(notified, [{ title: 'Insta Toolbox Watch', body: 'Test notification. Click it to open your feed.' }]);
  assert.deepEqual(await dashboard.run('keptMedia', { messageId: 'm1' }), { at: 1, type: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AA==' });
  assert.equal(await dashboard.run('keptMedia', { messageId: 'other' }), null);
  assert.equal((await dashboard.run('checkForUpdate')).latest, '5.0.1');
  assert.equal(await dashboard.run('installUpdate'), true);
  assert.deepEqual(calls.splice(0), ['install']);

  const imported = await dashboard.run('import47', { snapshot: {
    schemaVersion: 2,
    owner: { id: '100', username: 'me' },
    watch: [{ instagramId: '200', username: 'alex', addedAt: 1 }],
    lists: { '100:followers': { proven: true, capturedAt: 5, ids: ['900'], names: { 900: 'sam' } } },
    events: [{ id: 'x1', kind: 'follow', at: 10, from: { id: '900', username: 'sam' }, to: { id: '100', username: 'me' } }],
  } });
  assert.deepEqual(imported, { people: 1, lists: 1, events: 1, withLists: true });
  const afterImport = await dashboard.run('snapshot');
  assert.equal(afterImport.meta.owner.username, 'me');
  assert.equal(afterImport.meta.unseen, 1);
  assert.deepEqual(afterImport.directory.map((entry) => entry.username), ['sam']);
  await assert.rejects(dashboard.run('import47', { snapshot: { schemaVersion: 2, owner: { id: '101', username: 'other' } } }), /different account/);
  await assert.rejects(dashboard.run('import47', { snapshot: { schemaVersion: 1 } }), /not a Friend Watch 4\.7 download/);

  await service.learnQuery({ name: 'PolarisDirectInboxQuery', docId: '1234567', variables: { a: 1 } });
  const exported = await dashboard.run('exportAll');
  assert.equal(exported.format, 'insta-toolbox-watch');
  assert.equal(exported.exportedAt, NOW);
  assert.deepEqual(Object.keys(exported.docs), ['meta', 'lists', 'events', 'dm', 'stories', 'profiles']);
  assert.deepEqual(exported.docs.meta.queries, {}, 'query IDs stay in the app');

  const cycle = await dashboard.run('estimateCycle', { count: 20 });
  assert.ok(cycle.hours >= 1);

  await assert.rejects(dashboard.run('clearAll', {}), /needs confirmation/);
  assert.equal(await dashboard.run('clearAll', { confirm: 'clear-watch' }), true);
  assert.deepEqual(calls.splice(0), ['media-clear']);
  assert.equal((await dashboard.run('snapshot')).meta.owner, null);

  await dashboard.run('pause');
  assert.equal(service.paused, true);
  await dashboard.run('resume');
  assert.equal(service.paused, false);
  await assert.rejects(dashboard.run('registerMirror'), /Unknown command/);

  const bare = createDashboardCommands({ service });
  await assert.rejects(bare.run('installUpdate'), /No update is ready/);
  assert.equal(await bare.run('keptMedia', { messageId: 'm1' }), null);
  assert.deepEqual(await bare.run('checkForUpdate'), { version: '', latest: '', available: false, ready: false, download: null });
});

test('Start with Windows maps to the login item, started hidden in the tray', () => {
  assert.equal(LOGIN_FLAG, '--watch-background');
  assert.deepEqual(loginItemOptions({ openAtLogin: true, platform: 'win32', isPackaged: true, appRoot: 'app' }),
    { openAtLogin: true, name: APP_USER_MODEL_ID, args: ['--watch-background'] });
  assert.deepEqual(loginItemOptions({ openAtLogin: false, platform: 'win32', isPackaged: true, appRoot: 'app' }),
    { openAtLogin: false, name: APP_USER_MODEL_ID, args: ['--watch-background'] }, 'turning it off names the same entry');
  assert.deepEqual(loginItemOptions({ openAtLogin: true, platform: 'win32', isPackaged: false, appRoot: 'app' }),
    { openAtLogin: true, name: APP_USER_MODEL_ID, args: ['app', '--watch-background'] });
  // Live 2026-12-01: an entry under Electron's default name was left behind.
  assert.ok(legacyLoginItemNames('Insta Toolbox').includes('electron.app.Insta Toolbox'));
  assert.ok(!legacyLoginItemNames('Insta Toolbox').includes(APP_USER_MODEL_ID), 'the real entry is never removed');
  assert.deepEqual(loginItemOptions({ openAtLogin: true, platform: 'darwin', isPackaged: true }), { openAtLogin: true, openAsHidden: true });
  assert.deepEqual(loginItemOptions({ openAtLogin: 'yes', platform: 'linux' }), { openAtLogin: false });
  assert.equal(wasOpenedAtLogin({ argv: ['app.exe', '--watch-background'], platform: 'win32' }), true);
  assert.equal(wasOpenedAtLogin({ argv: ['app.exe'], platform: 'win32', loginItemSettings: { wasOpenedAtLogin: true } }), false);
  assert.equal(wasOpenedAtLogin({ argv: [], platform: 'darwin', loginItemSettings: { wasOpenedAtLogin: true } }), true);

  assert.deepEqual(splitSettingsPatch({ runWhenChromeClosed: true, desktopMirror: true, keep: 'text' }),
    { engine: { runWhenChromeClosed: true, keep: 'text' }, openAtLogin: true, autoUpdate: undefined });
  assert.deepEqual(splitSettingsPatch({ runWhenChromeClosed: 'yes', updateCheck: true }),
    { engine: { updateCheck: true }, openAtLogin: undefined, autoUpdate: true });
  assert.deepEqual(splitSettingsPatch(null), { engine: {}, openAtLogin: undefined, autoUpdate: undefined });
  assert.equal(loginItemLabel('win32'), 'Start with Windows');
  assert.equal(loginItemLabel('darwin'), 'Open at login');
});

test('the tray menu: Watch, Instagram, checks, Start with Windows, the classic workspace and Quit', async () => {
  const clicked = [];
  const actions = Object.fromEntries(['openWatch', 'openInstagram', 'checkNow', 'pause', 'resume', 'toggleOpenAtLogin', 'openClassic', 'quit']
    .map((name) => [name, (item) => { clicked.push(item ? [name, item.checked] : name); }]));
  const template = trayTemplate({ platform: 'win32', running: true, paused: false, openAtLogin: true, actions });
  const items = template.filter((item) => item.type !== 'separator');
  assert.deepEqual(items.map((item) => item.label), [
    'Open Watch', 'Instagram', 'Check now', 'Pause Watch', 'Start with Windows', 'Classic workspace', 'Quit Insta Toolbox',
  ]);
  const login = items.find((item) => item.id === 'open-at-login');
  assert.equal(login.type, 'checkbox');
  assert.equal(login.checked, true);
  for (const item of items) item.click({ checked: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(clicked.map((entry) => (Array.isArray(entry) ? entry[0] : entry)), [
    'openWatch', 'openInstagram', 'checkNow', 'pause', 'toggleOpenAtLogin', 'openClassic', 'quit',
  ]);
  assert.deepEqual(clicked.find((entry) => Array.isArray(entry) && entry[0] === 'toggleOpenAtLogin'), ['toggleOpenAtLogin', false]);

  const paused = trayTemplate({ platform: 'darwin', running: true, paused: true, openAtLogin: false, actions });
  assert.equal(paused.find((item) => item.id === 'pause').label, 'Resume Watch');
  assert.equal(paused.find((item) => item.id === 'open-at-login').label, 'Open at login');
  assert.equal(paused.find((item) => item.id === 'open-at-login').checked, false);
  const stopped = trayTemplate({ platform: 'win32', running: false, actions });
  assert.equal(stopped.find((item) => item.id === 'check-now').enabled, false);
  assert.equal(stopped.find((item) => item.id === 'pause').enabled, false);
  // A failing action never throws out of the menu.
  const failing = trayTemplate({ platform: 'win32', running: true, actions: { checkNow: () => Promise.reject(new Error('x')) } });
  assert.doesNotThrow(() => failing.find((item) => item.id === 'check-now').click());
});

function fakeWindows() {
  class FakeBrowserWindow {
    constructor(options) {
      this.options = options;
      this.events = {};
      this.loaded = [];
      this.hidden = false;
      this.contentsEvents = {};
      this.webContents = {
        on: (name, handler) => { this.contentsEvents[name] = handler; },
        setWindowOpenHandler: (handler) => { this.openHandler = handler; },
      };
    }
    on(name, handler) { this.events[name] = handler; }
    once(name, handler) { this.events[name] = handler; }
    loadURL(url) { this.loaded.push(url); return Promise.resolve(); }
    isDestroyed() { return false; }
    isVisible() { return false; }
    show() {}
    hide() { this.hidden = true; }
  }
  const opened = [];
  return { FakeBrowserWindow, opened, shell: { openExternal: async (url) => { opened.push(url); } } };
}

const cancellable = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

test('the Watch window is the local dashboard, isolated, with a preload and no navigation', async () => {
  const fake = fakeWindows();
  const inInstagram = [];
  let hide = true;
  const window = createWatchWindow({
    BrowserWindow: fake.FakeBrowserWindow,
    shell: fake.shell,
    iconPath: 'icon.png',
    preloadPath: 'desktop/watch-dashboard-preload.cjs',
    openInstagramUrl: (url) => inInstagram.push(url),
    hideOnClose: () => hide,
  });
  const prefs = window.options.webPreferences;
  assert.equal(prefs.preload, 'desktop/watch-dashboard-preload.cjs');
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.webSecurity, true);
  assert.equal('partition' in prefs, false, 'the default session, where the app protocol and its rules live');
  assert.deepEqual(window.loaded, [WATCH_PAGE_URL]);
  assert.equal(WATCH_PAGE_URL, 'insta-toolbox://app/browser-extension/dashboard.html');

  for (const name of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
    const event = cancellable();
    window.contentsEvents[name](event, 'https://www.instagram.com/');
    assert.equal(event.prevented, true, name);
  }
  assert.deepEqual(window.openHandler({ url: 'https://www.instagram.com/sam/' }), { action: 'deny' });
  assert.deepEqual(window.openHandler({ url: 'https://github.com/cel3bi/Insta-Toolbox/releases/latest' }), { action: 'deny' });
  assert.deepEqual(window.openHandler({ url: 'https://example.com/' }), { action: 'deny' });
  assert.deepEqual(window.openHandler({ url: 'http://github.com/x' }), { action: 'deny' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(inInstagram, ['https://www.instagram.com/sam/']);
  assert.deepEqual(fake.opened, ['https://github.com/cel3bi/Insta-Toolbox/releases/latest']);
  assert.deepEqual(watchLinkTarget('javascript:alert(1)'), { kind: 'deny' });

  const close = cancellable();
  window.events.close(close);
  assert.equal(close.prevented, true, 'after setup, closing hides to the tray');
  assert.equal(window.hidden, true);
  hide = false;
  const quit = cancellable();
  window.events.close(quit);
  assert.equal(quit.prevented, false);

  const loads = [];
  createWatchWindow({ BrowserWindow: fake.FakeBrowserWindow, shell: fake.shell, load: (target) => { loads.push(target); return Promise.resolve(); } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(loads.length, 1, 'the app\'s startup recovery can load it');
});

test('the Watch preload exposes only a chrome-like bridge to the main process', async () => {
  const source = await readFile(repoFile('desktop/watch-dashboard-preload.cjs'), 'utf8');
  assert.doesNotMatch(source, /require\('(?!electron')/);
  assert.doesNotMatch(source, /exposeInMainWorld\([^)]*ipcRenderer\)/);
  const exposed = {};
  const invoked = [];
  const ipcListeners = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      invoke: async (channel, message) => { invoked.push([channel, message]); return { ok: true, value: 1 }; },
      on: (channel, listener) => { ipcListeners[channel] = listener; },
    },
  };
  // Run the preload as CommonJS in this realm, with a fake Electron.
  const preload = vm.runInThisContext(`(function (require) {\n${source}\n})`, { filename: 'watch-dashboard-preload.cjs' });
  preload((name) => { assert.equal(name, 'electron'); return electron; });
  assert.deepEqual(Object.keys(exposed), ['instaToolboxDesktop']);
  const api = exposed.instaToolboxDesktop;
  assert.equal(api.kind, 'desktop');
  assert.deepEqual(Object.keys(api).sort(), ['kind', 'onShowSection', 'runtime', 'storage']);
  assert.deepEqual(await api.runtime.sendMessage({ type: 'watch:command', command: 'snapshot', args: { a: 1 }, extra: 'x' }), { ok: true, value: 1 });
  assert.deepEqual(invoked, [[MESSAGE_CHANNEL, { type: 'watch:command', command: 'snapshot', args: { a: 1 } }]]);
  assert.deepEqual(await api.runtime.sendMessage({ type: 'toolbox:open-tab', url: 'https://example.com/' }), { ok: false, error: 'Unknown message.' });
  await api.runtime.sendMessage({ type: 'watch:command', command: 'markSeen', args: ['x'] });
  assert.deepEqual(invoked.at(-1)[1].args, {});
  assert.equal(invoked.length, 2);

  const heard = [];
  api.storage.onChanged.addListener((changes, area) => heard.push([changes, area]));
  api.storage.onChanged.addListener(() => { throw new Error('one bad listener'); });
  api.storage.onChanged.addListener('not a function');
  ipcListeners[CHANGED_CHANNEL]();
  assert.deepEqual(heard, [[{ 'watch5:desktop:meta': {} }, 'local']]);
});

test('the app opens on Watch in production, and smoke tests stay on the classic workspace', async () => {
  const main = await readFile(repoFile('desktop/main.mjs'), 'utf8');
  // Smoke mode creates the classic window and runs the smoke test before Watch is set up.
  const smoke = main.indexOf('if (DESKTOP_SMOKE_TEST) {\n      const window = createWindow();\n      await runDesktopSmokeTest(window);');
  assert.ok(smoke > 0);
  assert.ok(smoke < main.indexOf('await installWatchDesktopSafely()'));
  assert.match(main, /if \(!watchDesktop\?\.startHidden\) showHomeWindow\(\);/);
  assert.match(main, /if \(watchDesktop\?\.ready\) return watchDesktop\.openWatchWindow\(\);\n {2}return showProductionWindow\(\);/,
    'the classic workspace is the fallback when Watch cannot start');
  // A second launch shows the app; one carrying a notification's address
  // opens that Watch section (desktop-notifications.test.js).
  assert.match(main, /app\.on\('second-instance', \(_event, argv\) => \{\n {4}if \(DESKTOP_SMOKE_TEST \|\| !app\.isReady\(\)\) return;\n {4}openFromNotification\(sectionFromArgv\(argv\)\);/);
  assert.match(main, /if \(section && watchDesktop\?\.ready\) return watchDesktop\.openSection\(section\);\n {2}return showHomeWindow\(\);/);
  assert.match(main, /openMainWindow: showProductionWindow/, 'the classic workspace stays reachable from the tray and menu');
  // The protocol's confinement already serves the dashboard from the app folder.
  const root = path.resolve('app-root');
  const target = path.resolve(root, new URL(WATCH_PAGE_URL).pathname.replace(/^\/+/, ''));
  assert.ok(target.startsWith(`${root}${path.sep}`));
  const packageJson = JSON.parse(await readFile(repoFile('package.json'), 'utf8'));
  for (const file of ['browser-extension/dashboard.html', 'browser-extension/dashboard.css', 'browser-extension/dashboard.js', 'browser-extension/dashboard-model.js']) {
    assert.ok(packageJson.build.files.includes(file), `${file} ships in the app`);
  }
  assert.ok(packageJson.build.files.includes('desktop/**/*'), 'the preload ships in the app');
  const desktop = await readFile(repoFile('desktop/watch-desktop.mjs'), 'utf8');
  assert.doesNotMatch(desktop, /'Watch history'/, 'the history window is no longer in a menu');
  assert.match(desktop, /isFromWatchPage\(event, watchWindow\)/);
});
