import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstagramClient, createRequestBudget } from '../extension/watch/client.js';
import { describeEvent } from '../extension/watch/change-engine.js';
import { createWatchEngine } from '../extension/watch/engine.js';
import { createWatchStore } from '../extension/watch/store.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const homeHtml = (id = '100', username = 'owner_name') => `<html>${'x'.repeat(1200)}
<script>{"require":[["PolarisViewer",[],{"data":{"id":"${id}","username":"${username}"}}]]}</script>
<script>{"appScopedIdentity":"${id}"}</script>
<script>["DTSGInitialData",[],{"token":"dtsg-abc"}],["LSD",[],{"token":"lsd-abc"}],{"csrf_token":"csrf-abc"}</script></html>`;

// A small fake Instagram: lists by account, profiles, DM threads, and switches
// to make it rate-limit, fail one account, or sign in someone else.
function fakeInstagram() {
  const world = {
    viewer: { id: '100', username: 'owner_name' },
    lists: {},
    profiles: {},
    threads: {},
    failLists: new Set(),
    rateLimit: false,
    requests: [],
    stalls: null,
  };
  const reply = (status, body, url = 'https://www.instagram.com/') => ({ status, url, headers: { get: () => null }, text: async () => body });
  const fetchImpl = async (href, init) => {
    const url = new URL(href);
    world.requests.push(`${init.method} ${url.pathname}${url.searchParams.get('max_id') ? `?max_id=${url.searchParams.get('max_id')}` : ''}`);
    if (world.rateLimit) return reply(429, '');
    if (init.method === 'POST') {
      const body = new URLSearchParams(init.body);
      const name = body.get('fb_api_req_friendly_name');
      const variables = JSON.parse(body.get('variables'));
      const toNode = (fbid) => ({
        thread_fbid: fbid, is_group: false, viewer_id: '7100',
        users: [{ pk: '300', username: 'pal', interop_messaging_user_fbid: '7300' }],
        slide_messages: { edges: (world.threads[fbid] || []).map((message) => ({ node: {
          message_id: message.id, timestamp_ms: String(message.ts), sender_fbid: message.sender || '7300',
          content_type: 'TEXT', content: { text_body: message.text }, tombstone_reason: null,
        } })) },
      });
      if (name === 'PolarisDirectInboxQuery') {
        return reply(200, JSON.stringify({ data: { inbox: { edges: Object.keys(world.threads).map((fbid) => ({ node: toNode(fbid) })) } } }));
      }
      if (name === 'IGDThreadDetailQuery') {
        return reply(200, JSON.stringify({ data: { get_slide_thread_nullable: { as_ig_direct_thread: toNode(variables.thread_fbid) } } }));
      }
      return reply(200, 'for (;;);{"error":1}');
    }
    if (url.pathname === '/') return reply(200, homeHtml(world.viewer.id, world.viewer.username));
    const list = url.pathname.match(/^\/api\/v1\/friendships\/(\d+)\/(followers|following)\/$/);
    if (list) {
      const [, id, type] = list;
      if (world.failLists.has(id)) return reply(404, '<html>missing</html>', href);
      const query = url.searchParams.get('query') || '';
      const listed = (query && world.searchLists?.[`${id}:${type}`]) || world.lists[`${id}:${type}`] || [];
      const all = query ? listed.filter((uid) => `u${uid}`.includes(query)) : listed;
      const offset = Number(url.searchParams.get('max_id') || 0);
      if (world.stalls && world.stalls.at === world.requests.length) world.stalls.controller.abort();
      const page = all.slice(offset, offset + 25);
      const more = offset + 25 < all.length;
      return reply(200, JSON.stringify({ status: 'ok', users: page.map((uid) => ({ pk: uid, username: `u${uid}` })),
        has_more: more, ...(more ? { next_max_id: String(offset + 25) } : {}) }), href);
    }
    if (url.pathname === '/api/v1/feed/reels_tray/') return reply(200, JSON.stringify({ status: 'ok', tray: [] }), href);
    const profile = url.pathname.match(/^\/([a-z0-9._]+)\/$/);
    if (profile) {
      const known = world.profiles[profile[1]];
      if (known === false) return reply(200, `<html>${'n'.repeat(50)}</html>`, href);
      return reply(200, `<meta content="${known?.followers ?? 10} Followers, ${known?.following ?? 10} Following, ${known?.posts ?? 5} Posts" /><script>"page_id":"profilePage_${known?.id || '1'}"</script>`, href);
    }
    return reply(404, '', href);
  };
  return { world, fetchImpl };
}

function memoryKv() {
  const data = new Map();
  return { data, get: async (key) => structuredClone(data.get(key)), set: async (key, value) => { data.set(key, structuredClone(value)); }, remove: async (key) => { data.delete(key); } };
}

async function setup({ people = [], settings = {}, perHour = 10_000 } = {}) {
  const { world, fetchImpl } = fakeInstagram();
  const clock = { now: Date.UTC(2026, 11, 2, 9) };
  const now = () => clock.now;
  const kv = memoryKv();
  const store = createWatchStore({ kv, namespace: 'acct-100', now });
  const client = createInstagramClient({ fetchImpl, now, sleep: async () => {}, budget: createRequestBudget({ perHour, now }) });
  const alerts = [];
  const engine = createWatchEngine({ client, store, now, onEvents: (events) => alerts.push(...events) });
  await engine.updateSettings({ track: { stories: false, posts: false, dms: false }, ...settings });
  for (const person of people) await engine.addPerson(person);
  await engine.completeSetup();
  return { world, clock, store, engine, alerts, kv, client };
}

const ids = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => String(from + index));
const feed = async (store) => (await store.read('events')).items;

test('the first check takes quiet baselines for you and every friend', async () => {
  const ctx = await setup({ people: [{ id: '200', username: 'friend_one' }] });
  ctx.world.lists = { '100:followers': ids(1, 30), '100:following': ids(31, 40), '200:followers': ids(50, 60), '200:following': ids(61, 62) };
  const result = await ctx.engine.tick({ maxJobs: 10 });
  assert.equal(result.ran, 2);
  const meta = await ctx.store.read('meta');
  assert.deepEqual(meta.owner, { id: '100', username: 'owner_name' });
  assert.equal(meta.personStatus['100'].followers.whole, true);
  assert.equal(meta.personStatus['200'].following.count, 2);
  assert.equal((await feed(ctx.store)).length, 0);
  assert.equal(meta.status.state, 'watching');
  assert.ok(meta.status.wakeAt > ctx.clock.now);
});

test('an unfollow is settled in the same check: the profile is there and a list search no longer finds them', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ids(1, 5), '100:following': [] };
  await ctx.engine.tick({ maxJobs: 5 });
  ctx.world.lists['100:followers'] = ['1', '2', '3', '4'];
  ctx.world.profiles.u5 = { id: '5' };
  ctx.clock.now += 16 * MINUTE;
  const before = ctx.world.requests.length;
  await ctx.engine.tick({ maxJobs: 5 });
  const events = await feed(ctx.store);
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'confirmed', 'settled at once, no maybe left');
  assert.equal(events[0].classification, 'unfollowed');
  assert.equal(describeEvent(events[0]), '@u5 unfollowed you');
  assert.ok(!ctx.alerts.some((event) => event.status === 'maybe'), 'no "maybe" alert first');
  assert.ok(ctx.alerts.some((event) => event.status === 'confirmed'));
  const sent = ctx.world.requests.slice(before);
  assert.ok(sent.includes('GET /u5/'), 'one profile check');
  assert.equal(sent.filter((request) => request.startsWith('GET /api/v1/friendships/100/followers/')).length, 2, 'the read and one search, no second full read');
  assert.equal((await ctx.store.read('meta')).unseen, 1);
  await ctx.engine.markSeen();
  assert.equal((await ctx.store.read('meta')).unseen, 0);
});

test('a missing account that cannot be found is marked unavailable and rechecked daily', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ids(1, 3), '100:following': [] };
  await ctx.engine.tick({ maxJobs: 5 });
  ctx.world.lists['100:followers'] = ['1', '2'];
  ctx.world.profiles.u3 = false;
  ctx.clock.now += 16 * MINUTE;
  await ctx.engine.tick({ maxJobs: 5 });
  const [event] = await feed(ctx.store);
  assert.equal(event.classification, 'unavailable');
  assert.ok((await ctx.store.read('meta')).unavailable['3']);
  // Next day the account is back.
  ctx.world.profiles.u3 = { id: '3' };
  ctx.clock.now += 25 * HOUR;
  await ctx.engine.tick({ maxJobs: 5 });
  const events = await feed(ctx.store);
  assert.equal(describeEvent(events[events.length - 1]), '@u3 is back (account available again)');
});

test('a friend\'s missing followers are settled at once: gone accounts, real unfollows and missed rows', async () => {
  // Live 2026-12-17: three "maybe unfollowed" rows on a long friend list
  // waited hours; two were deactivated accounts and one a real unfollow.
  const ctx = await setup({ people: [{ id: '200', username: 'big_friend' }] });
  ctx.world.lists = { '100:followers': ['1'], '100:following': ['2'], '200:followers': ids(10, 30), '200:following': ['3'] };
  await ctx.engine.tick({ maxJobs: 10 });
  ctx.world.lists['200:followers'] = ids(10, 30).filter((id) => !['11', '12', '13', '14'].includes(id));
  ctx.world.profiles.u11 = false;
  ctx.world.profiles.u12 = false;
  ctx.world.profiles.u13 = { id: '13' };
  ctx.world.profiles.u14 = { id: '14' };
  // u14 still follows: the read missed it, the search finds it.
  ctx.world.searchLists = { '200:followers': [...ctx.world.lists['200:followers'], '14'] };
  ctx.clock.now += 2 * HOUR;
  await ctx.engine.tick({ maxJobs: 10 });
  const events = await feed(ctx.store);
  const about = (id) => events.find((event) => event.account.id === id);
  assert.equal(about('11').status, 'confirmed');
  assert.equal(about('11').classification, 'unavailable');
  assert.equal(describeEvent(about('11')), '@u11 deactivated or deleted their account (gone from @big_friend\'s followers)');
  assert.equal(about('12').classification, 'unavailable');
  assert.equal(describeEvent(about('13')), '@u13 unfollowed @big_friend');
  assert.equal(about('13').status, 'confirmed');
  assert.equal(about('14').status, 'dropped', 'a follower the read missed is not reported');
  const meta = await ctx.store.read('meta');
  assert.ok(meta.unavailable['11'] && meta.unavailable['12'], 'gone accounts are rechecked daily');
  const lists = await ctx.store.read('lists');
  assert.deepEqual(lists['200:followers'].maybe, {});
  assert.ok(lists['200:followers'].baseline.members['14'], 'kept in the baseline');
  assert.equal(lists['200:followers'].baseline.members['13'], undefined);
  assert.ok(!ctx.alerts.some((event) => event.status === 'maybe'));
});

test('maybes left by an older version are settled on the next check, before the read', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ids(1, 4), '100:following': [] };
  await ctx.engine.tick({ maxJobs: 5 });
  // As 5.0.1 left it: a maybe waiting for the next whole read.
  await ctx.store.transact(['lists', 'events'], ({ lists, events }) => {
    lists['100:followers'].maybe['4'] = { eventId: 'old-maybe', since: ctx.clock.now };
    events.items.push({ id: 'old-maybe', at: ctx.clock.now, type: 'follow', change: 'removed', status: 'maybe',
      subject: { id: '100', username: 'owner_name', isOwner: true }, list: 'followers', account: { id: '4', username: 'u4' } });
  });
  ctx.world.lists['100:followers'] = ids(1, 3);
  ctx.world.profiles.u4 = false;
  ctx.clock.now += 16 * MINUTE;
  await ctx.engine.tick({ maxJobs: 5 });
  const [event] = (await feed(ctx.store)).filter((item) => item.id === 'old-maybe');
  assert.equal(event.status, 'confirmed');
  assert.equal(event.classification, 'unavailable');
  assert.equal((await feed(ctx.store)).filter((item) => item.account?.id === '4').length, 1, 'no second event for the same account');
});

test('one friend failing never stops the others, and it retries in 15 minutes', async () => {
  const ctx = await setup({ people: [{ id: '200', username: 'friend_one' }, { id: '300', username: 'friend_two' }] });
  ctx.world.lists = { '100:followers': ['1'], '100:following': ['2'], '300:followers': ['3'], '300:following': ['4'] };
  ctx.world.failLists.add('200');
  await ctx.engine.tick({ maxJobs: 10 });
  const meta = await ctx.store.read('meta');
  assert.equal(meta.personStatus['200'].error.kind, 'route-unavailable');
  assert.match(meta.personStatus['200'].error.text, /no longer serves/);
  assert.equal(meta.personStatus['300'].followers.whole, true, 'friend_two was still read');
  const retryAt = meta.jobs['lists:200'].lastRunAt + HOUR;
  assert.equal(retryAt - ctx.clock.now, 15 * MINUTE);
});

test('a limit warning pauses everything with back-off; nothing is sent until it ends', async () => {
  const ctx = await setup({ people: [{ id: '200', username: 'friend_one' }] });
  ctx.world.lists = { '100:followers': ['1'], '100:following': ['2'], '200:followers': ['3'], '200:following': ['4'] };
  ctx.world.rateLimit = true;
  const result = await ctx.engine.tick({ maxJobs: 10 });
  assert.equal(result.stopped, 'rate-limited');
  let meta = await ctx.store.read('meta');
  assert.equal(meta.status.state, 'paused');
  assert.equal(meta.status.detail, 'Instagram asked to slow down.');
  assert.equal(meta.backoff.until - ctx.clock.now, 15 * MINUTE);
  const sent = ctx.world.requests.length;
  ctx.world.rateLimit = false;
  ctx.clock.now += 5 * MINUTE;
  await ctx.engine.tick({ maxJobs: 10 });
  assert.equal(ctx.world.requests.length, sent, 'still paused');
  ctx.clock.now += 11 * MINUTE;
  await ctx.engine.tick({ maxJobs: 10 });
  meta = await ctx.store.read('meta');
  assert.equal(meta.personStatus['200'].following.whole, true);
});

test('a different signed-in account stops checks and asks for you', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ['1'], '100:following': [] };
  await ctx.engine.tick({ maxJobs: 5 });
  ctx.world.viewer = { id: '555', username: 'someone_else' };
  // The signed-in page is re-read every 20 minutes (lists are by ID, so reads
  // in between still describe the right people).
  ctx.clock.now += 21 * MINUTE;
  const result = await ctx.engine.tick({ maxJobs: 5 });
  assert.equal(result.stopped, 'account-changed');
  const meta = await ctx.store.read('meta');
  assert.equal(meta.status.state, 'needs-you');
  assert.equal(meta.status.detail, 'A different account is signed in.');
  assert.equal(meta.owner.id, '100');
});

test('a new person is read right away, and the friend limit holds unless lifted', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ['1'], '100:following': ['2'], '400:followers': ['5'], '400:following': [] };
  await ctx.engine.tick({ maxJobs: 5 });
  await ctx.engine.addPerson({ id: '400', username: 'new_friend' });
  await ctx.engine.tick({ maxJobs: 1 });
  assert.equal((await ctx.store.read('meta')).personStatus['400'].followers.count, 1);
  for (let index = 0; index < 9; index += 1) await ctx.engine.addPerson({ id: String(500 + index), username: `p${index}` });
  await assert.rejects(ctx.engine.addPerson({ id: '999', username: 'one_more' }), /up to 10 people/);
  await ctx.engine.updateSettings({ uncapped: true });
  await ctx.engine.addPerson({ id: '999', username: 'one_more' });
  await assert.rejects(ctx.engine.addPerson({ id: '100', username: 'owner_name' }), /always watched/);
});

test('a check stopped mid-list resumes from the same page on the next tick', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ids(1, 60), '100:following': [] };
  const controller = new AbortController();
  // Stop after the second list page arrives.
  ctx.world.stalls = { at: 3, controller };
  const stopped = await ctx.engine.tick({ maxJobs: 5, signal: controller.signal });
  assert.equal(stopped.stopped, true);
  const checkpoints = await ctx.store.read('checkpoints');
  assert.ok(checkpoints['100:followers'], 'the unfinished read was saved');
  ctx.world.stalls = null;
  const before = ctx.world.requests.filter((entry) => entry.includes('/followers/')).length;
  await ctx.engine.tick({ maxJobs: 5 });
  const followerPages = ctx.world.requests.filter((entry) => entry.includes('/followers/')).slice(before);
  assert.ok(!followerPages.includes('GET /api/v1/friendships/100/followers/'), 'did not start over from page one');
  assert.equal((await ctx.store.read('meta')).personStatus['100'].followers.count, 60);
  assert.deepEqual(await ctx.store.read('checkpoints'), {});
});

test('only one check runs at a time', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ['1'], '100:following': [] };
  const [first, second] = await Promise.all([ctx.engine.tick({ maxJobs: 5 }), ctx.engine.tick({ maxJobs: 5 })]);
  assert.deepEqual(second, { skipped: 'busy' });
  assert.equal(first.ran, 1);
});

test('DMs wait for Instagram\'s query IDs, then catch an unsent message', async () => {
  const ctx = await setup({ settings: { track: { yourLists: false, dms: true, stories: false, posts: false } } });
  ctx.world.threads = { 9001: [{ id: 'mid.$a', ts: 1000, text: 'first' }, { id: 'mid.$b', ts: 2000, text: 'itspike test' }] };
  await ctx.engine.tick({ maxJobs: 1 });
  let meta = await ctx.store.read('meta');
  assert.equal(meta.jobs['dm-inbox'].outcome, 'query-unknown');
  await assert.rejects(ctx.engine.learnQuery('IGDSendMessageMutation', { docId: '1234567' }), /not on the Watch read list/);
  await ctx.engine.learnQuery('PolarisDirectInboxQuery', { docId: '28881837051457834', variables: { device_id_for_iris_subscription: 'x' } });
  await ctx.engine.learnQuery('IGDThreadDetailQuery', { docId: '40139187875726817', variables: { thread_fbid: '0', min_uq_seq_id: '5' } });
  ctx.clock.now += 16 * MINUTE;
  await ctx.engine.tick({ maxJobs: 5 });
  meta = await ctx.store.read('meta');
  assert.equal(meta.ownerFbid, '7100');
  assert.deepEqual(meta.dmQueue, [], 'the new thread was read in depth and left the queue');
  assert.equal((await feed(ctx.store)).length, 0, 'first sight only caches');
  // The second account unsends "itspike test".
  ctx.world.threads['9001'] = [{ id: 'mid.$a', ts: 1000, text: 'first' }];
  ctx.clock.now += 6 * MINUTE;
  await ctx.engine.tick({ maxJobs: 5 });
  const [event] = await feed(ctx.store);
  assert.equal(describeEvent(event), '@pal unsent a message');
  assert.equal(event.message.text, 'itspike test');
  const threadRequests = ctx.world.requests.filter((entry) => entry.startsWith('POST'));
  assert.ok(threadRequests.length >= 3);
});

test('messages DM Unsend removed for you are not reported; anyone else\'s still are', async () => {
  const ctx = await setup({ settings: { track: { yourLists: false, dms: true, stories: false, posts: false } } });
  await ctx.engine.learnQuery('PolarisDirectInboxQuery', { docId: '28881837051457834', variables: {} });
  await ctx.engine.learnQuery('IGDThreadDetailQuery', { docId: '40139187875726817', variables: { thread_fbid: '0' } });
  const mine = { id: 'mid.$m', ts: 2000, text: 'mine', sender: '7100' };
  const theirs = { id: 'mid.$t', ts: 3000, text: 'theirs' };
  const first = { id: 'mid.$a', ts: 1000, text: 'first' };
  const last = { id: 'mid.$z', ts: 4000, text: 'last' };
  ctx.world.threads = { 9001: [first, mine, theirs, last], 9002: [first, mine, last] };
  await ctx.engine.tick({ maxJobs: 5 });
  await ctx.store.transact(['meta'], ({ meta }) => { meta.recentUnsends = { 9001: ctx.clock.now }; });
  ctx.world.threads = { 9001: [first, last], 9002: [first, last] };
  ctx.clock.now += 16 * MINUTE;
  await ctx.engine.tick({ maxJobs: 5 });
  const events = await feed(ctx.store);
  assert.deepEqual(events.map((event) => [event.thread?.fbid ?? event.threadId ?? event.fbid, describeEvent(event)]).sort(),
    [['9001', '@pal unsent a message'], ['9002', 'You unsent a message']]);
});

test('the hourly budget remembers the last hour\'s requests across a restart', async () => {
  // Live 2026-12-01: each app restart reset the in-memory budget to zero, and
  // after a day of restarts Instagram asked Watch to slow down.
  const { world, fetchImpl } = fakeInstagram();
  const clock = { now: Date.UTC(2026, 11, 2, 9) };
  const kv = memoryKv();
  const store = createWatchStore({ kv, namespace: 'acct-100', now: () => clock.now });
  await store.transact(['log'], ({ log }) => {
    for (let index = 0; index < 230; index += 1) {
      log.entries.push({ kind: 'request', at: clock.now - 30 * MINUTE + index, route: 'friendships', outcome: 'ok' });
    }
    log.entries.push({ kind: 'request', at: clock.now - 2 * HOUR, route: 'home', outcome: 'ok' });
  });
  const budget = createRequestBudget({ perHour: 240, now: () => clock.now });
  const client = createInstagramClient({ fetchImpl, now: () => clock.now, sleep: async () => {}, budget });
  const engine = createWatchEngine({ client, store, now: () => clock.now });
  await engine.seedBudget();
  assert.equal(budget.remaining(), 10, 'the 230 requests of the last half hour still count; the older one does not');
  await engine.seedBudget();
  assert.equal(budget.remaining(), 10, 'seeding happens once');
  clock.now += 31 * MINUTE;
  assert.equal(budget.remaining(), 240, 'they leave the window an hour after they were made');
  assert.equal(world.requests.length, 0);
});

test('the request log holds routes and outcomes, never response content', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ['1'], '100:following': [] };
  await ctx.engine.tick({ maxJobs: 5 });
  const { entries } = await ctx.store.read('log');
  assert.ok(entries.some((entry) => entry.route === 'friendships' && entry.outcome === 'ok'));
  assert.ok(entries.some((entry) => entry.kind === 'job' && entry.job === 'lists:100'));
  assert.doesNotMatch(JSON.stringify(entries), /dtsg-abc|lsd-abc|csrf-abc|u1/);
});

test('during setup, Check now confirms the account and reads your lists once, nothing else', async () => {
  const { world, fetchImpl } = fakeInstagram();
  const clock = { now: Date.UTC(2026, 11, 2, 9) };
  const store = createWatchStore({ kv: memoryKv(), namespace: 'acct-100', now: () => clock.now });
  const client = createInstagramClient({ fetchImpl, now: () => clock.now, sleep: async () => {} });
  const engine = createWatchEngine({ client, store, now: () => clock.now });
  world.lists = { '100:followers': ['1', '2'], '100:following': ['3'] };
  await engine.tick();
  assert.equal(world.requests.length, 0, 'nothing is read before you ask');
  await engine.checkNow();
  const result = await engine.tick();
  assert.equal(result.ran, 1);
  const meta = await store.read('meta');
  assert.equal(meta.owner.id, '100');
  assert.equal(meta.setupDone, false);
  assert.equal(meta.status.state, 'setting-up');
  assert.equal(meta.personStatus['100'].followers.count, 2);
  const sent = world.requests.length;
  await engine.tick();
  assert.equal(world.requests.length, sent, 'one read only until setup finishes');
});

test('an account saved without its username learns it on the next tick, in setup or after', async () => {
  const { world, fetchImpl } = fakeInstagram();
  const clock = { now: Date.UTC(2026, 11, 2, 9) };
  const store = createWatchStore({ kv: memoryKv(), namespace: 'acct-100', now: () => clock.now });
  const client = createInstagramClient({ fetchImpl, now: () => clock.now, sleep: async () => {} });
  const engine = createWatchEngine({ client, store, now: () => clock.now });
  // Live 2026-12-01: an older parser saved the account with no username.
  await store.transact(['meta'], ({ meta }) => { meta.owner = { id: '100', username: '' }; });
  await engine.tick();
  assert.deepEqual((await store.read('meta')).owner, { id: '100', username: 'owner_name' });
  assert.equal(world.requests.length, 1, 'one home-page read, nothing else during setup');
  await engine.tick();
  assert.equal(world.requests.length, 1, 'a known username is not read again');

  world.viewer = { id: '100', username: '' };
  await store.transact(['meta'], ({ meta }) => { meta.owner = { id: '100', username: '' }; });
  client.forgetSession();
  await engine.tick();
  assert.equal((await store.read('meta')).status.state, 'setting-up', 'a page with no username never stops Watch');
});

test('a friend list Instagram does not show you is never a baseline, so showing it later reports nobody', async () => {
  // Live 2026-12-01: a private account's lists came back empty (status ok, no
  // rows) while its profile said 1,230 followers and 1,150 following.
  const ctx = await setup({ people: [{ id: '200', username: 'private_friend' }] });
  ctx.world.lists = { '100:followers': ['1'], '100:following': ['2'] };
  ctx.world.profiles.private_friend = { id: '200', followers: 1230, following: 1150, posts: 0 };
  await ctx.engine.tick();
  const meta = await ctx.store.read('meta');
  assert.equal(meta.personStatus['200'].followers.reason, 'not-shown');
  assert.equal(meta.personStatus['200'].following.whole, false);
  const lists = await ctx.store.read('lists');
  assert.equal(lists['200:followers'], undefined, 'no empty baseline is kept');
  assert.equal(lists['200:following'], undefined);
  const profileReads = ctx.world.requests.filter((request) => request === 'GET /private_friend/').length;
  assert.equal(profileReads, 1, 'one profile read settles both lists');

  // They accept your follow request: the lists appear, and that first read
  // is a quiet starting point.
  ctx.world.lists['200:followers'] = ids(1000, 1029);
  ctx.world.lists['200:following'] = ids(2000, 2009);
  ctx.clock.now += 2 * HOUR;
  await ctx.engine.tick();
  const after = await ctx.store.read('meta');
  assert.equal(after.personStatus['200'].followers.whole, true);
  assert.equal(after.personStatus['200'].followers.count, 30);
  assert.equal((await feed(ctx.store)).length, 0, 'nobody is reported as new');

  // A friend whose profile really shows nobody keeps an empty baseline.
  const empty = await setup({ people: [{ id: '300', username: 'brand_new' }] });
  empty.world.lists = { '100:followers': ['1'], '100:following': ['2'] };
  empty.world.profiles.brand_new = { id: '300', followers: 0, following: 0, posts: 0 };
  await empty.engine.tick();
  assert.equal((await empty.store.read('meta')).personStatus['300'].followers.whole, true);
  assert.ok((await empty.store.read('lists'))['300:followers'].baseline, 'a real empty list is a baseline');
});

test('a friend\'s long list stops at the budget reserve and waits; your own lists and DMs keep running', async () => {
  // Live 2026-12-01: one friend's 1,403 + 1,399 accounts used the whole
  // hourly budget, and Watch paused everything for 46 minutes.
  const ctx = await setup({ people: [{ id: '200', username: 'big_friend' }], perHour: 100, settings: { requestsPerHour: 100 } });
  ctx.world.lists = { '100:followers': ['1'], '100:following': ['2'], '200:followers': ids(1, 1400), '200:following': ids(5001, 6400) };
  await ctx.engine.tick({ maxJobs: 10 });
  let meta = await ctx.store.read('meta');
  assert.notEqual(meta.status.state, 'paused', 'nothing is paused');
  assert.ok(!(meta.backoff?.until > ctx.clock.now), 'no back-off is set');
  assert.ok(meta.personStatus['200'].waiting.until > ctx.clock.now, 'the friend waits for the budget');
  assert.equal(meta.jobs['lists:200'].outcome, 'waiting');
  const friendReads = ctx.world.requests.filter((request) => request.includes('/friendships/200/')).length;
  assert.ok(friendReads > 0 && friendReads <= 40, `the friend stops at the 60-request reserve (read ${friendReads})`);
  assert.ok(meta.personStatus['100'].followers.whole, 'your own lists were read');

  // Your own lists come round again before the friend's wait ends, and run.
  const before = ctx.world.requests.length;
  ctx.clock.now += 16 * MINUTE;
  await ctx.engine.tick({ maxJobs: 10 });
  meta = await ctx.store.read('meta');
  assert.ok(ctx.world.requests.slice(before).some((request) => request.includes('/100/')), 'your lists are read');
  assert.ok(!ctx.world.requests.slice(before).some((request) => request.includes('/200/')), 'the friend still waits');

  // Once the budget frees up, the friend's read carries on from its checkpoint.
  ctx.clock.now = meta.personStatus['200'].waiting.until + 1;
  await ctx.engine.tick({ maxJobs: 10 });
  assert.ok(ctx.world.requests.slice(before).some((request) => request.includes('/200/')), 'the friend\'s read continues');
});

test('a pause for Watch\'s own hourly budget ends when the budget has room, as after a restart', async () => {
  const ctx = await setup();
  ctx.world.lists = { '100:followers': ['1'], '100:following': ['2'] };
  await ctx.store.transact(['meta'], ({ meta }) => {
    meta.backoff = { until: ctx.clock.now + 40 * MINUTE, reason: 'budget' };
  });
  await ctx.engine.tick();
  const meta = await ctx.store.read('meta');
  assert.ok(!(meta.backoff.until > ctx.clock.now), 'the stale pause is cleared');
  assert.ok(meta.personStatus['100'].followers.whole, 'checks run again');
  // Instagram's own slow-down is never cleared early.
  await ctx.store.transact(['meta'], ({ meta: draft }) => { draft.backoff = { until: ctx.clock.now + 40 * MINUTE, step: 1 }; });
  ctx.clock.now += 16 * MINUTE;
  await ctx.engine.tick();
  assert.ok((await ctx.store.read('meta')).backoff.until > ctx.clock.now);
});

test('a long friend list is read in steps between other reads, then becomes the baseline', async () => {
  const ctx = await setup({ people: [{ id: '200', username: 'big_friend' }] });
  const big = ids(1, 620);
  ctx.world.lists = { '100:followers': ['1'], '100:following': ['2'], '200:followers': big, '200:following': ['3'] };
  // Instagram shuffles: each request of the big list repeats one row of the page.
  const original = ctx.world.lists['200:followers'];
  let shuffle = 0;
  Object.defineProperty(ctx.world.lists, '200:followers', { get() {
    shuffle += 1;
    const rows = original.slice();
    rows[(shuffle * 13) % rows.length] = rows[(shuffle * 13 + 1) % rows.length];
    return rows;
  } });
  await ctx.engine.tick({ maxJobs: 10 });
  let meta = await ctx.store.read('meta');
  assert.equal(meta.personStatus['200'].reading.list, 'followers', 'first pass done, more to come');
  const due = meta.jobs['lists:200'].lastRunAt + 60 * MINUTE - ctx.clock.now;
  assert.equal(due, 5 * MINUTE, 'the next pass comes back in five minutes');
  for (let round = 0; round < 8 && (await ctx.store.read('meta')).personStatus['200'].reading; round += 1) {
    ctx.clock.now += 5 * MINUTE + 1;
    await ctx.engine.tick({ maxJobs: 10 });
  }
  meta = await ctx.store.read('meta');
  assert.equal(meta.personStatus['200'].reading, undefined);
  assert.equal(meta.personStatus['200'].followers.whole, true);
  assert.equal(meta.personStatus['200'].followers.count, 620);
});
