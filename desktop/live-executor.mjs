// Live Like Me (app): the click layer, run in the app's Instagram page.
//
// - The main process navigates: webContents.loadURL to the profile
//   (https://www.instagram.com/<username>/) or the post (/p/<shortcode>/),
//   then waits for the load plus a settle delay the runner chose.
// - The page part runs in an isolated world (executeJavaScriptInIsolatedWorld)
//   from extension/live/page-actions.js: it checks the page, clicks one exact
//   control and confirms the change. The page's own scripts never see it, and
//   it never reads tokens or headers.
// - Before each action the signed-in account is checked the way Watch checks
//   it: Watch's own read of the Instagram home page (shared with the window's
//   session, cached for 20 minutes). A sign-out or a different account pauses
//   the routine instead of acting for the wrong account. No cookie, token or
//   header is read.
// - Background throttling is off while the routine runs, so a hidden window
//   keeps its timers; it is restored when the routine stops.
//
// Electron objects come in as arguments, so this runs under plain Node in
// tests with fakes.

import { buildActionScript, normalizePageResult } from '../extension/live/page-actions.js';
import { asWatchError } from '../extension/watch/errors.js';

export const LIVE_WORLD_ID = 1717;
export const INSTAGRAM_HOME = 'https://www.instagram.com/';
const LOAD_TIMEOUT_MS = 45_000;
const SCRIPT_TIMEOUT_MS = 30_000;

const USERNAME = /^[a-z0-9._]{1,30}$/;
const SHORTCODE = /^[A-Za-z0-9_-]{5,40}$/;

export function profileUrl(username) {
  const name = String(username ?? '').trim().toLowerCase();
  if (!USERNAME.test(name)) throw new Error('Not a username.');
  return `${INSTAGRAM_HOME}${name}/`;
}

export function postUrl(shortcode) {
  const code = String(shortcode ?? '');
  if (!SHORTCODE.test(code)) throw new Error('Not a post shortcode.');
  return `${INSTAGRAM_HOME}p/${code}/`;
}

// Where Instagram sent the window, in the executor's words.
export function pageProblemForUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    return { kind: 'failed', reason: 'The Instagram tab has no page.' };
  }
  if (url.origin !== 'https://www.instagram.com') return { kind: 'failed', reason: 'The Instagram tab left Instagram.' };
  const path = url.pathname.toLowerCase();
  if (/^\/(?:challenge|auth_platform|accounts\/suspended|accounts\/disabled)(?:\/|$)/.test(path)) {
    return { kind: 'challenge', reason: 'Instagram asked you to confirm your account.' };
  }
  if (/^\/accounts\/login(?:\/|$)/.test(path)) return { kind: 'signed-out', reason: 'Instagram showed its sign-in page.' };
  return null;
}

export function withTimeout(promise, ms, message) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// The account check, from Watch's Instagram client and store. It answers
// null when the routine may act, or a problem in the executor's words. A rate
// limit or a used-up hourly budget is thrown, so the routine waits with Watch.
export function accountCheckFor({ client, store }) {
  const otherAccount = { kind: 'signed-out', reason: 'A different account is signed in to the Instagram tab.' };
  return async () => {
    try {
      const owner = String((await store.read('meta'))?.owner?.id || '');
      const current = await client.session();
      return !owner || current?.viewerId === owner ? null : otherAccount;
    } catch (error) {
      const failed = asWatchError(error);
      if (failed.kind === 'signed-out') return { kind: 'signed-out', reason: 'The Instagram tab is signed out.' };
      if (failed.kind === 'account-changed') return otherAccount;
      if (failed.kind === 'challenge') return { kind: 'challenge', reason: 'Instagram asked you to confirm your account.' };
      throw failed;
    }
  };
}

export function createLiveExecutor({
  // Returns the Instagram BrowserWindow, creating it (hidden) when needed.
  getWindow,
  // Brings Instagram forward (its tab, or its pop-out window).
  showWindow = () => {},
  // () => null when the signed-in account is the one Live Like Me works for,
  // or { kind, reason } when it is not (see accountCheckFor).
  checkAccount,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  loadTimeoutMs = LOAD_TIMEOUT_MS,
  scriptTimeoutMs = SCRIPT_TIMEOUT_MS,
}) {
  if (typeof getWindow !== 'function') throw new TypeError('createLiveExecutor needs getWindow');
  if (typeof checkAccount !== 'function') throw new TypeError('createLiveExecutor needs checkAccount');
  let active = false;

  function contents() {
    const window = getWindow();
    if (!window || window.isDestroyed?.()) throw new Error('The Instagram page is not open.');
    return window.webContents;
  }

  async function run(action, args, target, settleMs) {
    let url;
    try {
      url = target();
    } catch (error) {
      return { ok: false, kind: 'failed', reason: String(error?.message || error).slice(0, 200) };
    }
    // A rate limit or used-up budget here is thrown on to the routine.
    const problem = await checkAccount();
    if (problem) return { ok: false, kind: problem.kind, reason: problem.reason };
    try {
      const webContents = contents();
      if (active) webContents.setBackgroundThrottling?.(false);
      await withTimeout(webContents.loadURL(url), loadTimeoutMs, 'The page took too long to load.');
      await wait(Math.max(0, Number(settleMs) || 0));
      const problem = pageProblemForUrl(webContents.getURL());
      if (problem) return { ok: false, ...problem };
      const answer = await withTimeout(
        webContents.executeJavaScriptInIsolatedWorld(LIVE_WORLD_ID, [{ code: buildActionScript(action, args) }]),
        scriptTimeoutMs,
        'The page did not answer in time.',
      );
      return normalizePageResult(answer);
    } catch (error) {
      return { ok: false, kind: 'failed', reason: String(error?.message || error || 'The action failed.').slice(0, 200) };
    }
  }

  return Object.freeze({
    follow: ({ username, settleMs }) => run('follow', { username }, () => profileUrl(username), settleMs),
    unfollow: ({ username, settleMs }) => run('unfollow', { username }, () => profileUrl(username), settleMs),
    like: ({ shortcode, username, settleMs }) => run('like', { shortcode, username }, () => postUrl(shortcode), settleMs),
    // Background throttling is off while the routine runs.
    setActive(value) {
      active = value === true;
      try {
        const window = getWindow({ create: false });
        if (window && !window.isDestroyed?.()) window.webContents.setBackgroundThrottling?.(!active);
      } catch { /* the window comes back with throttling on */ }
    },
    get active() { return active; },
    show: () => showWindow(),
  });
}
