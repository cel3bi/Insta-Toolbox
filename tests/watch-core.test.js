import assert from 'node:assert/strict';
import test from 'node:test';
import { GRAPHQL_QUERIES, assertReadOnlyQuery, routeForGet } from '../extension/watch/allowlist.js';
import {
  applyAvailability, applyListRead, applyProfileCounts, applyStoryTray, applyThreadRead, classifyRemoval,
  describeEvent, emptyListState, threadsNeedingRead,
} from '../extension/watch/change-engine.js';
import { classifyResponse, createInstagramClient, createRequestBudget } from '../extension/watch/client.js';
import { WatchError, describeError } from '../extension/watch/errors.js';
import { importFriendWatch47 } from '../extension/watch/import-47.js';
import { readList } from '../extension/watch/list-reader.js';
import {
  jazoest, mediaIdTime, objectTextAfter, parseDirectThreads, parseFriendshipPage, parseGraphqlText, parseHomeSession, parseProfileHtml, parseReelsTray,
} from '../extension/watch/parsers.js';
import {
  BACKOFF_STEPS_MS, DEFAULT_SETTINGS, backoffAfterLimit, canAddFriend, estimateFriendCycle, listIntervalMs, nextJob, planJobs,
} from '../extension/watch/scheduler.js';
import { appendEvents, applyEventUpdates, createWatchStore, normalizeMeta, unseenCount } from '../extension/watch/store.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const OWNER = { id: '100', username: 'owner_name', isOwner: true };
const FRIEND = { id: '200', username: 'friend_one', isOwner: false };

// --- Allowlist ---

test('only the listed GET routes reach Instagram', () => {
  assert.equal(routeForGet('https://www.instagram.com/'), 'home');
  assert.equal(routeForGet('https://www.instagram.com/some.user_1/'), 'profile');
  assert.equal(routeForGet('https://www.instagram.com/api/v1/friendships/123/followers/?count=25'), 'friendships');
  assert.equal(routeForGet('https://www.instagram.com/api/v1/friendships/123/following/'), 'friendships');
  assert.equal(routeForGet('https://www.instagram.com/api/v1/feed/reels_tray/'), 'reels-tray');
  for (const blocked of [
    'https://www.instagram.com/api/v1/friendships/create/123/',
    'https://www.instagram.com/api/v1/direct_v2/inbox/',
    'https://www.instagram.com/accounts/edit/',
    'https://www.instagram.com/direct/',
    'https://www.instagram.com/api/',
    'https://example.com/',
    'https://www.instagram.com/api/v1/friendships/0/followers/',
  ]) {
    assert.throws(() => routeForGet(blocked), (error) => error instanceof WatchError && error.kind === 'blocked-request', blocked);
  }
});

test('GraphQL is limited to read-only queries by exact name and safe variables', () => {
  assert.deepEqual(Object.keys(GRAPHQL_QUERIES).sort(), ['IGDThreadDetailQuery', 'PolarisDirectInboxQuery']);
  assert.equal(assertReadOnlyQuery('PolarisDirectInboxQuery', { device_id_for_iris_subscription: 'x' }), 'dm-inbox');
  assert.equal(assertReadOnlyQuery('IGDThreadDetailQuery', { thread_fbid: '1', min_uq_seq_id: null }), 'dm-thread');
  for (const name of ['IGDMarkThreadReadMutation', 'useIGDSendMessageMutation', 'PolarisUnfollowMutation', 'SomethingElseQuery', '']) {
    assert.throws(() => assertReadOnlyQuery(name, {}), /not on the Watch read list|not a read-only query/, name);
  }
  for (const variables of [{ tasks: [{ label: 1 }] }, { input: { text: 'hi' } }, { nested: { mark_as_read: true } }, [], null]) {
    assert.throws(() => assertReadOnlyQuery('IGDThreadDetailQuery', variables), WatchError);
  }
});

// --- Parsers ---

const homeHtml = ({ id = '100', username = 'owner_name', scoped = id } = {}) => `<html>${'x'.repeat(1200)}
<script type="application/json">{"require":[["PolarisViewer",[],{"data":{"id":"${id}","username":"${username}","full_name":"Owner"}}]]}</script>
<script>{"appScopedIdentity":"${scoped}"}</script>
<script>["DTSGInitialData",[],{"token":"dtsg-abc"}],["LSD",[],{"token":"lsd-abc"}],{"csrf_token":"csrf-abc","__spin_r":1234,"__spin_b":"trunk","__spin_t":99}</script></html>`;

test('the home page binds the signed-in account only when both records agree', () => {
  const bound = parseHomeSession(homeHtml());
  assert.equal(bound.state, 'bound');
  assert.equal(bound.viewerId, '100');
  assert.equal(bound.username, 'owner_name');
  assert.deepEqual({ ...bound.tokens }, { fbDtsg: 'dtsg-abc', lsd: 'lsd-abc', csrf: 'csrf-abc' });
  assert.equal(bound.config.spinR, '1234');
  assert.equal(parseHomeSession(homeHtml({ scoped: '101' })).state, 'unknown');
  assert.equal(parseHomeSession(`<html>${'y'.repeat(2000)}</html>`).state, 'signed-out');
  assert.equal(parseHomeSession('').state, 'unknown');
  assert.equal(jazoest('ab'), `2${97 + 98}`);
});

test('the username is found however far into the viewer record Instagram puts it', () => {
  // Live 2026-12-01: two 624-character profile-photo addresses came first,
  // and "username" sat about 2,000 characters in.
  const photo = `https://scontent.cdninstagram.com/v/${'a'.repeat(560)}?x=1\\u0026y={2}`;
  const html = `<html>${'x'.repeat(1200)}<script type="application/json">{"require":[["PolarisViewer",[],{"data":{"biography":"brace } and quote \\" inside",`
    + `"id":"100","profile_pic_url":"${photo}","profile_pic_url_hd":"${photo}","username":"owner_name","full_name":"Owner"}}]]}</script>`
    + '<script>{"appScopedIdentity":"100"}</script><script>{"username":"someone_else"}</script></html>';
  const bound = parseHomeSession(html);
  assert.equal(bound.state, 'bound');
  assert.equal(bound.viewerId, '100');
  assert.equal(bound.username, 'owner_name');
  assert.equal(objectTextAfter('"PolarisViewer",[],{"a":"}"}', 15), '{"a":"}"}');
  assert.equal(objectTextAfter('"PolarisViewer",[],{"a":1', 15), '', 'an unclosed object is not read');
});

test('list pages keep exact IDs and usernames and flag limited lists', () => {
  const page = parseFriendshipPage({ status: 'ok', users: [
    { pk: '11', username: 'A.User', is_private: true, latest_reel_media: 1700000000 },
    { pk_id: '12', username: 'b' },
    { pk: 'not-an-id', username: 'c' },
  ], next_max_id: '25', has_more: true, should_limit_list_of_followers: false });
  assert.deepEqual(page.rows.map((row) => row.id), ['11', '12']);
  assert.equal(page.rows[0].username, 'a.user');
  assert.equal(page.served, 3);
  assert.equal(page.nextMaxId, '25');
  assert.equal(page.hasMore, true);
  assert.equal(parseFriendshipPage({ status: 'ok', users: [], should_limit_list_of_followers: true }).limited, true);
  assert.throws(() => parseFriendshipPage({ status: 'fail' }), WatchError);
});

test('profile pages tell existing accounts from missing ones and read exact counts', () => {
  const existing = parseProfileHtml('<meta content="1,234 Followers, 56 Following, 7 Posts - see photos" /><script>"page_id":"profilePage_555"</script>');
  assert.equal(existing.exists, true);
  assert.equal(existing.profileId, '555');
  assert.deepEqual(existing.counts.followers, { value: 1234, exact: true });
  assert.deepEqual(existing.counts.posts, { value: 7, exact: true });
  const rounded = parseProfileHtml('<meta content="1.2M Followers, 10 Following, 3,001 Posts" />');
  assert.deepEqual(rounded.counts.followers, { value: 1_200_000, exact: false });
  const missing = parseProfileHtml('<html><title>Instagram</title></html>');
  assert.equal(missing.exists, false);
});

test('stories tray keeps watched story IDs; media IDs carry their time', () => {
  // Media IDs arrive as JSON numbers beyond exact JavaScript range; the
  // classifier's parse keeps their digits.
  const verdict = classifyResponse({ status: 200, text: '{"status":"ok","tray":[{"id":200,"user":{"pk":200,"username":"friend_one"},"media_ids":[3100000000000000000,3100000000000000001],"latest_reel_media":1,"expiring_at":2},{"id":"broken"}]}' });
  const reels = parseReelsTray(verdict.json);
  assert.equal(reels.length, 1);
  assert.deepEqual(reels[0].mediaIds, ['3100000000000000000', '3100000000000000001']);
  const time = mediaIdTime('3100000000000000000');
  assert.ok(time > Date.UTC(2020, 0, 1) && time < Date.UTC(2035, 0, 1), String(time));
  assert.equal(mediaIdTime('x'), null);
});

test('GraphQL answers: page errors and empty data are failures', () => {
  assert.throws(() => parseGraphqlText('for (;;);{"error":1357004,"errorSummary":"Sorry, something went wrong"}'),
    (error) => error.kind === 'instagram-error');
  assert.throws(() => parseGraphqlText('{"errors":[{"message":"bad"}]}'), (error) => error.kind === 'instagram-error');
  assert.throws(() => parseGraphqlText('not json'), (error) => error.kind === 'invalid-response');
  assert.deepEqual(parseGraphqlText('{"data":{"x":1}}').data, { x: 1 });
});

export const threadNode = ({ fbid = '9001', group = false, messages = [], users = [{ pk: '300', username: 'pal', fbid: '7300' }] } = {}) => ({
  thread_fbid: fbid,
  is_group: group,
  viewer_id: '7100',
  users: users.map((user) => ({ pk: user.pk, username: user.username, interop_messaging_user_fbid: user.fbid,
    friendship_status: { following: true, blocking: false, is_restricted: false } })),
  slide_messages: { edges: messages.map((message) => ({ node: message })) },
});
export const message = (id, ts, sender = '7300', text = 'hello', key = 'message_id') => ({
  [key]: id, timestamp_ms: String(ts), sender_fbid: sender, content_type: 'TEXT', content: { text_body: text }, tombstone_reason: null,
});

test('DM threads parse from inbox and thread answers alike', () => {
  const inbox = { data: { inbox: { edges: [
    { node: threadNode({ fbid: '9001', messages: [{ ...message('mid.$a', 2000), message_id: undefined, id: 'mid.$a' }] }) },
    { node: threadNode({ fbid: '9002', group: true, messages: [message('mid.$b', 1000)] }) },
  ] } } };
  const threads = parseDirectThreads(inbox);
  assert.deepEqual(threads.map((thread) => thread.fbid), ['9001', '9002']);
  assert.equal(threads[0].messages[0].id, 'mid.$a');
  assert.equal(threads[0].viewerFbid, '7100');
  assert.equal(threads[1].isGroup, true);
  const detail = { data: { get_slide_thread_nullable: { as_ig_direct_thread: threadNode({ messages: [message('mid.$c', 3000), message('mid.$d', 2500)] }) } } };
  const [thread] = parseDirectThreads(detail);
  assert.deepEqual(thread.messages.map((entry) => entry.id), ['mid.$d', 'mid.$c'], 'oldest first');
  assert.equal(thread.users[0].following, true);
});

// --- Client ---

test('answers are classified so limits and sign-outs are never "no changes"', () => {
  assert.equal(classifyResponse({ status: 429 }).kind, 'rate-limited');
  assert.equal(classifyResponse({ status: 200, finalPath: '/accounts/login/' }).kind, 'signed-out');
  assert.equal(classifyResponse({ status: 200, finalPath: '/challenge/x/' }).kind, 'challenge');
  assert.equal(classifyResponse({ status: 200, finalPath: '/', text: '<html>', expect: 'json' }).kind, 'route-unavailable');
  assert.equal(classifyResponse({ status: 200, text: '{"message":"Please wait a few minutes before you try again.","status":"fail"}' }).kind, 'rate-limited');
  assert.equal(classifyResponse({ status: 200, text: '{"require_login":true}' }).kind, 'signed-out');
  assert.equal(classifyResponse({ status: 200, text: '{"status":"ok"}' }).ok, true);
  assert.equal(classifyResponse({ status: 404, expect: 'html' }).kind, 'ok-not-found');
  assert.equal(classifyResponse({ status: 503 }).kind, 'instagram-error');
  assert.equal(describeError({ kind: 'rate-limited' }), 'Instagram asked to slow down.');
});

test('the hourly budget refuses requests past the limit and says when to retry', () => {
  let clock = 0;
  const budget = createRequestBudget({ perHour: 2, now: () => clock });
  budget.take();
  clock += 10 * MINUTE;
  budget.take();
  assert.throws(() => budget.take(), (error) => error.kind === 'budget' && error.retryAfterMs === 50 * MINUTE);
  clock += 50 * MINUTE + 1;
  assert.doesNotThrow(() => budget.take());
});

const response = (status, body, url = 'https://www.instagram.com/') => ({
  status, url, headers: { get: () => null }, text: async () => body,
});

test('GraphQL posts Instagram\'s own read with page tokens and logs no content', async () => {
  const calls = [];
  const logs = [];
  const client = createInstagramClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (init.method === 'GET') return response(200, homeHtml());
      return response(200, '{"data":{"ok":true}}', url);
    },
    sleep: async () => {},
    log: (entry) => logs.push(entry),
  });
  const answer = await client.graphql({ name: 'PolarisDirectInboxQuery', docId: '28881837051457834', variables: { a: 1 } });
  assert.deepEqual(answer.data, { ok: true });
  const post = calls.find((call) => call.init.method === 'POST');
  assert.equal(post.url, 'https://www.instagram.com/api/graphql');
  const body = new URLSearchParams(post.init.body);
  assert.equal(body.get('fb_dtsg'), 'dtsg-abc');
  assert.equal(body.get('lsd'), 'lsd-abc');
  assert.equal(body.get('av'), '100');
  assert.equal(body.get('doc_id'), '28881837051457834');
  assert.equal(body.get('fb_api_req_friendly_name'), 'PolarisDirectInboxQuery');
  assert.equal(post.init.headers['X-FB-LSD'], 'lsd-abc');
  assert.equal(post.init.headers['X-CSRFToken'], 'csrf-abc');
  assert.equal(post.init.credentials, 'include');
  for (const entry of logs) assert.deepEqual(Object.keys(entry).sort(), ['at', 'bytes', 'label', 'method', 'ms', 'outcome', 'route', 'status']);
  await assert.rejects(client.graphql({ name: 'IGDThreadDetailQuery', docId: '', variables: {} }), (error) => error.kind === 'query-unknown');
  await assert.rejects(client.graphql({ name: 'IGDSendMessageMutation', docId: '1234567', variables: {} }), (error) => error.kind === 'blocked-request');
});

test('a stale page token refreshes the session once; a different account stops', async () => {
  let posts = 0;
  let homes = 0;
  const client = createInstagramClient({
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') { homes += 1; return response(200, homeHtml()); }
      posts += 1;
      return posts === 1 ? response(200, 'for (;;);{"error":1357004,"errorSummary":"x"}') : response(200, '{"data":{}}');
    },
    sleep: async () => {},
  });
  await client.graphql({ name: 'PolarisDirectInboxQuery', docId: '1234567', variables: {} });
  assert.equal(posts, 2);
  assert.equal(homes, 2, 'the second try fetched fresh tokens');
  const other = createInstagramClient({
    fetchImpl: async () => response(200, homeHtml({ id: '999', scoped: '999' })),
    expectedViewerId: () => '100',
  });
  await assert.rejects(other.session(), (error) => error.kind === 'account-changed');
});

// --- List reader ---

function listServer(pagesFor) {
  const requests = [];
  return {
    requests,
    client: {
      pause: async () => {},
      get: async (path, { params }) => {
        requests.push({ path, maxId: params.max_id || '' });
        const pass = requests.filter((entry) => entry.path === path && !entry.maxId).length;
        return { json: pagesFor(pass, params.max_id || '') };
      },
    },
  };
}
const users = (...ids) => ids.map((id) => ({ pk: String(id), username: `u${id}` }));

test('a clean pass is whole', async () => {
  const { client } = listServer((pass, cursor) => (cursor === ''
    ? { status: 'ok', users: users(1, 2), next_max_id: '2', has_more: true }
    : { status: 'ok', users: users(3), has_more: false }));
  const read = await readList({ client, userId: '100', list: 'followers' });
  assert.equal(read.whole, true);
  assert.equal(read.reason, 'clean-pass');
  assert.deepEqual(read.accounts.map((account) => account.id), ['1', '2', '3']);
});

test('accounts Instagram hides are counted, and the visible list can still be whole', async () => {
  // Page one serves 1 row while the cursor moves 2: one account is hidden.
  const { client, requests } = listServer((pass, cursor) => (cursor === ''
    ? { status: 'ok', users: users(1), next_max_id: '2', has_more: true }
    : { status: 'ok', users: users(3), has_more: false }));
  const read = await readList({ client, userId: '100', list: 'followers' });
  assert.equal(read.whole, true, 'every account Instagram shows was read');
  assert.equal(read.reason, 'clean-pass');
  assert.equal(read.withheld, 1);
  assert.equal(requests.length, 2);
});

test('shuffled pages are unioned across passes until stable', async () => {
  // True list 1..4. Every pass repeats one account and skips another; the
  // union is complete after pass 2 and pass 3 adds nothing.
  const passes = {
    1: { '': users(1, 2), 2: users(2, 3) },
    2: { '': users(1, 4), 2: users(4, 3) },
    3: { '': users(3, 1), 2: users(1, 2) },
  };
  const { client } = listServer((pass, cursor) => ({
    status: 'ok', users: passes[Math.min(pass, 3)][cursor], ...(cursor === '' ? { next_max_id: '2', has_more: true } : { has_more: false }),
  }));
  const read = await readList({ client, userId: '100', list: 'following' });
  assert.equal(read.whole, true);
  assert.equal(read.reason, 'union-stable');
  assert.equal(read.passes, 3);
  assert.equal(read.accounts.length, 4);
});

test('a stopped read resumes from its checkpoint instead of starting over', async () => {
  let saved = null;
  const controller = new AbortController();
  const { client, requests } = listServer((pass, cursor) => {
    if (cursor === '') return { status: 'ok', users: users(1, 2), next_max_id: '2', has_more: true };
    if (cursor === '2') return { status: 'ok', users: users(3, 4), next_max_id: '4', has_more: true };
    return { status: 'ok', users: users(5), has_more: false };
  });
  const pausing = { ...client, pause: async () => { if (requests.length === 2) controller.abort(); } };
  await assert.rejects(readList({ client: pausing, userId: '100', list: 'followers', signal: controller.signal,
    onCheckpoint: async (state) => { saved = state; } }), (error) => error.kind === 'aborted');
  assert.equal(saved.current.cursor, '4');
  const before = requests.length;
  const read = await readList({ client, userId: '100', list: 'followers', checkpoint: saved, onCheckpoint: async (state) => { saved = state; } });
  assert.equal(requests.length - before, 1, 'only the remaining page was read');
  assert.equal(read.whole, true);
  assert.equal(read.accounts.length, 5);
  assert.equal(saved, null, 'a finished read clears its checkpoint');
});

test('a long list Instagram reshuffles on every request is still read whole', async () => {
  // Live 2026-12-25: 1,406 followers, about 70% of them different per pass.
  // Six passes left one or two unseen every time, so the read never counted.
  let seed = 20261225;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const total = 1_406;
  const all = Array.from({ length: total }, (_, index) => index + 1);
  const { client } = listServer((pass, cursor) => {
    const offset = Number(cursor || 0);
    const size = Math.min(25, total - offset);
    // A row is the one at its place, or, often, one shown elsewhere.
    const rows = Array.from({ length: size }, (_, index) => (random() < 0.45 ? all[Math.floor(random() * total)] : all[(offset + index + pass * 397) % total]));
    return { status: 'ok', users: users(...rows), has_more: offset + size < total, ...(offset + size < total ? { next_max_id: String(offset + size) } : {}) };
  });
  const read = await readList({ client, userId: '200', list: 'followers' });
  assert.equal(read.reason, 'union-stable');
  assert.equal(read.accounts.length, total);
  assert.ok(read.passes > 6 && read.passes <= 12, `${read.passes} passes`);
});

test('a limited list is never whole', async () => {
  const { client } = listServer(() => ({ status: 'ok', users: users(1), should_limit_list_of_followers: true, has_more: false }));
  const read = await readList({ client, userId: '100', list: 'followers' });
  assert.equal(read.whole, false);
  assert.equal(read.reason, 'instagram-limited');
});

// --- Change engine ---

const listRead = (ids, whole = true, list = 'followers') => ({
  list, whole, reason: whole ? 'clean-pass' : 'withheld', served: ids.length,
  accounts: ids.map((id) => ({ id: String(id), username: `u${id}` })),
});

test('first whole read is a quiet baseline; partial first reads wait', () => {
  const partial = applyListRead(emptyListState(), listRead([1, 2], false), { at: 1, subject: OWNER });
  assert.equal(partial.state.baseline, null);
  assert.equal(partial.events.length, 0);
  const first = applyListRead(emptyListState(), listRead([1, 2]), { at: 1, subject: OWNER });
  assert.deepEqual(Object.keys(first.state.baseline.members), ['1', '2']);
  assert.equal(first.events.length, 0);
});

test('maybe, confirm and drop', () => {
  let { state } = applyListRead(emptyListState(), listRead([1, 2, 3]), { at: 1, subject: OWNER });
  // 3 missing from a whole read: maybe at once.
  let step = applyListRead(state, listRead([1, 2]), { at: 2, subject: OWNER });
  assert.equal(step.events.length, 1);
  assert.equal(step.events[0].status, 'maybe');
  assert.equal(describeEvent(step.events[0]), 'Maybe: @u3 unfollowed you');
  const maybeId = step.events[0].id;
  // A partial read without 3 changes nothing.
  step = applyListRead(step.state, listRead([1], false), { at: 3, subject: OWNER });
  assert.equal(step.events.length + step.updates.length, 0);
  // 3 seen again (even in a partial read): the maybe is dropped.
  const dropped = applyListRead(step.state, listRead([3], false), { at: 4, subject: OWNER });
  assert.deepEqual(dropped.updates, [{ eventId: maybeId, status: 'dropped', at: 4 }]);
  assert.deepEqual(dropped.state.maybe, {});
  // Missing from two whole reads in a row: confirmed and removed.
  state = applyListRead(dropped.state, listRead([1, 2]), { at: 5, subject: OWNER }).state;
  const confirmed = applyListRead(state, listRead([1, 2]), { at: 6, subject: OWNER });
  assert.equal(confirmed.updates[0].status, 'confirmed');
  assert.equal(confirmed.confirmedRemovals[0].account.id, '3');
  assert.equal(confirmed.state.baseline.members['3'], undefined);
});

test('new accounts are confirmed at once, even from a partial read; renames are noted', () => {
  const { state } = applyListRead(emptyListState(), listRead([1, 2]), { at: 1, subject: FRIEND });
  const step = applyListRead(state, { ...listRead([1, 2, 9], false, 'following') }, { at: 2, subject: FRIEND });
  assert.equal(step.events[0].change, 'added');
  assert.equal(step.events[0].status, 'confirmed');
  assert.equal(describeEvent(step.events[0]), '@friend_one followed @u9');
  const renamed = applyListRead(step.state, { ...listRead([1, 2, 9]), accounts: [{ id: '1', username: 'new_name' }, { id: '2', username: 'u2' }, { id: '9', username: 'u9' }] },
    { at: 3, subject: FRIEND });
  assert.equal(describeEvent(renamed.events[0]), '@u1 is now @new_name');
});

test('removals are classified from one profile check', () => {
  assert.equal(classifyRemoval({ subject: OWNER, list: 'followers' }, { exists: true }), 'unfollowed');
  assert.equal(classifyRemoval({ subject: OWNER, list: 'followers' }, { exists: false }), 'unavailable');
  assert.equal(classifyRemoval({ subject: OWNER, list: 'following' }, { exists: true }), 'removed-or-unfollowed');
  assert.equal(classifyRemoval({ subject: OWNER, list: 'following' }, { exists: true }, { youUnfollowed: true }), 'you-unfollowed');
  assert.equal(classifyRemoval({ subject: OWNER, list: 'followers' }, null), null);
  const event = { type: 'follow', change: 'removed', list: 'followers', status: 'confirmed', subject: OWNER, account: { id: '3', username: 'u3' }, classification: 'unavailable' };
  assert.equal(describeEvent(event), '@u3 deactivated or deleted their account, or blocked you (gone from your followers)');
  const gone = applyAvailability({}, { id: '3', username: 'u3', exists: false, at: 1 });
  const back = applyAvailability(gone.unavailable, { id: '3', username: 'u3', exists: true, at: 2 });
  assert.equal(back.events[0].change, 'came-back');
  assert.deepEqual(back.unavailable, {});
});

test('DMs: an unsent message is one seen before and missing from a later read of its time', () => {
  const read = (messages) => ({ fbid: '9001', isGroup: false, users: [{ id: '300', username: 'pal', fbid: '7300' }], messages });
  const msg = (id, ts, sender = '7300', text = `text ${id}`) => ({ id, senderFbid: sender, timestampMs: ts, contentType: 'TEXT', text, tombstone: null });
  const first = applyThreadRead(null, read([msg('a', 10), msg('b', 20), msg('c', 30)]), { at: 1, ownerFbid: '7100' });
  assert.equal(first.events.length, 0, 'the first read only caches');
  // "b" is gone from a read covering 10..40: unsent. "a" is older than the window of the next read: not judged.
  const second = applyThreadRead(first.state, read([msg('c', 30), msg('d', 40)]), { at: 2, ownerFbid: '7100' });
  assert.deepEqual(second.events.map((event) => event.message.id), []);
  const third = applyThreadRead(first.state, read([msg('a', 10), msg('c', 30)]), { at: 2, ownerFbid: '7100' });
  assert.equal(third.events.length, 1);
  assert.equal(third.events[0].message.text, 'text b');
  assert.equal(third.events[0].account.username, 'pal');
  assert.equal(describeEvent(third.events[0]), '@pal unsent a message');
  // Already reported once: not again.
  assert.equal(applyThreadRead(third.state, read([msg('a', 10), msg('c', 30)]), { at: 3 }).events.length, 0);
  // Own unsends are marked as yours; record mode keeps no text.
  const mine = applyThreadRead(null, read([msg('m', 5, '7100'), msg('n', 6)]), { at: 1, ownerFbid: '7100', keep: 'record' });
  assert.equal(mine.state.messages.m.text, undefined);
  const gone = applyThreadRead(mine.state, read([msg('n', 6), msg('o', 7)]), { at: 2, ownerFbid: '7100' });
  assert.equal(gone.events.length, 0, 'm is older than the window (6..7)');
  const goneInWindow = applyThreadRead(mine.state, read([msg('l', 4), msg('n', 6)]), { at: 2, ownerFbid: '7100' });
  assert.equal(goneInWindow.events[0].fromYou, true);
  assert.equal(describeEvent(goneInWindow.events[0]), 'You unsent a message');
});

test('the inbox marks threads with unseen newest messages for a deep read', () => {
  const dm = { threads: { 9001: { messages: { a: {} } } } };
  const due = threadsNeedingRead([
    { fbid: '9001', messages: [{ id: 'a' }] },
    { fbid: '9002', messages: [{ id: 'x' }] },
    { fbid: '9001b', messages: [] },
  ].map((thread, index) => (index === 0 ? { ...thread, messages: [{ id: 'b' }] } : thread)), dm);
  assert.deepEqual(due, ['9001', '9002', '9001b']);
});

test('stories: deleted before 24 hours is reported; expired is not', () => {
  const now = Date.UTC(2026, 11, 1, 12);
  // Build a media ID whose embedded time is `takenAt`.
  const idAt = (takenAt) => String((BigInt(takenAt) - 1314220021721n) << 23n);
  const fresh = idAt(now - HOUR);
  const old = idAt(now - 23.95 * HOUR);
  const watched = new Set(['200']);
  const reel = (mediaIds) => [{ userId: '200', username: 'friend_one', mediaIds, latestReelMedia: 0, expiringAt: 0 }];
  const first = applyStoryTray(null, reel([fresh, old]), { at: now, watched });
  assert.equal(first.events.length, 0);
  const later = applyStoryTray(first.state, reel([]), { at: now + 30 * MINUTE, watched });
  assert.equal(later.events.length, 1, 'only the one-hour-old story was deleted; the other expired');
  assert.equal(describeEvent(later.events[0]), '@friend_one deleted a story');
  assert.equal(applyStoryTray(null, [{ userId: '999', username: 'x', mediaIds: [fresh] }], { at: now, watched }).state.users['999'], undefined);
});

test('posts: only an exact count that drops is reported', () => {
  const exact = (value) => ({ posts: { value, exact: true } });
  const first = applyProfileCounts(null, { id: '200', username: 'friend_one', counts: exact(10), at: 1 });
  assert.equal(applyProfileCounts(first.state, { id: '200', username: 'friend_one', counts: exact(9), at: 2 }).events[0].posts.after, 9);
  assert.equal(applyProfileCounts(first.state, { id: '200', username: 'friend_one', counts: { posts: { value: 9, exact: false } }, at: 2 }).events.length, 0);
});

// --- Scheduler ---

const meta = (overrides = {}) => ({ owner: { id: '100', username: 'owner_name' }, people: [], jobs: {}, settings: structuredClone(DEFAULT_SETTINGS), ...overrides });

test('the hourly budget can be seeded with requests already made', () => {
  let clock = 10 * 60 * MINUTE;
  const budget = createRequestBudget({ perHour: 5, now: () => clock });
  budget.seed([clock - 70 * MINUTE, clock - 30 * MINUTE, clock - 10 * MINUTE, clock + MINUTE, Number.NaN, 'x']);
  assert.equal(budget.remaining(), 3, 'only the last hour\'s past requests count');
  budget.take();
  budget.take();
  budget.take();
  assert.throws(() => budget.take(), (error) => error.kind === 'budget');
  clock += 31 * MINUTE;
  assert.equal(budget.remaining(), 1);
});

test('the hourly budget keeps a reserve when a caller asks for one', () => {
  let clock = 1_000_000;
  const budget = createRequestBudget({ perHour: 100, now: () => clock });
  for (let index = 0; index < 40; index += 1) { budget.take({ reserve: 60 }); clock += 1_000; }
  assert.throws(() => budget.take({ reserve: 60 }), (error) => error.kind === 'budget' && error.detail === 'reserve'
    && error.retryAfterMs === 1_000_000 + 60 * MINUTE - clock);
  budget.take();
  assert.equal(budget.remaining(), 59, 'others still use the reserve');
  for (let index = 0; index < 59; index += 1) budget.take();
  assert.throws(() => budget.take(), (error) => error.kind === 'budget' && error.detail === '');
});

test('cadence: your lists every 15 minutes, friends every 1, 3 or 6 hours by list size', () => {
  assert.equal(listIntervalMs({ isOwner: true }), 15 * MINUTE);
  assert.equal(listIntervalMs({ isOwner: false, largestList: 200 }), HOUR);
  // Live 2026-12-01: a friend with 1,403 followers and 1,399 following used
  // the whole hourly budget at the old hourly cadence.
  assert.equal(listIntervalMs({ isOwner: false, largestList: 1403 }), 3 * HOUR);
  assert.equal(listIntervalMs({ isOwner: false, largestList: 5000 }), 6 * HOUR);
  assert.equal(listIntervalMs({ isOwner: false }, { ...DEFAULT_SETTINGS, cadence: 'fixed', fixedMinutes: 30 }), 30 * MINUTE);
  assert.equal(canAddFriend(9), true);
  assert.equal(canAddFriend(10), false);
  assert.equal(canAddFriend(50, { ...DEFAULT_SETTINGS, uncapped: true }), true);
  assert.ok(estimateFriendCycle(Array(30).fill(2000)) >= 3);
});

test('due jobs rotate: most overdue first, then whoever waited longest', () => {
  const people = [{ id: '1', username: 'a' }, { id: '2', username: 'b' }];
  const now = 10 * HOUR;
  const state = meta({ people, jobs: {
    'lists:100': { lastRunAt: now - 16 * MINUTE },
    'lists:1': { lastRunAt: now - 3 * HOUR },
    'lists:2': { lastRunAt: now - 2 * HOUR },
    'dm-inbox': { lastRunAt: now - MINUTE },
    stories: { lastRunAt: now - MINUTE },
    'profile:1': { lastRunAt: now - MINUTE },
    'profile:2': { lastRunAt: now - MINUTE },
  } });
  const pick = nextJob(planJobs(state, now), now);
  assert.equal(pick.job.key, 'lists:1');
  const manual = nextJob(planJobs({ ...state, jobs: { ...state.jobs, 'lists:2': { lastRunAt: now - MINUTE, manualAt: now } } }, now), now);
  assert.equal(manual.job.key, 'lists:2', 'Check now jumps the queue');
  const idle = nextJob(planJobs({ ...state, jobs: Object.fromEntries(Object.keys(state.jobs).map((key) => [key, { lastRunAt: now }])) }, now), now);
  assert.equal(idle.job, null);
  assert.ok(idle.wakeAt > now);
});

test('a limit warning backs off 15 minutes, then 1, 3 and 6 hours; quiet time resets it', () => {
  let backoff = backoffAfterLimit(null, 0);
  assert.equal(backoff.until, BACKOFF_STEPS_MS[0]);
  backoff = backoffAfterLimit(backoff, MINUTE);
  assert.equal(backoff.until - MINUTE, HOUR);
  backoff = backoffAfterLimit(backoff, 2 * MINUTE);
  backoff = backoffAfterLimit(backoff, 3 * MINUTE);
  backoff = backoffAfterLimit(backoff, 4 * MINUTE);
  assert.equal(backoff.until - 4 * MINUTE, 6 * HOUR);
  assert.equal(backoffAfterLimit(backoff, 20 * HOUR).level, 0);
  assert.equal(nextJob(planJobs(meta(), 0), 0, { until: 5 }).reason, 'backoff');
});

// --- Store ---

function memoryKv() {
  const data = new Map();
  const writes = [];
  return {
    data, writes,
    get: async (key) => structuredClone(data.get(key)),
    set: async (key, value) => { writes.push(key); data.set(key, structuredClone(value)); },
    remove: async (key) => { data.delete(key); },
  };
}

test('the store serializes writers and saves only documents that changed', async () => {
  const kv = memoryKv();
  const store = createWatchStore({ kv, namespace: 'acct-100' });
  const heard = [];
  store.subscribe((docs) => heard.push(docs));
  await Promise.all(Array.from({ length: 20 }, (_, index) => store.transact(['events'], ({ events }) => {
    appendEvents(events, [{ id: `e${index}`, at: index, status: 'confirmed' }]);
  })));
  assert.equal((await store.read('events')).items.length, 20, 'no write was lost');
  assert.ok(kv.writes.every((key) => key === 'watch5:acct-100:events'));
  const before = kv.writes.length;
  await store.transact(['meta', 'events'], () => {});
  assert.equal(kv.writes.length, before, 'unchanged documents are not rewritten');
  assert.deepEqual(heard[0], ['events']);
  const fresh = normalizeMeta({ schema: 1, settings: { keep: 'media', track: { dms: false } } });
  assert.equal(fresh.settings.keep, 'media');
  assert.equal(fresh.settings.track.dms, false);
  assert.equal(fresh.settings.track.yourLists, true);
});

test('event status updates and unseen counts', () => {
  const doc = { items: [] };
  appendEvents(doc, [{ id: 'a', status: 'maybe' }, { id: 'b', status: 'confirmed' }]);
  doc.items[0].seen = true;
  applyEventUpdates(doc, [{ eventId: 'a', status: 'confirmed', at: 5, classification: 'unfollowed' }]);
  assert.equal(doc.items[0].seen, false, 'a confirmed maybe is news again');
  assert.equal(doc.items[0].classification, 'unfollowed');
  applyEventUpdates(doc, [{ eventId: 'b', status: 'dropped', at: 6 }]);
  assert.equal(unseenCount(doc), 1);
});

// --- 4.7 import ---

test('a 4.7 download carries over the owner, friends, proven lists and history', () => {
  const imported = importFriendWatch47({
    schemaVersion: 2,
    owner: { id: '100', username: 'owner_name' },
    watch: [{ instagramId: '200', username: 'friend_one', addedAt: 5 }, { instagramId: '100', username: 'owner_name' }],
    lists: {
      '100:followers': { ids: ['1', '2'], names: { 1: 'u1', 2: 'u2' }, natural: true, proven: true, capturedAt: 7 },
      '200:following': { ids: ['3'], names: { 3: 'u3' }, natural: false, proven: false },
    },
    events: [
      { id: 'x', at: 9, kind: 'follow', from: { id: '1', username: 'u1' }, to: { id: '100', username: 'owner_name' }, scope: 'you' },
      { id: 'y', at: 10, kind: 'unfollow', from: { id: '200', username: 'friend_one' }, to: { id: '4', username: 'u4' }, scope: 'watched' },
      { id: 'z', at: 11, kind: 'follow', from: { id: '5', username: 'u5' }, to: { id: '200', username: 'friend_one' }, scope: 'watched' },
    ],
  });
  assert.deepEqual(imported.people.map((person) => person.id), ['200']);
  assert.deepEqual(Object.keys(imported.lists), ['100:followers'], 'unproven lists are left for the first read');
  assert.deepEqual(imported.events.map(describeEvent), ['@u1 followed you', '@friend_one unfollowed @u4', '@u5 followed @friend_one']);
  assert.throws(() => importFriendWatch47({ schemaVersion: 1 }), /not a Friend Watch 4.7 download/);
});

test('media addresses are taken only from Instagram media hosts and kept per mode', async () => {
  const { mediaUrlsOf } = await import('../extension/watch/parsers.js');
  assert.deepEqual(mediaUrlsOf({ image_versions2: { candidates: [{ url: 'https://scontent-x.cdninstagram.com/a.jpg' }, { url: 'https://evil.example/b.jpg' }] },
    video: { playable_url: 'https://video.fbcdn.net/v.mp4' }, note: { url: 'http://scontent.cdninstagram.com/insecure.jpg' } }),
  ['https://scontent-x.cdninstagram.com/a.jpg', 'https://video.fbcdn.net/v.mp4']);
  const read = { fbid: '1', isGroup: false, users: [], messages: [{ id: 'm', senderFbid: '7', timestampMs: 5, contentType: 'IMAGE', text: null, tombstone: null, mediaUrls: ['https://x.cdninstagram.com/a.jpg'] }] };
  assert.deepEqual(applyThreadRead(null, read, { at: 1, keep: 'thumbnail' }).state.messages.m.media, ['https://x.cdninstagram.com/a.jpg']);
  assert.equal(applyThreadRead(null, read, { at: 1, keep: 'text' }).state.messages.m.media, undefined);
});

test('a long shuffled list is read one pass per call and resumes from the kept union', async () => {
  // 60 accounts in pages of 25 (offsets 0, 25, 50); every pass repeats one row.
  const all = Array.from({ length: 60 }, (_, index) => String(index + 1));
  const passRows = (pass) => {
    const rows = all.slice();
    const skipped = (pass * 7) % 60;
    rows[skipped] = rows[(skipped + 1) % 60];
    return rows;
  };
  let pass = 1;
  const { client, requests } = listServer((_pass, cursor) => {
    const offset = Number(cursor || 0);
    const rows = passRows(pass).slice(offset, offset + 25);
    const more = offset + 25 < 60;
    if (!more) pass += 1;
    return { status: 'ok', users: users(...rows), has_more: more, ...(more ? { next_max_id: String(offset + 25) } : {}) };
  });
  let saved = null;
  const onCheckpoint = async (state) => { saved = state; };
  const first = await readList({ client, userId: '200', list: 'followers', onCheckpoint, spreadPassesAbove: 50 });
  assert.equal(first.inProgress, true);
  assert.equal(first.nextPass, 2);
  assert.equal(requests.length, 3, 'one pass only');
  assert.ok(saved?.union, 'the union so far is kept');
  let read = first;
  for (let calls = 0; read.inProgress && calls < 6; calls += 1) {
    read = await readList({ client, userId: '200', list: 'followers', checkpoint: saved, onCheckpoint, spreadPassesAbove: 50 });
  }
  assert.equal(read.whole, true);
  assert.equal(read.accounts.length, 60);
});
