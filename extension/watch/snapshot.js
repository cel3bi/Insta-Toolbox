// What every Watch screen draws from: one read-only snapshot of the store,
// plus the one-line status. Shared by the extension, the userscript lite
// mode and the desktop app so they say exactly the same things.

import { describeEvent } from './change-engine.js';
import { describeError } from './errors.js';

const MINUTE = 60_000;
export const SNAPSHOT_EVENTS = 300;
// Settings -> Alerts -> "Send a test notification", the same in every host.
export const TEST_NOTIFICATION = Object.freeze({
  title: 'Insta Toolbox Watch',
  body: 'Test notification. Click it to open your feed.',
});
export const SNAPSHOT_LOG = 400;

export function statusText(meta, now = Date.now()) {
  const status = meta?.status || {};
  const clock = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const when = (at) => {
    if (!at) return '';
    const minutes = Math.max(0, Math.round((at - now) / MINUTE));
    if (minutes < 1) return 'in under a minute';
    if (minutes < 90) return `in ${minutes} min`;
    return `at ${clock(at)}`;
  };
  switch (status.state) {
    case 'checking': return status.detail ? `Checking ${status.detail}.` : 'Checking.';
    case 'paused': return `Paused until ${clock(status.wakeAt || now)}: ${status.detail || describeError({ kind: 'rate-limited' })}`;
    case 'needs-you': return `Needs you: ${status.detail || describeError({ kind: 'signed-out' })}`;
    case 'watching': return `Watching. Next check ${when(status.wakeAt) || 'soon'}.`;
    default: return meta?.setupDone ? 'Starting.' : 'Setting up.';
  }
}

export async function buildSnapshot(store, { now = Date.now(), events: eventLimit = SNAPSHOT_EVENTS, log: logLimit = SNAPSHOT_LOG } = {}) {
  const [meta, events, log, lists, dm] = await Promise.all([
    store.read('meta'), store.read('events'), store.read('log'), store.read('lists'), store.read('dm'),
  ]);
  const directory = {};
  if (meta.owner) {
    for (const list of ['followers', 'following']) {
      const members = lists[`${meta.owner.id}:${list}`]?.baseline?.members || {};
      for (const [id, member] of Object.entries(members)) {
        directory[id] = { ...(directory[id] || { id, username: member.u }), [list]: true };
      }
    }
  }
  const people = [
    ...(meta.owner ? [{ ...meta.owner, isOwner: true }] : []),
    ...meta.people.map((person) => ({ ...person, isOwner: false })),
  ].map((person) => ({
    ...person,
    status: meta.personStatus[person.id] || null,
    counts: Object.fromEntries(['followers', 'following'].map((list) => [
      list, Object.keys(lists[`${person.id}:${list}`]?.baseline?.members || {}).length || null,
    ])),
  }));
  const threads = Object.entries(dm.threads || {}).map(([fbid, thread]) => ({
    fbid,
    isGroup: thread.isGroup,
    users: (thread.users || []).map((user) => ({ id: user.id, username: user.username })),
    messages: Object.keys(thread.messages || {}).length,
    // When the newest message Watch has seen was sent.
    lastAt: Object.values(thread.messages || {}).reduce((latest, message) => Math.max(latest, Number(message.ts) || 0), 0),
  }));
  return {
    meta: {
      ...meta,
      // Query IDs and variables stay in the worker.
      queries: Object.fromEntries(Object.entries(meta.queries || {}).map(([name, value]) => [name, { learnedAt: value.learnedAt, source: value.source }])),
    },
    people,
    events: events.items.slice(-eventLimit).map((event) => ({ ...event, text: describeEvent(event) })),
    totalEvents: events.items.length,
    log: log.entries.slice(-logLimit),
    directory: Object.values(directory).sort((a, b) => a.username.localeCompare(b.username)),
    threads,
    statusText: statusText(meta, now),
  };
}
