import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import {
  FIRST_CHECK_DELAY_MS, RELEASES_PAGE, UPDATE_CHECK_INTERVAL_MS, cleanVersion, createUpdateLogger, createUpdater,
  loadAutoUpdater, scrubPaths,
} from '../desktop/watch-updater.mjs';

class FakeAutoUpdater extends EventEmitter {
  constructor({ check = async () => ({ downloadPromise: Promise.resolve() }) } = {}) {
    super();
    this.checks = 0;
    this.downloads = 0;
    this.installs = [];
    this.check = check;
  }
  checkForUpdates() { this.checks += 1; return this.check(); }
  downloadUpdate() { this.downloads += 1; return Promise.resolve(); }
  quitAndInstall(...args) { this.installs.push(args); }
}

function fakeTimers() {
  const scheduled = [];
  return {
    scheduled,
    timers: {
      setTimeout: (fn, ms) => { const entry = { kind: 'timeout', fn, ms }; scheduled.push(entry); return entry; },
      clearTimeout: (entry) => { if (entry) entry.cleared = true; },
      setInterval: (fn, ms) => { const entry = { kind: 'interval', fn, ms }; scheduled.push(entry); return entry; },
      clearInterval: (entry) => { if (entry) entry.cleared = true; },
    },
  };
}

function fakeNotifications() {
  const shown = [];
  class FakeNotification {
    static isSupported() { return true; }
    constructor(options) { this.options = options; this.handlers = {}; }
    on(name, handler) { this.handlers[name] = handler; }
    show() { shown.push(this); }
  }
  return { shown, FakeNotification };
}

function setup(options = {}) {
  const autoUpdater = options.autoUpdater || new FakeAutoUpdater();
  const clock = fakeTimers();
  const notes = fakeNotifications();
  const changes = [];
  const lines = [];
  const calls = [];
  const updater = createUpdater({
    autoUpdater,
    version: '5.0.0',
    platform: 'win32',
    Notification: notes.FakeNotification,
    onChange: (state) => changes.push(state),
    onNotificationClick: () => calls.push('open-watch'),
    beforeInstall: () => calls.push('before-install'),
    timers: clock.timers,
    log: (line) => lines.push(line),
    ...options,
  });
  return { autoUpdater, clock, notes, changes, lines, calls, updater };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('Windows: checks on start and every 6 hours, downloads in the background, installs on restart', async () => {
  const { autoUpdater, clock, notes, changes, calls, updater } = setup();
  assert.deepEqual(updater.snapshot(), { version: '5.0.0', latest: '', available: false, ready: false, download: null });
  updater.start();
  assert.equal(autoUpdater.autoDownload, true);
  assert.equal(autoUpdater.autoInstallOnAppQuit, true);
  assert.equal(autoUpdater.allowPrerelease, false);
  assert.equal(autoUpdater.allowDowngrade, false);
  assert.equal(typeof autoUpdater.logger.error, 'function');
  assert.deepEqual(clock.scheduled.map((entry) => [entry.kind, entry.ms]), [['timeout', FIRST_CHECK_DELAY_MS], ['interval', UPDATE_CHECK_INTERVAL_MS]]);
  assert.equal(UPDATE_CHECK_INTERVAL_MS, 6 * 60 * 60 * 1000);
  clock.scheduled[0].fn();
  clock.scheduled[1].fn();
  await tick();
  assert.equal(autoUpdater.checks, 1, 'overlapping checks share one request');
  clock.scheduled[1].fn();
  await tick();
  assert.equal(autoUpdater.checks, 2);

  assert.throws(() => updater.install(), /No update is ready/);
  autoUpdater.emit('update-available', { version: '5.0.1' });
  assert.deepEqual(updater.snapshot(), { version: '5.0.0', latest: '5.0.1', available: true, ready: false, download: null });
  assert.equal(notes.shown.length, 0, 'nothing to say while it downloads');

  autoUpdater.emit('update-downloaded', { version: '5.0.1' });
  autoUpdater.emit('update-downloaded', { version: '5.0.1' });
  assert.deepEqual(updater.snapshot(), { version: '5.0.0', latest: '5.0.1', available: true, ready: true, download: null });
  assert.equal(notes.shown.length, 1, 'one notification per version');
  assert.deepEqual(notes.shown[0].options, { title: 'Insta Toolbox 5.0.1 is ready', body: 'It installs when you restart Insta Toolbox.' });
  notes.shown[0].handlers.click();
  assert.deepEqual(calls, ['open-watch']);
  assert.ok(changes.length >= 2);
  assert.equal(changes.at(-1).ready, true);

  // A later "not available" does not take back a downloaded update.
  autoUpdater.emit('update-not-available', { version: '5.0.1' });
  assert.equal(updater.snapshot().ready, true);

  assert.equal(updater.install(), true);
  assert.deepEqual(calls, ['open-watch', 'before-install']);
  assert.deepEqual(autoUpdater.installs, [[true, true]], 'silent install, then start again');

  updater.stop();
  assert.equal(clock.scheduled[0].cleared, true);
  assert.equal(clock.scheduled[1].cleared, true);
  assert.equal(autoUpdater.listenerCount('update-downloaded'), 0);
});

test('errors are logged without local paths and leave a way to update by hand', async () => {
  const drive = ['C:', 'Users', 'someone', 'AppData', 'Local', 'insta-toolbox-updater', 'pending', 'setup.exe'].join('\\');
  const home = ['', 'Users', 'someone', 'Library', 'Caches', 'insta-toolbox-updater'].join('/');
  const failing = new FakeAutoUpdater({ check: async () => { throw new Error(`Cannot download ${drive}: net::ERR_FAILED`); } });
  const { autoUpdater, lines, updater } = setup({ autoUpdater: failing });
  updater.start();
  const result = await updater.check();
  assert.equal(result.available, false);
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /someone|Users|AppData/);
  assert.match(lines[0], /^Insta Toolbox update failed: Cannot download <path>/);

  autoUpdater.emit('update-available', { version: '5.0.1' });
  autoUpdater.emit('error', new Error(`sha512 checksum mismatch in ${home}/x.exe`));
  assert.equal(updater.snapshot().download, RELEASES_PAGE);
  assert.doesNotMatch(lines.at(-1), /someone/);

  // electron-updater's own log goes to single console lines, paths taken out.
  const logged = [];
  const logger = createUpdateLogger((line) => logged.push(line));
  logger.info(`Update downloaded to\n${drive}`);
  logger.error(new Error(`failed at ${home}`));
  logger.debug('noise');
  assert.equal(logged.length, 2);
  assert.match(logged[0], /^Insta Toolbox update info: Update downloaded to <path>$/);
  assert.match(logged[1], /^Insta Toolbox update error: failed at <path>$/);
  for (const line of logged) assert.doesNotMatch(line, /\n|someone/);

  assert.equal(scrubPaths('see https://github.com/cel3bi/Insta-Toolbox/releases/latest'), 'see https://github.com/cel3bi/Insta-Toolbox/releases/latest');
  assert.equal(scrubPaths(`open ${['', '', 'server', 'share', 'file'].join('\\')} now`), 'open <path> now');
  assert.equal(scrubPaths('version 5.0.1 of 5.0.0'), 'version 5.0.1 of 5.0.0');
});

test('a rejected background download never goes unhandled', async () => {
  const rejected = Promise.reject(new Error('download failed'));
  const autoUpdater = new FakeAutoUpdater({ check: async () => ({ downloadPromise: rejected }) });
  const { updater } = setup({ autoUpdater });
  updater.start();
  await updater.check();
  await tick();
  assert.equal(autoUpdater.checks, 1);
});

test('with "Install updates automatically" off, Watch only links to the release', async () => {
  const { autoUpdater, notes, updater } = setup({ autoInstall: false });
  updater.start();
  assert.equal(autoUpdater.autoDownload, false);
  assert.equal(autoUpdater.autoInstallOnAppQuit, false);
  autoUpdater.emit('update-available', { version: 'v5.1.0' });
  assert.deepEqual(updater.snapshot(), { version: '5.0.0', latest: '5.1.0', available: true, ready: false, download: RELEASES_PAGE });
  assert.equal(notes.shown.length, 1);
  assert.equal(notes.shown[0].options.title, 'Insta Toolbox 5.1.0 is available');
  // Turned back on: the download starts and the link goes away.
  updater.setAutoInstall(true);
  await tick();
  assert.equal(autoUpdater.autoDownload, true);
  assert.equal(autoUpdater.downloads, 1);
  assert.equal(updater.snapshot().download, null);
  updater.setAutoInstall(true);
  await tick();
  assert.equal(autoUpdater.downloads, 1, 'no change, no second download');
});

test('macOS (unsigned): never installs, links to GitHub, and checks only while the setting is on', async () => {
  const { autoUpdater, clock, updater } = setup({ platform: 'darwin' });
  updater.start();
  assert.equal(autoUpdater.autoDownload, false);
  assert.equal(autoUpdater.autoInstallOnAppQuit, false);
  autoUpdater.emit('update-available', { version: '5.0.1' });
  assert.equal(updater.snapshot().download, RELEASES_PAGE);
  assert.equal(updater.snapshot().ready, false);
  updater.setAutoInstall(false);
  clock.scheduled[1].fn();
  await tick();
  assert.equal(autoUpdater.checks, 0);
  updater.setAutoInstall(true);
  clock.scheduled[1].fn();
  await tick();
  assert.equal(autoUpdater.checks, 1);
  assert.equal(autoUpdater.downloads, 0);
});

test('outside the packaged app nothing runs', async () => {
  const { autoUpdater, clock, updater } = setup({ enabled: false });
  assert.equal(updater.active, false);
  updater.start();
  assert.equal(clock.scheduled.length, 0);
  assert.equal(autoUpdater.listenerCount('update-available'), 0);
  assert.deepEqual(await updater.check(), { version: '5.0.0', latest: '', available: false, ready: false, download: null });
  assert.equal(autoUpdater.checks, 0);
  assert.throws(() => updater.install(), /No update is ready/);
  const none = createUpdater({ autoUpdater: null, version: '5.0.0' });
  assert.equal(none.active, false);
  none.start();
  none.setAutoInstall(false);
});

test('electron-updater loads from an ES module either way it is exposed', async () => {
  const instance = new FakeAutoUpdater();
  assert.equal(await loadAutoUpdater(async () => ({ autoUpdater: instance })), instance);
  assert.equal(await loadAutoUpdater(async () => ({ default: { autoUpdater: instance } })), instance);
  assert.equal(await loadAutoUpdater(async () => ({})), null);
  assert.equal(cleanVersion('v5.0.1'), '5.0.1');
  assert.equal(cleanVersion('5.0.1-beta.1'), '');
  assert.equal(cleanVersion(null), '');
});
