import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

import { LIVE_COMMANDS } from '../desktop/live-like-me.mjs';
import { LIVE_WORLD_ID, accountCheckFor, createLiveExecutor, pageProblemForUrl, postUrl, profileUrl } from '../desktop/live-executor.mjs';
import { WatchError } from '../extension/watch/errors.js';
import {
  DASHBOARD_COMMANDS, LIVE_DASHBOARD_COMMANDS, createDashboardCommands, handleDashboardMessage,
} from '../desktop/watch-dashboard.mjs';

const repoFile = (name) => new URL(`../${name}`, import.meta.url);

// --- Commands ---

function fakeLive() {
  const calls = [];
  const live = {};
  for (const name of ['snapshot', 'start', 'stop', 'resume', 'updateSettings', 'showWindow', 'exportLog']) {
    live[name] = async (args) => {
      calls.push(args === undefined ? name : [name, args]);
      return { available: true, from: name };
    };
  }
  return { live, calls };
}

test('the dashboard routes the live* commands to the Live Like Me runner', async () => {
  assert.deepEqual([...LIVE_DASHBOARD_COMMANDS], [...LIVE_COMMANDS]);
  for (const name of LIVE_COMMANDS) assert.ok(DASHBOARD_COMMANDS.includes(name), name);
  const { live, calls } = fakeLive();
  const dashboard = createDashboardCommands({ service: { store: {} }, live });
  assert.deepEqual(Object.keys(dashboard.commands).sort(), [...DASHBOARD_COMMANDS].sort());
  assert.deepEqual(await dashboard.run('liveSnapshot'), { available: true, from: 'snapshot' });
  await dashboard.run('liveStart');
  await dashboard.run('liveStop');
  await dashboard.run('liveResume');
  await dashboard.run('liveUpdateSettings', { patch: { dryRun: true } });
  await dashboard.run('liveUpdateSettings', { patch: ['not', 'an', 'object'] });
  await dashboard.run('liveShowWindow');
  await dashboard.run('liveExportLog');
  assert.deepEqual(calls, ['snapshot', 'start', 'stop', 'resume', ['updateSettings', { dryRun: true }], ['updateSettings', {}], 'showWindow', 'exportLog']);

  const run = (name, args) => dashboard.run(name, args);
  assert.deepEqual(await handleDashboardMessage({ type: 'watch:command', command: 'liveStart' }, run), { ok: true, value: { available: true, from: 'start' } });
  assert.deepEqual(await handleDashboardMessage({ type: 'watch:command', command: 'liveFollow' }, run), { ok: false, error: 'Unknown command.' });

  const without = createDashboardCommands({ service: { store: {} } });
  assert.deepEqual(await without.run('liveSnapshot'), { available: false });
  await assert.rejects(without.run('liveStart'), /Live Like Me is not running in this app/);
  assert.deepEqual(await handleDashboardMessage({ type: 'watch:command', command: 'liveStop' }, (name, args) => without.run(name, args)),
    { ok: false, error: 'Live Like Me is not running in this app. Restart Insta Toolbox.' });
});

test('the page sends every live* command, only from the desktop app', async () => {
  const page = await readFile(repoFile('browser-extension/dashboard.js'), 'utf8');
  const model = await readFile(repoFile('browser-extension/dashboard-model.js'), 'utf8');
  // Direct calls in the page, and Start, Stop and Resume from the model's buttons.
  const direct = [...page.matchAll(/liveCommand\('([A-Za-z]+)'/g)].map((match) => match[1]);
  const buttons = [...model.slice(model.indexOf('export function liveControls')).matchAll(/command: '([A-Za-z]+)'/g)].map((match) => match[1]);
  assert.match(page, /liveRun\(M\.liveControls\(state\.live\)\.primary\.command/);
  const used = [...new Set([...direct, ...buttons].map((name) => `live${name}`))];
  assert.deepEqual(used.sort(), [...LIVE_COMMANDS].sort());
  assert.match(page, /async function refreshLive\(\) \{\n {2}if \(HOST !== 'desktop'\) return;/);
  assert.match(page, /for \(const section of M\.DESKTOP_SECTIONS\) tabs\[section\]\.hidden = HOST !== 'desktop';/);
  assert.match(page, /function renderLive\(\) \{\n {2}if \(HOST !== 'desktop'\) return;/);
  const preload = await readFile(repoFile('desktop/watch-dashboard-preload.cjs'), 'utf8');
  assert.doesNotMatch(preload, /live/i, 'the preload stays one generic bridge; the main process checks command names');
});

// --- Executor ---

function fakeWindow({ account = '100', answer = { ok: true, state: 'following', posts: ['AAAAA1', 'bad/one'] }, redirect = null, fail = null } = {}) {
  const calls = [];
  let current = 'https://www.instagram.com/';
  const webContents = {
    loadURL: async (url) => {
      calls.push(['load', url]);
      current = redirect || url;
    },
    getURL: () => current,
    executeJavaScriptInIsolatedWorld: async (worldId, scripts) => {
      calls.push(['script', worldId, scripts.length]);
      if (fail) throw fail;
      webContents.lastScript = scripts[0].code;
      return answer;
    },
    setBackgroundThrottling: (value) => calls.push(['throttling', value]),
  };
  // Watch's client: its home-page read says who is signed in.
  const client = {
    session: async () => {
      calls.push(['account']);
      if (!account) throw new WatchError('signed-out', 'Signed out of Instagram.');
      return { viewerId: account };
    },
  };
  return { window: { webContents, isDestroyed: () => false }, webContents, calls, client };
}

function executorFor(fake, { expected = '100' } = {}) {
  const waits = [];
  let shown = 0;
  const executor = createLiveExecutor({
    getWindow: () => fake.window,
    showWindow: () => { shown += 1; },
    checkAccount: accountCheckFor({ client: fake.client, store: { read: async () => ({ owner: { id: expected } }) } }),
    wait: async (ms) => { waits.push(ms); },
  });
  return { executor, waits, shown: () => shown };
}

test('the executor navigates, settles, and runs the page action in an isolated world', async () => {
  const fake = fakeWindow();
  const { executor, waits } = executorFor(fake);
  const result = await executor.follow({ username: 'new_person', settleMs: 3_500 });
  assert.deepEqual(result, { ok: true, state: 'following', posts: ['AAAAA1'] });
  assert.deepEqual(fake.calls.map((call) => call[0]), ['account', 'load', 'script']);
  assert.equal(fake.calls[1][1], 'https://www.instagram.com/new_person/');
  assert.deepEqual(fake.calls[2], ['script', LIVE_WORLD_ID, 1]);
  assert.notEqual(LIVE_WORLD_ID, 0, 'never the page\'s main world');
  assert.deepEqual(waits, [3_500]);
  assert.match(fake.webContents.lastScript, /followAction\(ctx, input\.args\)/);
  assert.match(fake.webContents.lastScript, /"username":"new_person"/);

  const like = fakeWindow({ answer: { ok: true, state: 'liked' } });
  assert.equal((await executorFor(like).executor.like({ shortcode: 'AAAAA1', username: 'new_person', settleMs: 0 })).ok, true);
  assert.equal(like.calls[1][1], 'https://www.instagram.com/p/AAAAA1/');
  assert.match(like.webContents.lastScript, /likeAction\(ctx, input\.args\)/);
  const unfollow = fakeWindow({ answer: { ok: true, state: 'follow' } });
  await executorFor(unfollow).executor.unfollow({ username: 'old_one', settleMs: 0 });
  assert.match(unfollow.webContents.lastScript, /unfollowAction\(ctx, input\.args\)/);
});

test('the executor stops before acting when signed out, on another account, or sent to a challenge', async () => {
  const out = fakeWindow({ account: '' });
  assert.equal((await executorFor(out).executor.follow({ username: 'x_person', settleMs: 0 })).kind, 'signed-out');
  assert.deepEqual(out.calls.map((call) => call[0]), ['account'], 'nothing is loaded');
  const other = fakeWindow({ account: '999' });
  const answer = await executorFor(other).executor.follow({ username: 'x_person', settleMs: 0 });
  assert.equal(answer.kind, 'signed-out');
  assert.match(answer.reason, /different account/);
  const login = fakeWindow({ redirect: 'https://www.instagram.com/accounts/login/?next=%2Fx_person%2F' });
  assert.equal((await executorFor(login).executor.follow({ username: 'x_person', settleMs: 0 })).kind, 'signed-out');
  assert.equal(login.calls.some((call) => call[0] === 'script'), false, 'no script on a sign-in page');
  const challenge = fakeWindow({ redirect: 'https://www.instagram.com/challenge/AbC/' });
  assert.equal((await executorFor(challenge).executor.follow({ username: 'x_person', settleMs: 0 })).kind, 'challenge');
  const broken = fakeWindow({ fail: new Error('Script failed to execute') });
  assert.deepEqual(await executorFor(broken).executor.like({ shortcode: 'AAAAA1', settleMs: 0 }),
    { ok: false, kind: 'failed', reason: 'Script failed to execute' });
  const bad = fakeWindow();
  assert.equal((await executorFor(bad).executor.follow({ username: '../etc', settleMs: 0 })).kind, 'failed');
  assert.deepEqual(bad.calls, [], 'a bad username never reaches the window');
});

test('background throttling is off only while the routine runs, and the window can be shown', () => {
  const fake = fakeWindow();
  const { executor, shown } = executorFor(fake);
  executor.setActive(true);
  assert.equal(executor.active, true);
  executor.setActive(false);
  assert.deepEqual(fake.calls, [['throttling', false], ['throttling', true]]);
  executor.show();
  assert.equal(shown(), 1);
  const none = createLiveExecutor({ getWindow: () => null, checkAccount: async () => null });
  assert.doesNotThrow(() => none.setActive(true));
  assert.throws(() => createLiveExecutor({ getWindow: () => null }), /needs checkAccount/);
});

test('the account check uses Watch\'s session read, never a cookie, and hands rate limits to the routine', async () => {
  const store = { read: async () => ({ owner: { id: '100' } }) };
  const check = (session) => accountCheckFor({ client: { session }, store });
  assert.equal(await check(async () => ({ viewerId: '100' }))(), null);
  assert.match((await check(async () => ({ viewerId: '999' }))()).reason, /different account/);
  assert.equal((await check(async () => { throw new WatchError('account-changed', 'x'); })()).kind, 'signed-out');
  assert.equal((await check(async () => { throw new WatchError('challenge', 'x'); })()).kind, 'challenge');
  await assert.rejects(check(async () => { throw new WatchError('rate-limited', 'slow down'); })(), (error) => error.kind === 'rate-limited');
  const limited = fakeWindow();
  limited.client.session = async () => { throw new WatchError('budget', 'used up'); };
  await assert.rejects(executorFor(limited).executor.follow({ username: 'x_person', settleMs: 0 }), (error) => error.kind === 'budget');
  assert.deepEqual(limited.calls, [], 'nothing is loaded while waiting for the budget');
  const source = await readFile(new URL('../desktop/live-executor.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /cookies\.get|ds_user_id/);
});

test('pages and URLs the executor accepts', () => {
  assert.equal(profileUrl('New_Person'), 'https://www.instagram.com/new_person/');
  assert.equal(postUrl('AbC-_12'), 'https://www.instagram.com/p/AbC-_12/');
  assert.throws(() => profileUrl('a/b'));
  assert.throws(() => postUrl('x'));
  assert.equal(pageProblemForUrl('https://www.instagram.com/new_person/'), null);
  assert.equal(pageProblemForUrl('https://www.instagram.com/auth_platform/codeentry/').kind, 'challenge');
  assert.equal(pageProblemForUrl('https://www.instagram.com/accounts/login/').kind, 'signed-out');
  assert.equal(pageProblemForUrl('https://example.com/').kind, 'failed');
  assert.equal(pageProblemForUrl('not a url').kind, 'failed');
});

// --- Wiring ---

test('page scripting lives only in the executor and DM Unsend; the main window and the Instagram window stay script-free', async () => {
  const desktop = await readdir(repoFile('desktop/'));
  for (const name of desktop.filter((file) => /\.(mjs|cjs|js)$/.test(file))) {
    const source = await readFile(repoFile(`desktop/${name}`), 'utf8');
    const world = { 'live-executor.mjs': 'LIVE_WORLD_ID', 'dm-unsend.mjs': 'UNSEND_WORLD_ID' }[name];
    if (world) {
      assert.ok(source.includes(`executeJavaScriptInIsolatedWorld(${world}`), name);
      assert.doesNotMatch(source, /executeJavaScript\(/, 'never the page\'s main world');
    } else {
      assert.doesNotMatch(source, /executeJavaScript/, name);
    }
  }
  const wiring = await readFile(repoFile('desktop/watch-desktop.mjs'), 'utf8');
  assert.match(wiring, /import\('\.\/live-like-me\.mjs'\)/, 'Live Like Me loads on demand, so a failure there cannot stop Watch');
  assert.match(wiring, /client: created\.client/, 'one Instagram client, one request budget');
  assert.match(wiring, /live,\n {8}unsend,\n {8}mutual,\n {6}\}\);/);
  assert.match(wiring, /import\('\.\/dm-unsend\.mjs'\)/, 'so do DM Unsend and the Mutual Checker');
});
