// Turns reads into changes. Pure functions: state in, state and events out.
//
// Follows and followers:
// - The first whole read of a list becomes its baseline; it reports nothing.
// - Someone present now who was absent from the whole baseline is new
//   (confirmed at once, even from a partial read).
// - Someone missing from a whole read becomes a "maybe" change at once. A
//   second whole read without them confirms it; seeing them in any read
//   drops it. Partial reads never remove anyone.
// DMs: a message seen before that is missing from a later read covering its
// time is unsent (Instagram removes it outright; live check 2026-12-01).
// Stories: a story ID that leaves a friend's live stories before its 24 hours
// are up was deleted.
// Posts: an exact post count that goes down means a post was deleted or
// archived.

import { mediaIdTime } from './parsers.js';

const DAY = 86_400_000;
export const MAX_THREAD_MESSAGES = 300;

let counter = 0;
export function eventId(at, kind) {
  counter = (counter + 1) % 1_000_000;
  return `${kind}-${at}-${counter}-${Math.floor(Math.random() * 1e6)}`;
}

export function emptyListState() {
  return { baseline: null, maybe: {}, lastRead: null };
}

const subjectRef = (subject) => ({ id: subject.id, username: subject.username, isOwner: subject.isOwner === true });

export function applyListRead(previous, read, { at, subject }) {
  const state = {
    baseline: previous?.baseline ? { ...previous.baseline, members: { ...previous.baseline.members } } : null,
    maybe: { ...(previous?.maybe || {}) },
    lastRead: { at, whole: read.whole, reason: read.reason, count: read.accounts.length, served: read.served },
  };
  const events = [];
  const updates = [];
  const confirmedRemovals = [];
  const present = new Map(read.accounts.map((account) => [account.id, account.username]));
  const base = { subject: subjectRef(subject), list: read.list };

  if (!state.baseline) {
    if (read.whole) {
      state.baseline = { wholeAt: at, members: {} };
      for (const [id, username] of present) state.baseline.members[id] = { u: username, first: at, last: at };
    }
    return { state, events, updates, confirmedRemovals };
  }

  const members = state.baseline.members;
  for (const [id, username] of present) {
    const member = members[id];
    if (member) {
      if (member.u !== username) {
        events.push({ id: eventId(at, 'renamed'), at, type: 'follow', change: 'renamed', status: 'confirmed', ...base,
          account: { id, username, previousUsername: member.u } });
      }
      members[id] = { ...member, u: username, last: at };
    } else {
      members[id] = { u: username, first: at, last: at };
      events.push({ id: eventId(at, 'added'), at, type: 'follow', change: 'added', status: 'confirmed', ...base, account: { id, username } });
    }
    if (state.maybe[id]) {
      updates.push({ eventId: state.maybe[id].eventId, status: 'dropped', at });
      delete state.maybe[id];
    }
  }

  if (read.whole) {
    state.baseline.wholeAt = at;
    for (const [id, member] of Object.entries(members)) {
      if (present.has(id)) continue;
      const pending = state.maybe[id];
      if (pending) {
        updates.push({ eventId: pending.eventId, status: 'confirmed', at });
        confirmedRemovals.push({ eventId: pending.eventId, account: { id, username: member.u } });
        delete state.maybe[id];
        delete members[id];
      } else {
        const idForEvent = eventId(at, 'removed');
        state.maybe[id] = { eventId: idForEvent, since: at };
        events.push({ id: idForEvent, at, type: 'follow', change: 'removed', status: 'maybe', ...base, account: { id, username: member.u } });
      }
    }
  }
  return { state, events, updates, confirmedRemovals };
}

// After a confirmed removal, one profile check says what happened.
// `profile` is { exists: boolean } or null when the check failed.
export function classifyRemoval({ subject, list }, profile, { youUnfollowed = false } = {}) {
  if (!profile) return null;
  if (profile.exists === false) return 'unavailable';
  if (subject.isOwner && list === 'following') return youUnfollowed ? 'you-unfollowed' : 'removed-or-unfollowed';
  return 'unfollowed';
}

// Accounts that vanished as "unavailable" are rechecked daily.
export function applyAvailability(previous, { id, username, exists, at }) {
  const unavailable = { ...(previous || {}) };
  const events = [];
  if (exists === false) {
    if (!unavailable[id]) unavailable[id] = { username, since: at, checkedAt: at };
    else unavailable[id] = { ...unavailable[id], checkedAt: at };
  } else if (exists === true && unavailable[id]) {
    events.push({ id: eventId(at, 'back'), at, type: 'account', change: 'came-back', status: 'confirmed',
      account: { id, username: username || unavailable[id].username }, since: unavailable[id].since });
    delete unavailable[id];
  }
  return { unavailable, events };
}

// --- DMs ---

export function emptyThreadState() {
  return { messages: {}, users: [], isGroup: false, firstReadAt: null };
}

function senderOf(thread, fbid) {
  const user = thread.users.find((entry) => entry.fbid && entry.fbid === fbid);
  return user ? { id: user.id, username: user.username } : { id: '', username: '' };
}

// `read` is one parsed thread (from the inbox or a thread answer).
// `keep` decides what of each message is stored: 'record' (who and when),
// 'text' (plus text), 'thumbnail' or 'media' (plus media addresses; the
// host saves a small preview or the full file while it is still served).
export function applyThreadRead(previous, read, { at, ownerFbid = '', keep = 'text' }) {
  const state = {
    messages: { ...(previous?.messages || {}) },
    users: read.users.length ? read.users : previous?.users || [],
    isGroup: read.isGroup || previous?.isGroup === true,
    firstReadAt: previous?.firstReadAt || at,
  };
  const events = [];
  const readIds = new Set(read.messages.map((message) => message.id));
  const timed = read.messages.filter((message) => message.timestampMs > 0);
  const windowStart = timed.length ? Math.min(...timed.map((message) => message.timestampMs)) : null;

  if (previous?.firstReadAt && windowStart !== null) {
    for (const [id, cached] of Object.entries(previous.messages || {})) {
      if (readIds.has(id) || cached.unsentAt || cached.ts < windowStart) continue;
      state.messages[id] = { ...cached, unsentAt: at };
      events.push({ id: eventId(at, 'unsent'), at, type: 'dm', change: 'unsent', status: 'confirmed',
        thread: { fbid: read.fbid, isGroup: state.isGroup },
        account: cached.sender, fromYou: Boolean(ownerFbid && cached.senderFbid === ownerFbid),
        message: { id, ts: cached.ts, contentType: cached.type, text: cached.text ?? null, hasMedia: Boolean(cached.media?.length) } });
    }
  }
  for (const message of read.messages) {
    if (message.tombstone && state.messages[message.id] && !state.messages[message.id].unsentAt) {
      const cached = state.messages[message.id];
      state.messages[message.id] = { ...cached, unsentAt: at };
      events.push({ id: eventId(at, 'unsent'), at, type: 'dm', change: 'unsent', status: 'confirmed',
        thread: { fbid: read.fbid, isGroup: state.isGroup }, account: cached.sender,
        fromYou: Boolean(ownerFbid && cached.senderFbid === ownerFbid),
        message: { id: message.id, ts: cached.ts, contentType: cached.type, text: cached.text ?? null } });
      continue;
    }
    if (state.messages[message.id] || message.tombstone) continue;
    state.messages[message.id] = {
      ts: message.timestampMs,
      senderFbid: message.senderFbid,
      sender: senderOf(state, message.senderFbid),
      type: message.contentType,
      ...(keep === 'record' ? {} : { text: message.text }),
      ...((keep === 'thumbnail' || keep === 'media') && message.mediaUrls?.length ? { media: message.mediaUrls } : {}),
      seenAt: at,
    };
  }
  const ids = Object.keys(state.messages);
  if (ids.length > MAX_THREAD_MESSAGES) {
    ids.sort((a, b) => state.messages[a].ts - state.messages[b].ts);
    for (const id of ids.slice(0, ids.length - MAX_THREAD_MESSAGES)) {
      if (!state.messages[id].unsentAt) delete state.messages[id];
    }
  }
  return { state, events };
}

// Which threads the inbox says changed since the last deep read.
export function threadsNeedingRead(inboxThreads, dmState) {
  const due = [];
  for (const thread of inboxThreads) {
    const known = dmState?.threads?.[thread.fbid];
    const newest = thread.messages[thread.messages.length - 1];
    if (!known) { due.push(thread.fbid); continue; }
    if (newest && !known.messages[newest.id]) due.push(thread.fbid);
  }
  return due;
}

// --- Stories ---

// `reels` come from the stories tray; only watched people are tracked.
export function applyStoryTray(previous, reels, { at, watched }) {
  const state = { users: { ...(previous?.users || {}) } };
  const events = [];
  for (const reel of reels) {
    if (!watched.has(reel.userId)) continue;
    const known = state.users[reel.userId] || { items: {} };
    const items = { ...known.items };
    const live = new Set(reel.mediaIds);
    for (const [mediaId, item] of Object.entries(known.items)) {
      if (live.has(mediaId) || item.deletedAt) continue;
      const takenAt = item.takenAt;
      // Only call it deleted when it cannot have expired yet.
      if (takenAt && at < takenAt + DAY - 10 * 60_000) {
        items[mediaId] = { ...item, deletedAt: at };
        events.push({ id: eventId(at, 'story'), at, type: 'story', change: 'deleted', status: 'confirmed',
          account: { id: reel.userId, username: reel.username }, story: { mediaId, takenAt } });
      } else {
        delete items[mediaId];
      }
    }
    for (const mediaId of reel.mediaIds) {
      if (items[mediaId]) continue;
      const takenAt = mediaIdTime(mediaId);
      items[mediaId] = { firstSeen: at, takenAt: takenAt && takenAt <= at + 3_600_000 && takenAt > at - 2 * DAY ? takenAt : null };
    }
    for (const [mediaId, item] of Object.entries(items)) {
      const end = (item.takenAt || item.firstSeen) + 2 * DAY;
      if (at > end) delete items[mediaId];
    }
    state.users[reel.userId] = { items, checkedAt: at };
  }
  return { state, events };
}

// --- Posts ---

export function applyProfileCounts(previous, { id, username, counts, at }) {
  const events = [];
  const posts = counts?.posts;
  const before = previous?.posts;
  if (posts?.exact && before?.exact && posts.value < before.value) {
    events.push({ id: eventId(at, 'posts'), at, type: 'post', change: 'fewer-posts', status: 'confirmed',
      account: { id, username }, posts: { before: before.value, after: posts.value } });
  }
  return { state: { posts: posts || before || null, followers: counts?.followers || null, following: counts?.following || null, at }, events };
}

// --- Words ---

const at = (username) => (username ? `@${username}` : 'someone');

export function describeEvent(event) {
  const maybe = event.status === 'maybe' ? 'Maybe: ' : '';
  const who = at(event.account?.username);
  if (event.type === 'follow') {
    const owner = event.subject?.isOwner;
    const friend = at(event.subject?.username);
    if (event.change === 'renamed') return `${at(event.account.previousUsername)} is now ${who}`;
    if (event.change === 'added') {
      if (event.list === 'followers') return owner ? `${who} followed you` : `${who} followed ${friend}`;
      return owner ? `You followed ${who}` : `${friend} followed ${who}`;
    }
    // An account whose profile is gone did not unfollow anyone: it was
    // deactivated or deleted. Instagram shows the same page when it blocked
    // you, which matters on your own lists; on a friend's list it is rare.
    if (event.classification === 'unavailable') {
      const where = event.list === 'followers' ? 'followers' : 'following';
      return owner
        ? `${maybe}${who} deactivated or deleted their account, or blocked you (gone from your ${where})`
        : `${maybe}${who} deactivated or deleted their account (gone from ${friend}'s ${where})`;
    }
    let text;
    if (event.list === 'followers') text = owner ? `${who} unfollowed you` : `${who} unfollowed ${friend}`;
    else text = owner ? `You no longer follow ${who}` : `${friend} unfollowed ${who}`;
    if (event.classification === 'removed-or-unfollowed') text += ' (they removed you, or you unfollowed on another device)';
    return `${maybe}${text}`;
  }
  if (event.type === 'account' && event.change === 'came-back') return `${who} is back (account available again)`;
  if (event.type === 'dm') return event.fromYou ? 'You unsent a message' : `${who} unsent a message`;
  if (event.type === 'story') return `${who} deleted a story`;
  if (event.type === 'post') return `${who} has fewer posts (${event.posts.before} to ${event.posts.after}): deleted or archived`;
  return 'Change';
}
