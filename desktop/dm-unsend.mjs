// DM Unsend in the desktop app: pick chats, choose what to remove, confirm,
// and the app does it in its own Instagram page.
//
// - The engine is the Tampermonkey toolbox's own (extension/action-labels.js
//   and the files it works with), run in an isolated world of the page, so
//   there is one audited copy of the code that finds, unsends and verifies a
//   message. This module opens each chat, starts the engine, follows its
//   progress and keeps the result.
// - Chats are worked through one at a time, by Instagram's own chat ID. If
//   Instagram opens a different chat, that chat is skipped untouched.
// - Before the first chat the signed-in account is checked the way Live Like
//   Me checks it. A sign-out, a security check or a block stops everything.
// - Only removals the engine verified are counted. An uncertain one is
//   reported as such, never counted.
// - Message text never leaves the page: progress carries counts and the
//   engine's status words only.
//
// Electron objects come in as arguments, so this runs under plain Node in
// tests with fakes.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { asWatchError, describeError } from '../extension/watch/errors.js';
import { INSTAGRAM_HOME, pageProblemForUrl, withTimeout } from './live-executor.mjs';

export const UNSEND_WORLD_ID = 1718;
// In load order: each file uses the ones before it.
export const ENGINE_FILES = Object.freeze([
  'extension/action-labels.js',
  'extension/content-instagram.js',
  'extension/instagram-viewer.js',
  'extension/own-reactions.js',
  'extension/reaction-cleanup.js',
]);
export const UNSEND_WHAT = Object.freeze(['all', 'newest', 'oldest', 'reactions']);
export const MAX_CHATS = 50;
export const MAX_COUNT = 5_000;
export const CONFIRM_WORD = 'unsend';

const MINUTE = 60_000;
const LOAD_TIMEOUT_MS = 45_000;
const SCRIPT_TIMEOUT_MS = 20_000;
const READY_TIMEOUT_MS = 45_000;
const READY_POLL_MS = 700;
const SETTLE_MS = 1_500;
const POLL_MS = 1_000;
// The engine always moves or ends; this only catches a page that froze.
const STALL_MS = 10 * MINUTE;
const STOP_WAIT_MS = 45_000;
const MISSED_POLLS = 5;
// A whole long chat may take hours. The engine refuses to start another
// message after this.
const PLAN_MS = 12 * 60 * MINUTE;
// The reaction engine allows 20 minutes per review.
const REACTION_PLAN_MS = 19 * MINUTE;
const BETWEEN_CHATS_MS = [2_000, 4_000];
const ACTIVE = new Set(['preparing', 'running', 'waiting', 'stopping']);

const CHAT_ID = /^\d{5,40}$/;
const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function chatUrl(fbid) {
  if (!CHAT_ID.test(String(fbid ?? ''))) throw new Error('Not a chat ID.');
  return `${INSTAGRAM_HOME}direct/t/${fbid}/`;
}

// The chat ID in an Instagram address, or '' when it is not a chat.
export function chatIdFromUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    return '';
  }
  if (url.origin !== 'https://www.instagram.com') return '';
  const id = url.pathname.match(/^\/direct\/t\/(\d+)\/?$/)?.[1] || '';
  return CHAT_ID.test(id) ? id : '';
}

// What the page asked for, checked. Throws in plain words.
export function cleanUnsendRequest(raw) {
  const request = isPlainObject(raw) ? raw : {};
  const what = String(request.what || '');
  if (!UNSEND_WHAT.includes(what)) throw new Error('Choose what to remove.');
  const seen = new Set();
  const chats = [];
  for (const entry of Array.isArray(request.chats) ? request.chats : []) {
    const fbid = String(entry?.fbid ?? '');
    if (!CHAT_ID.test(fbid) || seen.has(fbid)) continue;
    seen.add(fbid);
    chats.push({ fbid, label: String(entry.label || '').slice(0, 120) || `Chat ${fbid}` });
  }
  if (!chats.length) throw new Error('Choose at least one chat.');
  if (chats.length > MAX_CHATS) throw new Error(`Choose up to ${MAX_CHATS} chats at a time.`);
  const counted = what === 'newest' || what === 'oldest';
  const count = Number(request.count);
  if (counted && !(Number.isSafeInteger(count) && count >= 1 && count <= MAX_COUNT)) {
    throw new Error(`Choose a number of messages from 1 to ${MAX_COUNT.toLocaleString('en-US')}.`);
  }
  if (request.confirm !== CONFIRM_WORD) throw new Error('Unsending needs your confirmation.');
  return { what, count: counted ? count : null, reactions: what === 'reactions' || request.reactions === true, chats };
}

// --- Page scripts. Each answers with plain data; none returns message text. ---

const call = (source, ...args) => `(${source})(${args.map((arg) => JSON.stringify(arg)).join(', ')})`;

export const PAGE = Object.freeze({
  loaded: () => call('() => Boolean(globalThis.InstaToolboxDmThreadUnsender && globalThis.InstaToolboxReactionCleanup)'),
  inspect: () => call(`() => {
    const value = globalThis.InstaToolboxDmThreadUnsender.inspect();
    return { ready: value.ready === true, reason: String(value.reason || ''), threadId: String(value.threadId || '') };
  }`),
  // The name Instagram shows at the top of the open chat.
  title: () => call(`() => {
    const nodes = document.querySelectorAll('[data-pagelet="IGDInboxHeaderOffMsys"] h2');
    return nodes.length === 1 ? String(nodes[0].textContent || '').trim().slice(0, 80) : '';
  }`),
  startMessages: ({ fbid, scope, limit }) => call(`(threadId, scope, limit, ms) => {
    const engine = globalThis.InstaToolboxDmThreadUnsender;
    const plan = engine.createPlan({ threadId, scope, limit, speed: 'standard', expiresAt: Date.now() + ms });
    if (!plan) return { started: false, reason: 'The run could not be prepared.' };
    void engine.start({ plan, minDelayMs: 1000, maxDelayMs: 2000 }).catch(() => {});
    return { started: true };
  }`, fbid, scope, limit, PLAN_MS),
  startReactions: ({ fbid, username }) => call(`(threadId, username, ms) => {
    const viewer = globalThis.InstaToolboxInstagramViewer;
    const seen = viewer.inspect();
    if (!seen.accountVerified || !seen.usable || seen.restriction || seen.threadId !== threadId
      || (username && seen.accountId !== username)) {
      return { started: false, reason: 'Instagram did not show which account is signed in, so reactions were left alone.' };
    }
    const plan = globalThis.InstaToolboxOwnReactions.createPlan({
      threadId, accountUsername: seen.accountId, expiresAt: Date.now() + ms, limit: null,
    });
    if (!plan) return { started: false, reason: 'Reaction cleanup could not be prepared.' };
    const cleanup = globalThis.InstaToolboxReactionCleanup.create({
      inspectContext: () => viewer.inspect({ reactionDialog: true }),
    });
    globalThis.instaToolboxAppReactions = cleanup;
    void cleanup.start({ plan }).catch(() => {});
    return { started: true };
  }`, fbid, username, REACTION_PLAN_MS),
  progress: (kind) => call(`(kind) => {
    const runner = kind === 'reactions' ? globalThis.instaToolboxAppReactions : globalThis.InstaToolboxDmThreadUnsender;
    if (!runner) return null;
    const now = runner.snapshot();
    const session = globalThis.InstaToolboxInstagramInspector.inspectSession();
    return {
      status: String(now.status || ''),
      removed: Number(kind === 'reactions' ? now.removed : now.processed) || 0,
      uncertain: Number(now.uncertain) || 0,
      failed: Number(now.failed) || 0,
      message: String(now.message || '').slice(0, 200),
      signedOut: session.sessionExpired === true,
      challenge: session.challenge === true,
      blocked: session.actionBlocked === true,
      limited: session.rateLimited === true,
    };
  }`, kind),
  stop: () => call(`() => {
    const stopped = [globalThis.InstaToolboxDmThreadUnsender, globalThis.instaToolboxAppReactions]
      .map((runner) => runner?.stop?.() === true);
    return stopped.includes(true);
  }`),
});

// A problem that ends the whole run, not only this chat.
export function runProblem(progress) {
  if (progress?.signedOut) return 'Instagram signed you out. Sign in in the Instagram tab, then start again.';
  if (progress?.challenge) return 'Instagram asked you to confirm your account. Do that in the Instagram tab, then start again.';
  if (progress?.blocked) return 'Instagram blocked this for now. Wait a day before you try again.';
  if (progress?.limited) return 'Instagram asked you to slow down. Wait a few hours before you try again.';
  return '';
}

const plural = (count, one, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

export function runSummary(run) {
  const parts = [];
  if (run.what !== 'reactions') parts.push(`${plural(run.removed, 'message')} unsent`);
  if (run.reactions) parts.push(`${plural(run.reactionsRemoved, 'reaction')} removed`);
  const problems = run.chats.filter((chat) => chat.state === 'problem').length;
  return `${parts.join(', ')}${problems ? `. ${plural(problems, 'chat needs', 'chats need')} a look` : ''}.`;
}

export function createDmUnsend({
  // Returns the Instagram page holder ({ webContents, isDestroyed }), made
  // when needed. { create: false } answers null when there is none.
  getWindow,
  // Null when the right account is signed in, or { kind, reason }.
  checkAccount,
  // Watch's store: the owner's username, and a note so Watch doesn't report
  // the messages removed here as news.
  store,
  // Why the page is taken by something else, or ''.
  busyReason = () => '',
  appRoot,
  readSource = (file) => readFile(path.join(appRoot, file), 'utf8'),
  Notification = null,
  onNotificationClick = () => {},
  onChange = () => {},
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  random = Math.random,
  log = () => {},
}) {
  if (typeof getWindow !== 'function' || typeof checkAccount !== 'function') {
    throw new TypeError('createDmUnsend needs getWindow and checkAccount');
  }
  let run = null;
  let active = false;
  let stopping = false;
  let disposed = false;
  let engineCode = null;

  const changed = () => { try { onChange(); } catch { /* a screen never breaks a run */ } };

  function snapshot() {
    return {
      available: true,
      running: active,
      stopping: active && stopping,
      run: run ? { ...structuredClone(run), summary: runSummary(run) } : null,
    };
  }

  function contents() {
    const window = getWindow();
    if (!window || window.isDestroyed?.()) throw new Error('The Instagram page is not open.');
    return window.webContents;
  }

  const evaluate = (webContents, code) => withTimeout(
    webContents.executeJavaScriptInIsolatedWorld(UNSEND_WORLD_ID, [{ code }]),
    SCRIPT_TIMEOUT_MS,
    'The Instagram page did not answer.',
  );

  async function loadEngine(webContents) {
    if (await evaluate(webContents, PAGE.loaded())) return;
    engineCode ||= (await Promise.all(ENGINE_FILES.map((file) => readSource(file)))).join('\n;\n');
    await evaluate(webContents, `${engineCode}\n;true`);
    if (!await evaluate(webContents, PAGE.loaded())) throw new Error('The unsend tool did not load in the Instagram page.');
  }

  async function markForWatch(fbid) {
    try {
      await store?.transact(['meta'], ({ meta }) => {
        const cutoff = now() - 24 * 60 * MINUTE;
        meta.recentUnsends = Object.fromEntries(Object.entries(meta.recentUnsends || {}).filter(([, at]) => at > cutoff));
        meta.recentUnsends[fbid] = now();
      });
    } catch (error) {
      log(`DM Unsend could not tell Watch about a chat: ${error?.message || error}`);
    }
  }

  // Opens the chat and waits until its messages are on the page.
  async function openChat(webContents, chat) {
    run.message = `Opening ${chat.label}.`;
    await withTimeout(webContents.loadURL(chatUrl(chat.fbid)), LOAD_TIMEOUT_MS, 'The chat took too long to load.');
    const deadline = now() + READY_TIMEOUT_MS;
    let reason = 'The chat did not finish loading.';
    while (!stopping) {
      const problem = pageProblemForUrl(webContents.getURL());
      if (problem) return { stopAll: problem.reason };
      try {
        await loadEngine(webContents);
        const seen = await evaluate(webContents, PAGE.inspect());
        if (seen?.ready && seen.threadId === chat.fbid) {
          await wait(SETTLE_MS);
          return { ready: true };
        }
        if (seen?.ready) return { problem: 'Instagram opened a different chat, so nothing was removed.' };
        if (seen?.reason) reason = seen.reason;
      } catch (error) {
        reason = String(error?.message || error);
      }
      if (now() >= deadline) return { problem: reason };
      await wait(READY_POLL_MS);
    }
    return { stopped: true };
  }

  // Follows one engine run in the page to its end.
  async function follow(webContents, chat, kind) {
    const field = kind === 'reactions' ? 'reactionsRemoved' : 'removed';
    const chatField = kind === 'reactions' ? 'reactions' : 'removed';
    let last = null;
    let lastMove = now();
    let missed = 0;
    let stopAsked = 0;
    for (;;) {
      let progress = null;
      try {
        progress = await evaluate(webContents, PAGE.progress(kind));
      } catch { /* counted below */ }
      if (!progress) {
        missed += 1;
        // A reload or another page wiped the run.
        if (missed >= MISSED_POLLS) return { problem: 'The Instagram page changed while this was running. Check the chat before you start again.' };
      } else {
        missed = 0;
        const added = Math.max(0, progress.removed - chat[chatField]);
        if (added) {
          chat[chatField] += added;
          run[field] += added;
        }
        const key = `${progress.status}|${progress.removed}|${progress.message}`;
        if (key !== last) {
          last = key;
          lastMove = now();
          run.message = progress.message;
        }
        const problem = runProblem(progress);
        if (!ACTIVE.has(progress.status)) {
          if (problem) return { stopAll: problem };
          if (progress.status === 'completed') return { done: true };
          if (progress.status === 'stopped') return { stopped: true };
          return { problem: progress.message || 'This chat needs a look.' };
        }
      }
      if (stopping) {
        if (!stopAsked) {
          stopAsked = now();
          await evaluate(webContents, PAGE.stop()).catch(() => {});
        } else if (now() - stopAsked > STOP_WAIT_MS) {
          await leavePage(webContents);
          return { stopped: true };
        }
      } else if (now() - lastMove > STALL_MS) {
        await leavePage(webContents);
        return { problem: 'The chat stopped responding.' };
      }
      await wait(POLL_MS);
    }
  }

  // Leaving the page ends whatever still runs in it.
  const leavePage = (webContents) => withTimeout(webContents.loadURL(`${INSTAGRAM_HOME}direct/inbox/`), LOAD_TIMEOUT_MS, 'slow').catch(() => {});

  async function runChat(webContents, chat, username) {
    const opened = await openChat(webContents, chat);
    if (!opened.ready) return opened;
    await markForWatch(chat.fbid);
    if (run.what !== 'reactions') {
      const started = await evaluate(webContents, PAGE.startMessages({ fbid: chat.fbid, scope: run.what, limit: run.count }));
      if (!started?.started) return { problem: started?.reason || 'The run could not start.' };
      const outcome = await follow(webContents, chat, 'messages');
      await markForWatch(chat.fbid);
      if (!outcome.done || !run.reactions || stopping) return outcome;
    }
    run.message = 'Checking your reactions.';
    const started = await evaluate(webContents, PAGE.startReactions({ fbid: chat.fbid, username }));
    if (!started?.started) return { problem: started?.reason || 'Reactions could not be checked.' };
    return follow(webContents, chat, 'reactions');
  }

  function notify() {
    try {
      if (!Notification?.isSupported?.()) return;
      const note = new Notification({
        title: run.state === 'done' ? 'DM Unsend finished' : 'DM Unsend stopped',
        body: run.problem || runSummary(run),
      });
      note.on?.('click', () => onNotificationClick());
      note.show();
    } catch (error) {
      log(`DM Unsend could not show a notification: ${error?.message || error}`);
    }
  }

  async function loop() {
    let webContents = null;
    let asked = false;
    try {
      const username = String((await store?.read('meta'))?.owner?.username || '');
      webContents = contents();
      webContents.setBackgroundThrottling?.(false);
      for (const [index, chat] of run.chats.entries()) {
        if (stopping) break;
        if (index) await wait(BETWEEN_CHATS_MS[0] + Math.floor(random() * (BETWEEN_CHATS_MS[1] - BETWEEN_CHATS_MS[0])));
        if (stopping) break;
        chat.state = 'running';
        changed();
        let outcome;
        try {
          outcome = await runChat(webContents, chat, username);
        } catch (error) {
          outcome = { problem: String(error?.message || error).slice(0, 200) };
        }
        if (outcome.stopAll) {
          chat.state = 'problem';
          chat.note = outcome.stopAll;
          run.problem = outcome.stopAll;
          break;
        }
        if (outcome.stopped) {
          chat.state = 'stopped';
          asked = true;
          // The page stopped by itself (someone opened another page in it).
          if (!stopping) {
            chat.state = 'problem';
            chat.note = 'The Instagram page moved to another chat, so this one was left.';
          }
        } else if (outcome.problem) {
          chat.state = 'problem';
          chat.note = outcome.problem;
        } else {
          chat.state = 'done';
        }
        changed();
      }
    } catch (error) {
      run.problem = String(error?.message || error).slice(0, 200);
    } finally {
      for (const chat of run.chats) if (chat.state === 'waiting' || chat.state === 'running') chat.state = 'skipped';
      const stoppedByYou = stopping && (asked || run.chats.some((chat) => chat.state === 'skipped'));
      run.state = run.problem ? 'problem' : stoppedByYou ? 'stopped' : 'done';
      run.finishedAt = now();
      run.message = '';
      active = false;
      stopping = false;
      try {
        if (webContents && !webContents.isDestroyed?.()) webContents.setBackgroundThrottling?.(true);
      } catch { /* the page is gone */ }
      changed();
      // Stopping it yourself needs no notification.
      if (!disposed && !stoppedByYou) notify();
    }
  }

  return Object.freeze({
    snapshot,
    async start(raw) {
      if (active) throw new Error('DM Unsend is already running.');
      const request = cleanUnsendRequest(raw);
      const busy = busyReason();
      if (busy) throw new Error(busy);
      active = true;
      stopping = false;
      try {
        let problem;
        try {
          problem = await checkAccount();
        } catch (error) {
          throw new Error(describeError(asWatchError(error)));
        }
        if (problem) throw new Error(problem.reason);
      } catch (error) {
        active = false;
        throw error;
      }
      run = {
        state: 'running',
        what: request.what,
        count: request.count,
        reactions: request.reactions,
        startedAt: now(),
        finishedAt: 0,
        message: 'Starting.',
        problem: '',
        removed: 0,
        reactionsRemoved: 0,
        chats: request.chats.map((chat) => ({ ...chat, state: 'waiting', removed: 0, reactions: 0, note: '' })),
      };
      changed();
      void loop();
      return snapshot();
    },
    stop() {
      if (active && !stopping) {
        stopping = true;
        run.message = 'Stopping after the current message.';
        changed();
      }
      return snapshot();
    },
    // The chat open in the Instagram tab, for chats Watch has not listed.
    async openChat() {
      if (active) throw new Error('DM Unsend is using the Instagram tab.');
      const window = getWindow({ create: false });
      const fbid = window && !window.isDestroyed?.() ? chatIdFromUrl(window.webContents.getURL()) : '';
      if (!fbid) throw new Error('Open a chat in the Instagram tab first, then come back here.');
      const title = await evaluate(window.webContents, PAGE.title()).catch(() => '');
      return { fbid, label: title ? String(title) : `Chat ${fbid}` };
    },
    get running() { return active; },
    dispose() {
      disposed = true;
      if (active) stopping = true;
    },
  });
}
