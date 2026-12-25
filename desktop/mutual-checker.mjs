// Mutual Checker in the desktop app: type a username, see who doesn't follow
// back, who they don't follow back, and who is mutual.
//
// - Your own account needs no check: Watch already keeps both lists, and the
//   page compares them itself.
// - Someone Watch follows for you is answered from Watch's lists when both
//   were read whole in the last day. Anyone else is read live: the profile
//   page for the account ID, then both lists, 25 accounts a page, read again
//   until nothing new turns up (extension/watch/list-reader.js).
// - A check has its own hourly request allowance, so it doesn't wait behind
//   Watch's background reads. A slow-down answer stops the check and pauses
//   Watch too.
// - Only the last result is kept, in the app's own folder.

import { WatchError, asWatchError, describeError } from '../extension/watch/errors.js';
import { LIST_TYPES, readList } from '../extension/watch/list-reader.js';
import { cleanUsername, parseProfileHtml } from '../extension/watch/parsers.js';
import { backoffAfterLimit } from '../extension/watch/scheduler.js';

export const RESULT_KEY = 'mutual:last';
export const REQUESTS_PER_HOUR = 600;
export const FRESH_MS = 24 * 60 * 60_000;
// Long lists come back shuffled, so one pass misses about a third of them.
export const CHECK_PASSES = 8;
// A check that took longer than this ends with a notification.
export const NOTIFY_AFTER_MS = 15_000;

// "@name", "name" or a profile link, as a username; '' when it is neither.
export function usernameFromInput(raw) {
  const text = String(raw ?? '').trim();
  const link = text.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([^/?#]+)/i);
  return cleanUsername((link ? link[1] : text).replace(/^@/, '').toLowerCase());
}

// Two lists of { id, username }, compared by account ID.
export function compareLists(followers, following) {
  const byName = (a, b) => a.username.localeCompare(b.username);
  const followerIds = new Set(followers.map((account) => account.id));
  const followingIds = new Set(following.map((account) => account.id));
  return {
    notFollowingBack: following.filter((account) => !followerIds.has(account.id)).sort(byName),
    notFollowedBack: followers.filter((account) => !followingIds.has(account.id)).sort(byName),
    mutual: followers.filter((account) => followingIds.has(account.id)).sort(byName),
  };
}

const membersOf = (state) => Object.entries(state?.baseline?.members || {}).map(([id, member]) => ({ id, username: member.u }));

function noteFor(username, reads) {
  const notes = [];
  const partial = LIST_TYPES.filter((list) => !reads[list].whole);
  if (partial.length) {
    notes.push(`Instagram did not show all of @${username}'s ${partial.join(' and ')} list${partial.length > 1 ? 's' : ''}, so a few names here may be wrong.`);
  }
  const hidden = LIST_TYPES.reduce((sum, list) => sum + (reads[list].withheld || 0), 0);
  if (hidden) notes.push(`Instagram hides ${hidden.toLocaleString('en-US')} account${hidden === 1 ? '' : 's'} from these lists.`);
  return notes;
}

export function createMutualChecker({
  // A client of its own (see createInstagramClient), with its own budget.
  client,
  store,
  // A small key-value store for the last result.
  kv,
  now = Date.now,
  wait = (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', done);
      resolve();
    }
    signal?.addEventListener?.('abort', done, { once: true });
  }),
  Notification = null,
  onNotificationClick = () => {},
  onChange = () => {},
  log = () => {},
}) {
  if (!client || !store || !kv) throw new TypeError('createMutualChecker needs client, store and kv');
  let check = null;
  let controller = null;
  let result = null;
  let problem = null;

  const changed = () => { try { onChange(); } catch { /* a screen never breaks a check */ } };

  // The lists travel separately (readResult), so progress stays light.
  function snapshot() {
    return {
      available: true,
      running: Boolean(check),
      check: check ? structuredClone(check) : null,
      problem: problem ? { ...problem } : null,
      result: result ? {
        key: result.key, username: result.username, at: result.at, source: result.source, notes: result.notes,
      } : null,
    };
  }

  function makeResult({ username, id, at, source, followers, following, notes }) {
    return { key: `${id}-${at}`, username, id, at, source, notes, lists: compareLists(followers, following) };
  }

  // Watch's own whole lists for this person, when both are a day old or less.
  async function fromWatch(username) {
    const [meta, lists] = await Promise.all([store.read('meta'), store.read('lists')]);
    const person = [...(meta.owner ? [meta.owner] : []), ...(meta.people || [])]
      .find((entry) => cleanUsername(entry.username) === username);
    if (!person) return null;
    const own = person.id === meta.owner?.id;
    const states = LIST_TYPES.map((list) => lists[`${person.id}:${list}`]);
    if (!states.every((state) => state?.baseline)) return null;
    const at = Math.min(...states.map((state) => state.baseline.wholeAt || 0));
    if (!own && now() - at > FRESH_MS) return null;
    return makeResult({ username, id: person.id, at, source: 'watch',
      followers: membersOf(states[0]), following: membersOf(states[1]), notes: [] });
  }

  async function readWithWaits(options, signal) {
    let checkpoint = null;
    for (;;) {
      try {
        return await readList({
          ...options,
          client,
          signal,
          checkpoint,
          maxPasses: CHECK_PASSES,
          onCheckpoint: async (state) => {
            checkpoint = state;
            if (!state) return;
            check.found[options.list] = Object.keys(state.union).length;
            check.pass = state.pass;
          },
        });
      } catch (error) {
        const failed = asWatchError(error);
        if (failed.kind !== 'budget') throw failed;
        // The check's own allowance: carry on from the same page later.
        check.waitingUntil = now() + (failed.retryAfterMs || 60_000);
        await wait(Math.max(1_000, check.waitingUntil - now()), signal);
        check.waitingUntil = 0;
        if (signal.aborted) throw new WatchError('aborted', 'The check was stopped.');
      }
    }
  }

  async function readLive(username, signal) {
    const answer = await client.get(`/${username}/`, { expect: 'html', label: 'profile', signal });
    const profile = answer.notFound ? { exists: false } : parseProfileHtml(answer.text);
    if (!profile.exists) throw new Error(`@${username} is not on Instagram. Check the spelling; the account may also be deactivated.`);
    if (!profile.profileId) throw new Error(`Instagram did not open @${username}'s profile. Try again in a few minutes.`);
    for (const list of LIST_TYPES) check.total[list] = profile.counts[list]?.value ?? null;
    const reads = {};
    for (const list of LIST_TYPES) {
      check.list = list;
      check.pass = 1;
      const read = await readWithWaits({ userId: profile.profileId, list }, signal);
      const expected = check.total[list];
      if (!read.accounts.length && expected !== 0) {
        throw new Error(`@${username}'s ${list} list is not shown to you. The account is probably private.`);
      }
      check.found[list] = read.accounts.length;
      reads[list] = read;
      if (list !== LIST_TYPES[LIST_TYPES.length - 1]) await client.pause(signal);
    }
    return makeResult({ username, id: profile.profileId, at: now(), source: 'live',
      followers: reads.followers.accounts, following: reads.following.accounts, notes: noteFor(username, reads) });
  }

  // Instagram asked to slow down: Watch waits as well.
  async function pauseWatch(failed) {
    try {
      await store.transact(['meta'], ({ meta }) => {
        const at = now();
        meta.backoff = backoffAfterLimit(meta.backoff, at, failed.retryAfterMs);
        meta.status = { state: 'paused', detail: describeError(failed), wakeAt: meta.backoff.until, at };
      });
    } catch (error) {
      log(`Mutual Checker could not pause Watch: ${error?.message || error}`);
    }
  }

  function notify(startedAt) {
    try {
      if (now() - startedAt < NOTIFY_AFTER_MS || !Notification?.isSupported?.()) return;
      const back = result?.lists.notFollowingBack.length;
      const note = new Notification(problem
        ? { title: 'Mutual Checker stopped', body: problem.text }
        : { title: `Mutual Checker finished: @${result.username}`, body: `${back.toLocaleString('en-US')} ${back === 1 ? "doesn't" : "don't"} follow back.` });
      note.on?.('click', () => onNotificationClick());
      note.show();
    } catch (error) {
      log(`Mutual Checker could not show a notification: ${error?.message || error}`);
    }
  }

  async function run(username, signal) {
    const { startedAt } = check;
    try {
      const next = await fromWatch(username) || await readLive(username, signal);
      result = next;
      problem = null;
      await kv.set(RESULT_KEY, next);
    } catch (error) {
      const failed = error instanceof WatchError ? error : null;
      if (failed?.kind === 'aborted' || signal.aborted) return;
      if (failed?.kind === 'rate-limited') await pauseWatch(failed);
      problem = { username, text: failed ? describeError(failed) : String(error?.message || error).slice(0, 200) };
    } finally {
      check = null;
      controller = null;
      changed();
      if (!signal.aborted) notify(startedAt);
    }
  }

  return Object.freeze({
    snapshot,
    async init() {
      const saved = await kv.get(RESULT_KEY);
      if (saved?.key && saved.lists && Array.isArray(saved.lists.mutual)) result = saved;
    },
    async start({ username: raw } = {}) {
      if (check) throw new Error('A check is already running.');
      const username = usernameFromInput(raw);
      if (!username) throw new Error('Type a username, like @name, or paste a profile link.');
      const { backoff } = await store.read('meta');
      if (check) throw new Error('A check is already running.');
      if (backoff?.until > now() && backoff.reason !== 'budget') {
        const until = new Date(backoff.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        throw new Error(`Instagram asked the app to slow down. Try again after ${until}.`);
      }
      problem = null;
      controller = new AbortController();
      check = {
        username, startedAt: now(), list: '', pass: 1, waitingUntil: 0,
        found: { followers: 0, following: 0 }, total: { followers: null, following: null },
      };
      void run(username, controller.signal);
      changed();
      return snapshot();
    },
    stop() {
      controller?.abort();
      return snapshot();
    },
    // The whole last result, for the page to draw, copy and download.
    readResult: ({ key } = {}) => (result && result.key === key ? structuredClone(result) : null),
    async clear() {
      controller?.abort();
      result = null;
      problem = null;
      await kv.remove(RESULT_KEY);
      changed();
    },
    get running() { return Boolean(check); },
    dispose() { controller?.abort(); },
  });
}
