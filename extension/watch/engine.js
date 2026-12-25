// The Watch engine: runs due jobs one at a time and saves after each.
//
// The host calls `tick()` from a timer (an alarm in the extension worker, an
// interval in the lite script). Each job stands alone: one friend's failure
// never stops the others, and only a limit warning, a sign-out, a challenge
// or a different signed-in account pause everything. List reads save a
// checkpoint after every page, so a stopped or restarted worker resumes.
//
// Screens never write: they call the commands below (through the host's
// messaging) and redraw when the store reports a change.

import { assertReadOnlyQuery } from './allowlist.js';
import {
  applyAvailability, applyListRead, applyProfileCounts, applyStoryTray, applyThreadRead, classifyRemoval, threadsNeedingRead,
} from './change-engine.js';
import { GLOBAL_STOP_KINDS, WatchError, asWatchError, describeError } from './errors.js';
import { LIST_TYPES, readList } from './list-reader.js';
import { cleanId, cleanUsername, parseDirectThreads, parseFriendshipPage, parseProfileHtml, parseReelsTray } from './parsers.js';
import { backoffAfterLimit, canAddFriend, nextJob, planJobs } from './scheduler.js';
import { MAX_LOG, appendEvents, applyEventUpdates, unseenCount } from './store.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MAX_DM_QUEUE = 10;
// Lists longer than this are read one pass per job, and their next pass comes
// back a few minutes later between other people's reads.
export const SPREAD_LIST_ROWS = 500;
const CONTINUE_AFTER_MS = 5 * MINUTE;
// A profile read this recent settles whether an empty list is shown to you.
const PROFILE_FRESH_MS = 6 * 60 * 60_000;
// Requests a friend's list read leaves in the hourly budget, for your own
// lists, DMs and profile checks. It resumes from its checkpoint later.
export const FRIEND_LIST_RESERVE = 60;
// Missing accounts checked right away after one list read (2 requests each).
export const PROBE_LIMIT = 10;
// After DM Unsend works through a chat, your own removals there stay out of
// the feed for this long.
const OWN_UNSEND_QUIET_MS = 24 * HOUR;
const KEEP_MODES = new Set(['record', 'text', 'thumbnail', 'media']);
const DM_SCOPES = new Set(['all', 'one-to-one', 'chosen']);

export function createWatchEngine({ client, store, now = Date.now, onEvents = () => {} }) {
  let running = null;
  let seeded = null;
  let pendingLog = [];
  const log = (entry) => { pendingLog.push(entry); };
  client.setLogger?.((entry) => log({ kind: 'request', ...entry }));
  const flushLog = () => store.transact(['log'], ({ log: doc }) => {
    if (!pendingLog.length) return;
    doc.entries.push(...pendingLog);
    pendingLog = [];
    if (doc.entries.length > MAX_LOG) doc.entries = doc.entries.slice(-MAX_LOG);
  });

  // The hourly budget lives in memory. Before the first check it learns the
  // requests made in the last hour from the request log, so restarting the
  // app (live 2026-12-01: a dozen restarts in a day) never resets it.
  function seedBudget() {
    seeded ||= (async () => {
      try {
        const doc = await store.read('log');
        const since = now() - HOUR;
        client.budget?.seed?.(doc.entries.filter((entry) => entry.kind === 'request' && entry.at > since).map((entry) => entry.at));
      } catch { /* an unreadable log leaves the budget as it is */ }
    })();
    return seeded;
  }

  async function setStatus(status) {
    await store.transact(['meta'], ({ meta }) => {
      meta.status = { ...status, at: now() };
    });
  }

  async function bindOwner(signal) {
    const session = await client.session({ signal });
    const viewer = { id: cleanId(session.viewerId), username: cleanUsername(session.username) };
    return store.transact(['meta'], ({ meta }) => {
      if (meta.owner && meta.owner.id !== viewer.id) {
        throw new WatchError('account-changed', 'A different account is signed in.');
      }
      if (!meta.owner) meta.owner = viewer;
      else if (viewer.username && meta.owner.username !== viewer.username) meta.owner = { ...meta.owner, username: viewer.username };
      return meta.owner;
    });
  }

  async function emit(events) {
    if (!events.length) return;
    try { await onEvents(events); } catch { /* alerts never break a check */ }
  }

  // --- Jobs ---

  async function readOneList(subject, list, signal) {
    const key = `${subject.id}:${list}`;
    const checkpoints = await store.read('checkpoints');
    return readList({
      client,
      userId: subject.id,
      list,
      checkpoint: checkpoints[key] || null,
      signal,
      spreadPassesAbove: SPREAD_LIST_ROWS,
      reserve: subject.isOwner ? 0 : FRIEND_LIST_RESERVE,
      label: `${subject.isOwner ? 'you' : `@${subject.username}`} ${list}`,
      onCheckpoint: (state) => store.transact(['checkpoints'], ({ checkpoints: doc }) => {
        if (state) doc[key] = state;
        else delete doc[key];
      }),
    });
  }

  async function applyRead(subject, read) {
    const at = now();
    const key = `${subject.id}:${read.list}`;
    return store.transact(['lists', 'events', 'meta'], ({ lists, events, meta }) => {
      const result = applyListRead(lists[key], read, { at, subject });
      lists[key] = result.state;
      appendEvents(events, result.events);
      applyEventUpdates(events, result.updates);
      for (const removal of result.confirmedRemovals) {
        meta.classify.push({ eventId: removal.eventId, account: removal.account, subject, list: read.list, at });
      }
      const person = meta.personStatus[subject.id] || {};
      meta.personStatus[subject.id] = {
        ...person,
        [read.list]: { at, whole: read.whole, reason: read.reason, count: read.accounts.length, hidden: read.withheld || 0 },
        error: null,
      };
      if (!subject.isOwner) {
        meta.people = meta.people.map((entry) => (entry.id === subject.id
          ? { ...entry, largestList: Math.max(entry.largestList || 0, read.served || 0) } : entry));
      }
      meta.unseen = unseenCount(events);
      const changed = [...result.events, ...result.updates.filter((update) => update.status === 'confirmed')
        .map((update) => events.items.find((item) => item.id === update.eventId)).filter(Boolean)];
      const maybes = result.events.filter((event) => event.status === 'maybe')
        .map((event) => ({ eventId: event.id, account: { ...event.account } }));
      return { newMaybes: maybes.length, maybes, changed };
    });
  }

  // A friend's list that comes back empty while their profile shows people
  // in it is not shown to you (a private account you don't follow, for
  // example). It is never a baseline: if Instagram shows it later, that read
  // starts quietly instead of reporting everyone in it as new.
  async function listNotShown(subject, list, read, signal) {
    if (subject.isOwner || !read.whole || (read.served || 0) > 0) return false;
    let profile = (await store.read('profiles'))[subject.id];
    if (!profile || !(now() - (profile.at || 0) < PROFILE_FRESH_MS)) {
      await runProfile(subject, signal);
      profile = (await store.read('profiles'))[subject.id];
    }
    const shown = profile?.[list]?.value;
    return !Number.isFinite(shown) || shown > 0;
  }

  async function markNotShown(subject, list) {
    const at = now();
    await store.transact(['lists', 'meta'], ({ lists, meta }) => {
      delete lists[`${subject.id}:${list}`];
      const person = meta.personStatus[subject.id] || {};
      if (person.reading?.list === list) delete person.reading;
      meta.personStatus[subject.id] = {
        ...person,
        [list]: { at, whole: false, reason: 'not-shown', count: 0, hidden: 0 },
        error: null,
      };
    });
  }

  // Is this exact account in the list? Instagram's own followers dialog has a
  // search box; searching the username costs one request instead of a whole
  // read, and the account is matched by ID, not by name.
  async function listIncludes(subject, list, account, signal, reserve) {
    const answer = await client.get(`/api/v1/friendships/${subject.id}/${list}/`, {
      params: { count: 12, search_surface: 'follow_list_page', query: account.username, enable_groups: 'true' },
      expect: 'json', label: `${subject.isOwner ? 'you' : `@${subject.username}`} ${list} search`, signal, reserve,
    });
    return parseFriendshipPage(answer.json).rows.some((row) => row.id === account.id);
  }

  // Someone missing from a whole read is checked at once instead of waiting
  // for the next read (on long lists, hours). Live 2026-12-17: three
  // "maybe unfollowed" rows on a 1,400-account list, two of them deactivated
  // accounts. A missing profile means the account is gone (deactivated,
  // deleted, or it blocked you); a profile that is still there is searched
  // for in the list: found means the read missed it, not found confirms the
  // unfollow. Up to PROBE_LIMIT per read; the rest wait for the next read.
  async function settleMaybes(subject, list, maybes, signal) {
    const reserve = subject.isOwner ? 0 : FRIEND_LIST_RESERVE;
    const verdicts = [];
    for (const pending of maybes.slice(0, PROBE_LIMIT)) {
      try {
        const profile = await fetchProfile(pending.account.username, signal, { reserve });
        if (!profile.exists) {
          verdicts.push({ ...pending, verdict: 'unavailable' });
          continue;
        }
        await client.pause(signal);
        const found = await listIncludes(subject, list, pending.account, signal, reserve);
        verdicts.push({ ...pending, verdict: found ? 'present' : 'gone' });
      } catch (error) {
        const failed = asWatchError(error);
        if (failed.kind === 'aborted' || GLOBAL_STOP_KINDS.has(failed.kind)) throw failed;
        break;
      }
    }
    if (!verdicts.length) return { settled: new Set(), confirmed: [] };
    const at = now();
    const key = `${subject.id}:${list}`;
    return store.transact(['lists', 'events', 'meta'], ({ lists, events, meta }) => {
      const state = lists[key];
      const updates = [];
      const confirmedIds = [];
      const settled = new Set();
      for (const verdict of verdicts) {
        const id = verdict.account.id;
        if (!state?.maybe?.[id] || state.maybe[id].eventId !== verdict.eventId) continue;
        settled.add(verdict.eventId);
        delete state.maybe[id];
        if (verdict.verdict === 'present') {
          updates.push({ eventId: verdict.eventId, status: 'dropped', at });
          continue;
        }
        delete state.baseline.members[id];
        const youUnfollowed = Boolean(meta.recentUnfollows?.[id]);
        const classification = verdict.verdict === 'unavailable' ? 'unavailable'
          : classifyRemoval({ subject, list }, { exists: true }, { youUnfollowed });
        updates.push({ eventId: verdict.eventId, status: 'confirmed', at, classification });
        if (classification === 'unavailable') {
          meta.unavailable = applyAvailability(meta.unavailable, { id, username: verdict.account.username, exists: false, at }).unavailable;
        }
        confirmedIds.push(verdict.eventId);
      }
      applyEventUpdates(events, updates);
      meta.unseen = unseenCount(events);
      const confirmed = confirmedIds.map((eventId) => events.items.find((item) => item.id === eventId)).filter(Boolean);
      return { settled, confirmed };
    });
  }

  async function pendingMaybes(subject, list) {
    const state = (await store.read('lists'))[`${subject.id}:${list}`];
    return Object.entries(state?.maybe || {})
      .map(([id, entry]) => ({ eventId: entry.eventId, account: { id, username: state.baseline?.members?.[id]?.u || '' } }))
      .filter((entry) => entry.account.username);
  }

  async function runLists(subject, signal) {
    let failure = null;
    let inProgress = false;
    let deferUntil = null;
    if (!subject.isOwner) {
      await store.transact(['meta'], ({ meta }) => {
        if (meta.personStatus[subject.id]?.waiting) delete meta.personStatus[subject.id].waiting;
      });
    }
    for (const list of LIST_TYPES) {
      try {
        // Maybes left from an earlier read (or an older version) are settled
        // first, so none waits for the next whole read of a long list.
        const leftover = await pendingMaybes(subject, list);
        if (leftover.length) {
          const { confirmed } = await settleMaybes(subject, list, leftover, signal);
          await emit(confirmed);
        }
        const read = await readOneList(subject, list, signal);
        if (!read.inProgress && await listNotShown(subject, list, read, signal)) {
          await markNotShown(subject, list);
          continue;
        }
        if (read.inProgress) {
          inProgress = true;
          await store.transact(['meta'], ({ meta }) => {
            meta.personStatus[subject.id] = { ...(meta.personStatus[subject.id] || {}),
              reading: { list, pass: read.nextPass, seen: read.accounts.length, at: now() }, error: null };
          });
          continue;
        }
        let outcome = await applyRead(subject, read);
        await store.transact(['meta'], ({ meta }) => {
          const status = meta.personStatus[subject.id];
          if (status?.reading?.list === list) delete status.reading;
        });
        // Missing accounts are settled before anything is announced, so an
        // alert says what happened instead of "maybe".
        let unsettled = outcome.newMaybes;
        if (outcome.newMaybes && read.whole) {
          const { settled, confirmed } = await settleMaybes(subject, list, outcome.maybes, signal);
          unsettled -= settled.size;
          outcome = { ...outcome, changed: [...outcome.changed.filter((event) => !settled.has(event.id)), ...confirmed] };
        }
        await emit(outcome.changed);
        // Any missing account not settled above: one quick re-read of that
        // list confirms a real unfollow now instead of a whole interval
        // later. Long lists wait for their next read instead.
        if (unsettled > 0 && read.whole && read.served <= SPREAD_LIST_ROWS) {
          await client.pause(signal);
          const again = await readOneList(subject, list, signal);
          outcome = await applyRead(subject, again);
          await emit(outcome.changed);
        }
      } catch (error) {
        const failed = asWatchError(error);
        // A friend's list reached the budget reserve: it waits, from its
        // checkpoint, instead of pausing everything.
        if (failed.kind === 'budget' && failed.detail === 'reserve') {
          deferUntil = now() + (failed.retryAfterMs || 15 * MINUTE);
          await store.transact(['meta'], ({ meta }) => {
            meta.personStatus[subject.id] = { ...(meta.personStatus[subject.id] || {}), waiting: { list, until: deferUntil } };
          });
          break;
        }
        if (GLOBAL_STOP_KINDS.has(failed.kind) || failed.kind === 'aborted') throw failed;
        failure = failed;
        await store.transact(['meta'], ({ meta }) => {
          meta.personStatus[subject.id] = { ...(meta.personStatus[subject.id] || {}),
            error: { list, kind: failed.kind, text: describeError(failed), at: now() } };
        });
      }
    }
    if (failure) throw failure;
    return { inProgress, deferUntil };
  }

  function scopeFilter(settings) {
    const scope = DM_SCOPES.has(settings.dmScope) ? settings.dmScope : 'all';
    const chosen = new Set(settings.dmChosen || []);
    return (thread) => (scope === 'all' || (scope === 'one-to-one' && !thread.isGroup) || (scope === 'chosen' && chosen.has(thread.fbid)));
  }

  async function applyThreads(threads, { fromInbox }) {
    const at = now();
    return store.transact(['dm', 'events', 'meta'], ({ dm, events, meta }) => {
      const keep = KEEP_MODES.has(meta.settings.keep) ? meta.settings.keep : 'thumbnail';
      const inScope = threads.filter(scopeFilter(meta.settings));
      const due = fromInbox ? threadsNeedingRead(inScope, dm) : [];
      const all = [];
      for (const thread of inScope) {
        const ownerFbid = thread.viewerFbid || meta.ownerFbid || '';
        if (thread.viewerFbid && !meta.ownerFbid) meta.ownerFbid = thread.viewerFbid;
        const result = applyThreadRead(dm.threads[thread.fbid], thread, { at, ownerFbid, keep });
        dm.threads[thread.fbid] = result.state;
        // Messages the app's DM Unsend just removed for you are not news.
        const byTool = at - (meta.recentUnsends?.[thread.fbid] || 0) < OWN_UNSEND_QUIET_MS;
        all.push(...(byTool ? result.events.filter((event) => !event.fromYou) : result.events));
      }
      appendEvents(events, all);
      if (fromInbox) meta.dmQueue = [...new Set([...(meta.dmQueue || []), ...due])].slice(0, MAX_DM_QUEUE);
      meta.unseen = unseenCount(events);
      return all;
    });
  }

  async function queryTemplate(name) {
    const meta = await store.read('meta');
    const template = meta.queries?.[name];
    if (!template?.docId) throw new WatchError('query-unknown', `Instagram's current ID for ${name} is not known yet.`);
    return template;
  }

  async function runDmInbox(signal) {
    const template = await queryTemplate('PolarisDirectInboxQuery');
    const json = await client.graphql({ name: 'PolarisDirectInboxQuery', docId: template.docId, variables: template.variables || {}, signal, label: 'DM inbox' });
    await emit(await applyThreads(parseDirectThreads(json), { fromInbox: true }));
  }

  async function runDmThread(fbid, signal) {
    const template = await queryTemplate('IGDThreadDetailQuery');
    const variables = { ...(template.variables || {}), thread_fbid: fbid };
    if ('min_uq_seq_id' in variables) variables.min_uq_seq_id = null;
    try {
      const json = await client.graphql({ name: 'IGDThreadDetailQuery', docId: template.docId, variables, signal, label: 'DM thread' });
      await emit(await applyThreads(parseDirectThreads(json).filter((thread) => thread.fbid === fbid), { fromInbox: false }));
    } finally {
      await store.transact(['meta'], ({ meta }) => { meta.dmQueue = (meta.dmQueue || []).filter((entry) => entry !== fbid); });
    }
  }

  async function runStories(signal) {
    const answer = await client.get('/api/v1/feed/reels_tray/', { expect: 'json', label: 'stories', signal });
    const reels = parseReelsTray(answer.json);
    const at = now();
    const events = await store.transact(['stories', 'events', 'meta'], ({ stories, events: doc, meta }) => {
      const watched = new Set(meta.people.map((person) => person.id));
      const result = applyStoryTray(stories, reels, { at, watched });
      stories.users = result.state.users;
      appendEvents(doc, result.events);
      meta.unseen = unseenCount(doc);
      return result.events;
    });
    await emit(events);
  }

  async function fetchProfile(username, signal, { reserve = 0 } = {}) {
    const answer = await client.get(`/${username}/`, { expect: 'html', label: 'profile', signal, reserve });
    if (answer.notFound) return { exists: false, profileId: '', counts: {} };
    return parseProfileHtml(answer.text);
  }

  async function runProfile(subject, signal) {
    const profile = await fetchProfile(subject.username, signal);
    const at = now();
    const events = await store.transact(['profiles', 'events', 'meta'], ({ profiles, events: doc, meta }) => {
      if (!profile.exists) {
        meta.personStatus[subject.id] = { ...(meta.personStatus[subject.id] || {}),
          profile: { at, exists: false } };
        return [];
      }
      const result = applyProfileCounts(profiles[subject.id], { id: subject.id, username: subject.username, counts: profile.counts, at });
      profiles[subject.id] = result.state;
      appendEvents(doc, result.events);
      meta.personStatus[subject.id] = { ...(meta.personStatus[subject.id] || {}), profile: { at, exists: true } };
      meta.unseen = unseenCount(doc);
      return result.events;
    });
    await emit(events);
  }

  async function runClassify(pending, signal) {
    let profile = null;
    try {
      profile = await fetchProfile(pending.account.username, signal);
    } catch (error) {
      if (GLOBAL_STOP_KINDS.has(asWatchError(error).kind)) throw error;
    }
    const at = now();
    await store.transact(['meta', 'events', 'lists'], ({ meta, events, lists }) => {
      meta.classify = meta.classify.filter((entry) => entry.eventId !== pending.eventId);
      let exists = profile ? profile.exists : null;
      // A renamed account looks missing under its old name; if it still
      // appears in any list Watch holds, it exists.
      if (exists === false) {
        const seen = Object.values(lists).some((state) => state?.baseline?.members?.[pending.account.id]);
        if (seen) exists = true;
      }
      const youUnfollowed = Boolean(meta.recentUnfollows?.[pending.account.id]);
      const classification = classifyRemoval(pending, exists === null ? null : { exists }, { youUnfollowed });
      if (classification) applyEventUpdates(events, [{ eventId: pending.eventId, status: 'confirmed', at, classification }]);
      if (classification === 'unavailable') {
        meta.unavailable = applyAvailability(meta.unavailable, { id: pending.account.id, username: pending.account.username, exists: false, at }).unavailable;
      }
    });
  }

  async function runRecheck(account, signal) {
    let profile;
    try {
      profile = await fetchProfile(account.username, signal);
    } catch (error) {
      if (GLOBAL_STOP_KINDS.has(asWatchError(error).kind)) throw error;
      // Try again tomorrow rather than on every tick.
      await store.transact(['meta'], ({ meta }) => {
        if (meta.unavailable[account.id]) meta.unavailable[account.id] = { ...meta.unavailable[account.id], checkedAt: now() };
      });
      return;
    }
    const at = now();
    const events = await store.transact(['meta', 'events'], ({ meta, events: doc }) => {
      const result = applyAvailability(meta.unavailable, { id: account.id, username: account.username, exists: profile.exists, at });
      meta.unavailable = result.unavailable;
      appendEvents(doc, result.events);
      meta.unseen = unseenCount(doc);
      return result.events;
    });
    await emit(events);
  }

  async function runJob(job, signal) {
    switch (job.type) {
      case 'lists': return runLists(job.subject, signal);
      case 'dm-inbox': return runDmInbox(signal);
      case 'dm-thread': return runDmThread(job.threadFbid, signal);
      case 'stories': return runStories(signal);
      case 'profile': return runProfile(job.subject, signal);
      case 'classify': return runClassify(job.pending, signal);
      case 'recheck': return runRecheck(job.account, signal);
      default: throw new WatchError('invalid-response', `Unknown job ${job.type}`);
    }
  }

  function jobLabel(job) {
    if (job.type === 'lists') return job.subject.isOwner ? 'your lists' : `@${job.subject.username}`;
    if (job.type === 'dm-inbox') return 'DMs';
    if (job.type === 'dm-thread') return 'a DM thread';
    if (job.type === 'stories') return 'stories';
    if (job.type === 'profile') return `@${job.subject.username}'s profile`;
    return 'a removed account';
  }

  // One-off jobs (classify, a DM thread) leave their own queues; periodic
  // ones record when they ran. A failed periodic job comes back in 15
  // minutes instead of a whole interval later.
  // `dueAt`: when the job should run next (a list waiting for the budget).
  async function markJob(job, outcome, dueAt = null) {
    if (job.type === 'classify' || job.type === 'dm-thread' || job.type === 'recheck') return;
    await store.transact(['meta'], ({ meta }) => {
      const previous = meta.jobs[job.key] || {};
      const at = now();
      const retrySoon = outcome !== 'ok' && outcome !== 'in-progress' && job.intervalMs > 15 * MINUTE;
      const continueSoon = outcome === 'in-progress' && job.intervalMs > CONTINUE_AFTER_MS;
      const lastRunAt = Number.isFinite(dueAt) ? Math.min(at, dueAt - job.intervalMs)
        : continueSoon ? at - job.intervalMs + CONTINUE_AFTER_MS : retrySoon ? at - job.intervalMs + 15 * MINUTE : at;
      meta.jobs[job.key] = {
        ...previous,
        lastRunAt,
        outcome,
        manualAt: null,
      };
    });
  }

  async function stopEverything(failed) {
    await store.transact(['meta'], ({ meta: draft }) => {
      const at = now();
      if (failed.kind === 'rate-limited') draft.backoff = backoffAfterLimit(draft.backoff, at, failed.retryAfterMs);
      // The hourly budget is counted in memory, so this pause is ours, not
      // Instagram's: it ends early once the budget has room again.
      else if (failed.kind === 'budget') draft.backoff = { ...(draft.backoff || {}), until: at + (failed.retryAfterMs || 15 * MINUTE), reason: 'budget' };
      else draft.backoff = { ...(draft.backoff || {}), until: at + 15 * MINUTE };
      draft.status = {
        state: failed.kind === 'rate-limited' || failed.kind === 'budget' ? 'paused' : 'needs-you',
        detail: describeError(failed),
        wakeAt: draft.backoff.until,
        at,
      };
    });
    await flushLog();
    return (await store.read('meta')).backoff.until;
  }

  // Runs due jobs until none are due, a global stop, maxJobs or maxMs.
  async function tick({ maxJobs = 4, maxMs = 4 * MINUTE, signal } = {}) {
    if (running) return { skipped: 'busy' };
    const started = now();
    running = (async () => {
      await seedBudget();
      let ran = 0;
      for (;;) {
        if (signal?.aborted) return { ran, stopped: true };
        let meta = await store.read('meta');
        if (meta.backoff?.reason === 'budget' && meta.backoff.until > now() && (client.budget?.remaining?.() ?? 0) > 0) {
          await store.transact(['meta'], ({ meta: draft }) => {
            draft.backoff = { ...draft.backoff, until: 0 };
            delete draft.backoff.reason;
          });
          meta = await store.read('meta');
        }
        if (meta.owner && !meta.owner.username && !(meta.backoff?.until > now())) {
          // An account saved without its username (Instagram's page layout
          // can hide it) learns it here. This never stops other checks.
          try {
            await bindOwner(signal);
          } catch (error) {
            if (asWatchError(error).kind === 'aborted') return { ran, stopped: true };
          }
          meta = await store.read('meta');
        }
        if (!meta.setupDone) {
          // During setup, Check now confirms the signed-in account and reads
          // your own lists once, so you can pick people from them.
          if (!meta.setupRead) { await setStatus({ state: 'setting-up', detail: '' }); return { ran, wakeAt: null }; }
          try {
            await setStatus({ state: 'checking', detail: 'your account' });
            const owner = await bindOwner(signal);
            await runLists({ ...owner, isOwner: true }, signal);
            await store.transact(['meta'], ({ meta: draft }) => {
              draft.setupRead = null;
              draft.jobs[`lists:${owner.id}`] = { lastRunAt: now(), outcome: 'ok', manualAt: null };
            });
          } catch (error) {
            const failed = asWatchError(error);
            await store.transact(['meta'], ({ meta: draft }) => { draft.setupRead = null; });
            if (failed.kind === 'aborted') return { ran, stopped: true };
            if (GLOBAL_STOP_KINDS.has(failed.kind)) return { ran, wakeAt: await stopEverything(failed), stopped: failed.kind };
          }
          await flushLog();
          await setStatus({ state: 'setting-up', detail: '' });
          return { ran: ran + 1, wakeAt: null };
        }
        if (!meta.owner && !(meta.backoff?.until > now())) {
          // Jobs hang off the signed-in account, so learn it first.
          try {
            await bindOwner(signal);
          } catch (error) {
            const failed = asWatchError(error);
            if (failed.kind === 'aborted') return { ran, stopped: true };
            return { ran, wakeAt: await stopEverything(GLOBAL_STOP_KINDS.has(failed.kind) ? failed : new WatchError('signed-out')), stopped: failed.kind };
          }
          meta = await store.read('meta');
        }
        const pick = nextJob(planJobs(meta, now()), now(), meta.backoff);
        if (!pick.job || ran >= maxJobs || now() - started >= maxMs) {
          if (pick.reason === 'backoff') {
            await setStatus({ state: 'paused', detail: meta.status.detail || describeError({ kind: 'rate-limited' }), wakeAt: pick.wakeAt });
          } else {
            await setStatus({ state: 'watching', detail: '', wakeAt: pick.job ? now() : pick.wakeAt });
          }
          return { ran, wakeAt: pick.job ? now() : pick.wakeAt };
        }
        const job = pick.job;
        await setStatus({ state: 'checking', detail: jobLabel(job), wakeAt: null });
        const jobStarted = now();
        try {
          await bindOwner(signal);
          const done = await runJob(job, signal);
          await markJob(job, done?.deferUntil ? 'waiting' : done?.inProgress ? 'in-progress' : 'ok', done?.deferUntil ?? null);
          log({ at: now(), startedAt: jobStarted, kind: 'job', job: job.key, outcome: 'ok', ms: now() - jobStarted });
        } catch (error) {
          const failed = asWatchError(error);
          log({ at: now(), startedAt: jobStarted, kind: 'job', job: job.key, outcome: failed.kind, ms: now() - jobStarted });
          if (failed.kind === 'aborted') { await flushLog(); return { ran, stopped: true }; }
          await markJob(job, failed.kind);
          if (GLOBAL_STOP_KINDS.has(failed.kind)) {
            return { ran: ran + 1, wakeAt: await stopEverything(failed), stopped: failed.kind };
          }
        }
        await flushLog();
        ran += 1;
      }
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  }

  // --- Commands (from screens, through the host) ---

  return Object.freeze({
    tick,
    seedBudget,
    isRunning: () => Boolean(running),

    checkNow: () => store.transact(['meta'], ({ meta }) => {
      const at = now();
      if (!meta.setupDone) meta.setupRead = at;
      for (const job of planJobs(meta, at)) meta.jobs[job.key] = { ...(meta.jobs[job.key] || {}), manualAt: at };
      if (meta.backoff?.until && meta.status?.state === 'needs-you') meta.backoff = { ...meta.backoff, until: 0 };
    }),

    addPerson: ({ id, username }) => store.transact(['meta'], ({ meta }) => {
      const person = { id: cleanId(id), username: cleanUsername(username) };
      if (!person.id || !person.username) throw new Error('Pick someone from your followers or following.');
      if (meta.owner?.id === person.id) throw new Error('You are always watched.');
      if (meta.people.some((entry) => entry.id === person.id)) throw new Error(`@${person.username} is already watched.`);
      if (!canAddFriend(meta.people.length, meta.settings)) {
        throw new Error(`Watch follows up to ${meta.settings.friendLimit} people. Lift the limit in settings to add more.`);
      }
      meta.people.push({ ...person, addedAt: now(), largestList: 0 });
      // Read the new person right away, not an interval later.
      meta.jobs[`lists:${person.id}`] = { manualAt: now() };
      return person;
    }),

    removePerson: (id) => store.transact(['meta', 'lists', 'checkpoints', 'stories', 'profiles'], ({ meta, lists, checkpoints, stories, profiles }) => {
      const target = cleanId(id);
      meta.people = meta.people.filter((entry) => entry.id !== target);
      delete meta.personStatus[target];
      for (const key of Object.keys(meta.jobs)) if (key.endsWith(`:${target}`)) delete meta.jobs[key];
      for (const key of Object.keys(lists)) if (key.startsWith(`${target}:`)) delete lists[key];
      for (const key of Object.keys(checkpoints)) if (key.startsWith(`${target}:`)) delete checkpoints[key];
      if (stories.users) delete stories.users[target];
      delete profiles[target];
    }),

    updateSettings: (patch) => store.transact(['meta'], ({ meta }) => {
      const next = { ...meta.settings, ...patch };
      next.track = { ...meta.settings.track, ...(patch?.track || {}) };
      next.retention = { ...meta.settings.retention, ...(patch?.retention || {}) };
      next.alerts = { ...meta.settings.alerts, ...(patch?.alerts || {}) };
      if (!KEEP_MODES.has(next.keep)) next.keep = meta.settings.keep;
      if (!DM_SCOPES.has(next.dmScope)) next.dmScope = meta.settings.dmScope;
      if (!['adaptive', 'fixed'].includes(next.cadence)) next.cadence = meta.settings.cadence;
      if (!Number.isSafeInteger(next.requestsPerHour) || next.requestsPerHour < 30 || next.requestsPerHour > 1_000) {
        next.requestsPerHour = meta.settings.requestsPerHour;
      }
      meta.settings = next;
      client.budget?.setLimit?.(next.requestsPerHour);
    }),

    completeSetup: () => store.transact(['meta'], ({ meta }) => {
      meta.setupDone = true;
      const at = now();
      for (const job of planJobs(meta, at)) meta.jobs[job.key] = { ...(meta.jobs[job.key] || {}), manualAt: at };
    }),

    learnQuery: (name, { docId, variables = {}, source = 'page' }) => store.transact(['meta'], ({ meta }) => {
      assertReadOnlyQuery(name, variables);
      if (!/^\d{6,25}$/.test(String(docId || ''))) throw new WatchError('blocked-request', 'Not a query ID.');
      meta.queries[name] = { docId: String(docId), variables, source, learnedAt: now() };
    }),

    noteYouUnfollowed: (id) => store.transact(['meta'], ({ meta }) => {
      const target = cleanId(id);
      if (!target) return;
      const cutoff = now() - 24 * 60 * MINUTE;
      meta.recentUnfollows = Object.fromEntries(Object.entries(meta.recentUnfollows || {}).filter(([, at]) => at > cutoff));
      meta.recentUnfollows[target] = now();
    }),

    markSeen: (ids = null) => store.transact(['events', 'meta'], ({ events, meta }) => {
      const only = ids ? new Set(ids) : null;
      events.items = events.items.map((item) => (!only || only.has(item.id) ? { ...item, seen: true } : item));
      meta.unseen = unseenCount(events);
    }),
  });
}
