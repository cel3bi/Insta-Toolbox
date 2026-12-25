import assert from 'node:assert/strict';
import test from 'node:test';

import { CHECK_PASSES, FRESH_MS, NOTIFY_AFTER_MS, RESULT_KEY, compareLists, createMutualChecker, usernameFromInput } from '../desktop/mutual-checker.mjs';
import { WatchError } from '../extension/watch/errors.js';
import { createWatchStore } from '../extension/watch/store.js';

const NOW = Date.UTC(2026, 11, 25, 9);
const names = (rows) => rows.map((row) => row.username);

function memoryKv() {
  const map = new Map();
  return { map, get: async (key) => structuredClone(map.get(key)), set: async (key, value) => { map.set(key, structuredClone(value)); }, remove: async (key) => { map.delete(key); } };
}

const profileHtml = (id, followers, following) => `<meta property="og:description" content="${followers} Followers, ${following} Following, 12 Posts" /><script>"page_id":"profilePage_${id}"</script>`;

function fakeClient({ profiles = {}, lists = {}, fail = () => null } = {}) {
  const calls = [];
  return {
    calls,
    async pause(signal) { if (signal?.aborted) throw new WatchError('aborted', 'stopped'); },
    async get(path, { params = {} } = {}) {
      calls.push(path);
      const failure = fail(path, calls.length);
      if (failure) throw failure;
      const list = path.match(/^\/api\/v1\/friendships\/(\d+)\/(followers|following)\/$/);
      if (list) {
        const all = lists[`${list[1]}:${list[2]}`] || [];
        const offset = Number(params.max_id || 0);
        const more = offset + 25 < all.length;
        return { status: 200, text: '', notFound: false, json: { status: 'ok', users: all.slice(offset, offset + 25).map((id) => ({ pk: id, username: `u${id}` })), has_more: more, ...(more ? { next_max_id: String(offset + 25) } : {}) } };
      }
      const known = profiles[path.slice(1, -1)];
      if (!known) return { status: 404, text: '', json: null, notFound: true };
      return { status: 200, text: known, json: null, notFound: false };
    },
  };
}

async function setup({ client = fakeClient(), kv = memoryKv(), meta: edit = () => {}, lists = {} } = {}) {
  const clock = { now: NOW };
  const store = createWatchStore({ kv: memoryKv(), namespace: 'desktop', now: () => clock.now });
  await store.transact(['meta', 'lists'], ({ meta, lists: doc }) => {
    meta.owner = { id: '100', username: 'me' };
    meta.people = [{ id: '200', username: 'watched' }];
    edit(meta);
    Object.assign(doc, lists);
  });
  const waits = [];
  const notes = [];
  const clicks = [];
  class Notification {
    static isSupported() { return true; }
    constructor(options) { this.options = options; this.handlers = {}; notes.push(this); }
    on(name, fn) { this.handlers[name] = fn; }
    show() {}
  }
  const tool = createMutualChecker({
    client, store, kv, Notification, onNotificationClick: () => clicks.push('open'),
    now: () => clock.now, wait: async (ms) => { waits.push(ms); clock.now += ms; },
  });
  await tool.init();
  const check = async (username) => {
    await tool.start({ username });
    while (tool.running) await new Promise(setImmediate);
    return tool.snapshot();
  };
  return { tool, clock, store, kv, waits, notes, clicks, check, client };
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => String(from + index));
const baseline = (ids, wholeAt) => ({ baseline: { wholeAt, members: Object.fromEntries(ids.map((id) => [id, { u: `u${id}` }])) } });

test('a username, an @name or a profile link', () => {
  assert.equal(usernameFromInput(' @Some.Name '), 'some.name');
  assert.equal(usernameFromInput('https://www.instagram.com/Some_Name/?hl=en'), 'some_name');
  assert.equal(usernameFromInput('instagram.com/some_name'), 'some_name');
  assert.equal(usernameFromInput('two words'), '');
  assert.equal(usernameFromInput(''), '');
});

test('lists are compared by account, not by name', () => {
  const result = compareLists([{ id: '1', username: 'b' }, { id: '2', username: 'a' }], [{ id: '2', username: 'a_new_name' }, { id: '3', username: 'c' }]);
  assert.deepEqual(names(result.notFollowingBack), ['c']);
  assert.deepEqual(names(result.notFollowedBack), ['b']);
  assert.deepEqual(names(result.mutual), ['a']);
});

test('someone else is read live, and the result is kept', async () => {
  const client = fakeClient({ profiles: { someone: profileHtml('300', 60, 40) }, lists: { '300:followers': range(1, 60), '300:following': range(31, 70) } });
  const ctx = await setup({ client });
  const done = await ctx.check('@Someone');
  assert.equal(done.problem, null);
  assert.equal(done.result.username, 'someone');
  assert.deepEqual(done.result.notes, []);
  const { lists } = ctx.tool.readResult({ key: done.result.key });
  assert.deepEqual([lists.notFollowingBack.length, lists.notFollowedBack.length, lists.mutual.length], [10, 30, 30]);
  assert.equal(ctx.tool.readResult({ key: 'other' }), null);
  // A restart shows the last result again.
  const again = await setup({ kv: ctx.kv });
  assert.equal(again.tool.snapshot().result.username, 'someone');
  await again.tool.clear();
  assert.equal(ctx.kv.map.has(RESULT_KEY), false);
});

test('your own account and a friend Watch just read need no requests', async () => {
  const lists = {
    '100:followers': baseline(['1', '2'], NOW - 3 * FRESH_MS), '100:following': baseline(['2', '3'], NOW - 3 * FRESH_MS),
    '200:followers': baseline(['5'], NOW - FRESH_MS / 2), '200:following': baseline(['6'], NOW - 1_000),
  };
  const ctx = await setup({ lists });
  const own = await ctx.check('me');
  assert.deepEqual(names(ctx.tool.readResult({ key: own.result.key }).lists.notFollowingBack), ['u3']);
  const friend = await ctx.check('watched');
  assert.equal(friend.result.source, 'watch');
  assert.equal(friend.result.at, NOW - FRESH_MS / 2, 'as old as the older list');
  assert.equal(ctx.client.calls.length, 0);
  // An older read is not used.
  const client = fakeClient({ profiles: { watched: profileHtml('200', 1, 1) }, lists: { '200:followers': ['5'], '200:following': ['5'] } });
  const stale = await setup({ client, lists: { ...lists, '200:followers': baseline(['5'], NOW - FRESH_MS - 1) } });
  assert.equal((await stale.check('watched')).result.source, 'live');
});

test('missing, private and rate-limited accounts say so', async () => {
  const client = fakeClient({ profiles: { hidden: profileHtml('400', 12, 9), nobody: profileHtml('500', 0, 0) } });
  const ctx = await setup({ client });
  await assert.rejects(ctx.tool.start({ username: 'not a name' }), /Type a username/);
  assert.match((await ctx.check('gone')).problem.text, /@gone is not on Instagram/);
  assert.match((await ctx.check('hidden')).problem.text, /probably private/);
  const empty = await ctx.check('nobody');
  assert.equal(empty.problem, null, 'an account with nobody in its lists is not private');
  assert.equal(empty.result.username, 'nobody');

  const limited = await setup({ client: fakeClient({ fail: () => new WatchError('rate-limited', '', { retryAfterMs: 60_000 }) }) });
  assert.match((await limited.check('someone')).problem.text, /slow down/);
  const meta = await limited.store.read('meta');
  assert.ok(meta.backoff.until > NOW, 'Watch pauses too');
  await assert.rejects(limited.tool.start({ username: 'someone' }), /asked the app to slow down/);
});

test('the check waits for its own allowance and carries on from the same page', async () => {
  let refused = false;
  const client = fakeClient({
    profiles: { someone: profileHtml('300', 60, 1) },
    lists: { '300:followers': range(1, 60), '300:following': ['1'] },
    fail: (path, count) => { if (count === 4 && !refused) { refused = true; return new WatchError('budget', '', { retryAfterMs: 90_000 }); } return null; },
  });
  const ctx = await setup({ client });
  const done = await ctx.check('someone');
  assert.equal(done.problem, null);
  assert.deepEqual(ctx.waits, [90_000]);
  assert.equal(client.calls.filter((path) => path.endsWith('/followers/')).length, 4, 'three pages, one of them asked twice');
});

test('Stop leaves the last result alone', async () => {
  const client = fakeClient({ profiles: { someone: profileHtml('300', 60, 1) }, lists: { '300:followers': range(1, 60), '300:following': ['1'] } });
  const ctx = await setup({ client });
  const first = await ctx.check('someone');
  await ctx.tool.start({ username: 'someone' });
  await assert.rejects(ctx.tool.start({ username: 'someone' }), /already running/);
  while (!ctx.tool.snapshot().check.list) await Promise.resolve();
  assert.deepEqual(ctx.tool.snapshot().check.total, { followers: 60, following: 1 }, 'the profile says how many to expect');
  ctx.tool.stop();
  while (ctx.tool.running) await new Promise(setImmediate);
  assert.equal(ctx.tool.snapshot().problem, null);
  assert.equal(ctx.tool.snapshot().result.key, first.result.key);
  assert.ok(CHECK_PASSES > 6);
});

test('a long check ends with a notification, a quick one or a stopped one does not', async () => {
  const lists = { '7:followers': ['1', '2'], '7:following': ['1', '2', '3'] };
  const profiles = { someone: profileHtml('7', 2, 3) };
  const clock = { slow: 0 };
  const client = fakeClient({ profiles, lists });
  const { tool, check, notes, clicks, clock: time } = await setup({ client });
  const read = client.get;
  client.get = async (...args) => { time.now += clock.slow; return read(...args); };

  await check('someone');
  assert.equal(notes.length, 0);

  clock.slow = NOTIFY_AFTER_MS;
  await check('someone');
  assert.deepEqual(notes.map((note) => note.options), [{ title: 'Mutual Checker finished: @someone', body: "1 doesn't follow back." }]);
  notes[0].handlers.click();
  assert.deepEqual(clicks, ['open']);

  await check('nobody_here');
  assert.equal(notes[1].options.title, 'Mutual Checker stopped');

  await tool.start({ username: 'someone' });
  tool.stop();
  while (tool.running) await new Promise(setImmediate);
  assert.equal(notes.length, 2);
});
