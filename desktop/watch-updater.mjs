// In-app updates from GitHub releases, through electron-updater.
//
// - Checks when the app starts and every 6 hours; only in the packaged app,
//   never in smoke tests or an unpackaged development run.
// - On Windows, with "Install updates automatically" on, the new version
//   downloads in the background and installs when the app restarts (or right
//   away from the Watch window's "Restart now"). With it off, Watch only says
//   a new version is out and links to GitHub.
// - On macOS the app is unsigned, and macOS refuses to install an unsigned
//   update, so Watch says a new version is out and links to GitHub.
// - electron-updater's log goes to single console.error lines, with local
//   file paths taken out.
//
// The updater object is passed in, so the state changes run under plain Node
// with a fake.

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60_000;
export const FIRST_CHECK_DELAY_MS = 15_000;
export const RELEASES_PAGE = 'https://github.com/cel3bi/Insta-Toolbox/releases/latest';
const VERSION = /^\d+\.\d+\.\d+$/;

export function cleanVersion(value) {
  const text = String(value ?? '').trim().replace(/^v/, '');
  return VERSION.test(text) ? text : '';
}

// Takes local file paths (Windows drive and UNC paths, and absolute Unix
// paths) out of a log line. Web addresses stay readable.
export function scrubPaths(text) {
  return String(text ?? '')
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>|]*/g, '<path>')
    .replace(/\\\\[^\s"'<>|]+/g, '<path>')
    .replace(/(?<![A-Za-z0-9:/.~-])\/[^\s"'<>|]+/g, '<path>');
}

export function createUpdateLogger(write = (line) => console.error(line)) {
  const line = (level) => (...parts) => {
    const text = parts.map((part) => (part instanceof Error ? part.message : String(part))).join(' ');
    write(`Insta Toolbox update ${level}: ${scrubPaths(text).replace(/\s+/g, ' ').trim().slice(0, 400)}`);
  };
  return { info: line('info'), warn: line('warn'), error: line('error'), debug: () => {} };
}

// electron-updater is CommonJS; this works from an ES module either way it is exposed.
export async function loadAutoUpdater(load = () => import('electron-updater')) {
  const loaded = await load();
  return loaded?.autoUpdater ?? loaded?.default?.autoUpdater ?? null;
}

export function createUpdater({
  autoUpdater,
  version,
  platform = process.platform,
  enabled = true,
  autoInstall = true,
  Notification = null,
  onChange = () => {},
  onNotificationClick = () => {},
  beforeInstall = () => {},
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
  log = (line) => console.error(line),
}) {
  const active = Boolean(enabled && autoUpdater);
  // Unsigned macOS builds cannot install updates: say so and link to GitHub.
  const linkOnly = platform === 'darwin';
  let auto = autoInstall !== false;
  let state = { version: cleanVersion(version) || String(version || ''), latest: '', available: false, ready: false, download: null };
  let checking = null;
  let firstCheck = null;
  let interval = null;
  let notifiedFor = '';
  const listeners = [];

  const snapshot = () => ({ ...state });
  const downloadLink = () => (linkOnly || !auto ? RELEASES_PAGE : null);
  const checksRun = () => active && (!linkOnly || auto);

  function set(patch) {
    state = { ...state, ...patch };
    try { onChange(snapshot()); } catch { /* the screen refresh is a nicety */ }
  }

  function notify(title, body) {
    if (!Notification?.isSupported?.()) return;
    try {
      const note = new Notification({ title, body });
      note.on?.('click', () => onNotificationClick());
      note.show();
    } catch { /* a notification is a nicety */ }
  }

  function configure() {
    if (!autoUpdater) return;
    autoUpdater.autoDownload = auto && !linkOnly;
    autoUpdater.autoInstallOnAppQuit = auto && !linkOnly;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
  }

  const handlers = {
    'update-available': (info) => {
      const latest = cleanVersion(info?.version);
      if (!latest || state.ready) return;
      set({ latest, available: true, download: downloadLink() });
      if (state.download && notifiedFor !== latest) {
        notifiedFor = latest;
        notify(`Insta Toolbox ${latest} is available`, 'Open Watch to download it from GitHub.');
      }
    },
    'update-not-available': () => {
      if (!state.ready) set({ available: false, download: null });
    },
    'update-downloaded': (info) => {
      const latest = cleanVersion(info?.version) || state.latest;
      set({ latest, available: true, ready: true, download: null });
      if (notifiedFor !== `ready:${latest}`) {
        notifiedFor = `ready:${latest}`;
        notify(`Insta Toolbox ${latest} is ready`, 'It installs when you restart Insta Toolbox.');
      }
    },
    error: (error) => {
      log(`Insta Toolbox update failed: ${scrubPaths(error?.message || error).replace(/\s+/g, ' ').slice(0, 300)}`);
      // A failed download still leaves the way to update by hand.
      if (state.available && !state.ready && !state.download) set({ download: RELEASES_PAGE });
    },
  };

  async function check() {
    if (!active) return snapshot();
    if (!checking) {
      checking = (async () => {
        try {
          const result = await autoUpdater.checkForUpdates();
          // The background download reports its own failure through 'error'.
          result?.downloadPromise?.catch?.(() => {});
        } catch (error) {
          handlers.error(error);
        } finally {
          checking = null;
        }
      })();
    }
    await checking;
    return snapshot();
  }

  return Object.freeze({
    get active() { return active; },
    snapshot,
    check,
    start() {
      if (!active || interval) return;
      configure();
      autoUpdater.logger = createUpdateLogger((line) => log(line));
      for (const [name, handler] of Object.entries(handlers)) {
        autoUpdater.on(name, handler);
        listeners.push([name, handler]);
      }
      firstCheck = timers.setTimeout(() => { if (checksRun()) void check(); }, FIRST_CHECK_DELAY_MS);
      interval = timers.setInterval(() => { if (checksRun()) void check(); }, UPDATE_CHECK_INTERVAL_MS);
    },
    stop() {
      if (firstCheck) timers.clearTimeout(firstCheck);
      if (interval) timers.clearInterval(interval);
      firstCheck = null;
      interval = null;
      for (const [name, handler] of listeners.splice(0)) autoUpdater?.removeListener?.(name, handler);
    },
    // The "Install updates automatically" setting.
    setAutoInstall(value) {
      const next = value !== false;
      if (next === auto) return;
      auto = next;
      configure();
      if (state.available && !state.ready) {
        set({ download: downloadLink() });
        if (auto && !linkOnly && active) {
          Promise.resolve().then(() => autoUpdater.downloadUpdate?.()).catch((error) => handlers.error(error));
        }
      }
    },
    // "Restart now": quit and install the downloaded update, then start again.
    install() {
      if (!active || !state.ready) throw new Error('No update is ready to install yet.');
      beforeInstall();
      autoUpdater.quitAndInstall(true, true);
      return true;
    },
  });
}
