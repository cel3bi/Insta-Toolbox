import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

import {
  CONFIRM_WORD, ENGINE_FILES, MAX_CHATS, PAGE, UNSEND_WORLD_ID, chatIdFromUrl, chatUrl, cleanUnsendRequest, createDmUnsend, runProblem, runSummary,
} from '../desktop/dm-unsend.mjs';
import { LIVE_WORLD_ID } from '../desktop/live-executor.mjs';
import { createDashboardCommands } from '../desktop/watch-dashboard.mjs';
import { createWatchStore } from '../extension/watch/store.js';

const repoFile = (name) => new URL(`../${name}`, import.meta.url);
const CHAT = (n) => String(110_000_000_000_000 + n);
const request = (overrides = {}) => ({ chats: [{ fbid: CHAT(1), label: '@pal' }], what: 'all', confirm: CONFIRM_WORD, ...overrides });

function memoryKv() {
  const map = new Map();
  return { get: async (key) => structuredClone(map.get(key)), set: async (key, value) => { map.set(key, structuredClone(value)); }, remove: async (key) => { map.delete(key); } };
}

// The Instagram page: answers the page scripts by recognising them, and plays
// one scripted run per chat. `steps` are the snapshots a run goes through.
function fakePage({ runs = {}, urlFor = (url) => url, reactions = null, ready = () => true } = {}) {
  const page = { calls: [], url: 'https://www.instagram.com/', loaded: false, stopped: false, run: null, throttling: [] };
  const inChat = () => chatIdFromUrl(page.url);
  const base = { status: 'running', removed: 0, uncertain: 0, failed: 0, message: '', signedOut: false, challenge: false, blocked: false, limited: false };
  const answer = (code) => {
    if (code === PAGE.loaded()) return page.loaded;
    if (code === PAGE.inspect()) return ready(inChat()) ? { ready: true, reason: '', threadId: page.openThread ?? inChat() } : { ready: false, reason: 'Open a conversation first.', threadId: '' };
    if (code === PAGE.title()) return 'Pal';
    if (code === PAGE.stop()) { page.stopped = true; return true; }
    if (code === PAGE.progress('messages') || code === PAGE.progress('reactions')) {
      if (!page.run) return null;
      if (page.stopped) return { ...base, ...page.run.last, status: 'stopped' };
      page.run.last = page.run.steps.length > 1 ? page.run.steps.shift() : page.run.steps[0];
      return page.run.last === null ? null : { ...base, ...page.run.last };
    }
    if (code.startsWith('((threadId, scope')) {
      page.calls.push(['messages', inChat(), code.match(/\)\((.*)\)$/s)[1]]);
      page.run = { steps: [...(runs[inChat()] || [{ status: 'completed', removed: 1 }])], last: {} };
      return { started: true };
    }
    if (code.startsWith('((threadId, username')) {
      page.calls.push(['reactions', inChat()]);
      page.run = { steps: [...(reactions || [{ status: 'completed', removed: 2 }])], last: {} };
      return { started: true };
    }
    if (code.startsWith('ENGINE')) { page.loaded = true; page.calls.push(['engine', code.split('\n;\n').length]); return true; }
    throw new Error(`unexpected page script: ${code.slice(0, 80)}`);
  };
  page.webContents = {
    getURL: () => page.url,
    isDestroyed: () => false,
    setBackgroundThrottling: (value) => page.throttling.push(value),
    async loadURL(url) { page.calls.push(['load', url]); page.url = urlFor(url); page.loaded = false; page.run = null; page.stopped = false; },
    async executeJavaScriptInIsolatedWorld(world, [{ code }]) { assert.equal(world, UNSEND_WORLD_ID); return answer(code); },
  };
  return page;
}

async function setup({ page = fakePage(), checkAccount = async () => null, busyReason, waitHook } = {}) {
  const clock = { now: Date.UTC(2026, 11, 25, 9) };
  const store = createWatchStore({ kv: memoryKv(), namespace: 'desktop', now: () => clock.now });
  await store.transact(['meta'], ({ meta }) => { meta.owner = { id: '100', username: 'me' }; });
  const notes = [];
  const clicks = [];
  class Notification {
    static isSupported() { return true; }
    constructor(options) { this.options = options; this.handlers = {}; notes.push(this); }
    on(name, fn) { this.handlers[name] = fn; }
    show() {}
  }
  let tool = null;
  tool = createDmUnsend({
    getWindow: () => ({ webContents: page.webContents, isDestroyed: () => false }),
    checkAccount,
    busyReason,
    store,
    readSource: async (file) => `ENGINE ${file}`,
    Notification,
    onNotificationClick: () => clicks.push('open'),
    now: () => clock.now,
    random: () => 0,
    wait: async (ms) => { clock.now += ms; await waitHook?.(tool, page, clock); await new Promise(setImmediate); },
  });
  const finished = async () => { while (tool.running) await new Promise(setImmediate); return tool.snapshot().run; };
  return { tool, page, clock, store, notes, clicks, finished };
}

test('a request needs chats, a choice and the confirmation', () => {
  assert.deepEqual(cleanUnsendRequest(request()), { what: 'all', count: null, reactions: false, chats: [{ fbid: CHAT(1), label: '@pal' }] });
  const both = cleanUnsendRequest(request({ what: 'newest', count: 10, reactions: true, chats: [{ fbid: CHAT(1) }, { fbid: CHAT(1), label: 'again' }, { fbid: 'nope' }] }));
  assert.deepEqual(both, { what: 'newest', count: 10, reactions: true, chats: [{ fbid: CHAT(1), label: `Chat ${CHAT(1)}` }] });
  assert.equal(cleanUnsendRequest(request({ what: 'reactions' })).reactions, true);
  assert.throws(() => cleanUnsendRequest(request({ confirm: undefined })), /needs your confirmation/);
  assert.throws(() => cleanUnsendRequest(request({ what: 'everyone' })), /Choose what to remove/);
  assert.throws(() => cleanUnsendRequest(request({ chats: [] })), /at least one chat/);
  assert.throws(() => cleanUnsendRequest(request({ what: 'oldest', count: 0 })), /from 1 to 5,000/);
  assert.throws(() => cleanUnsendRequest(request({ what: 'newest', count: 5_001 })), /from 1 to 5,000/);
  assert.throws(() => cleanUnsendRequest(request({ chats: Array.from({ length: MAX_CHATS + 1 }, (_, n) => ({ fbid: CHAT(n) })) })), /up to 50 chats/);
  assert.throws(() => cleanUnsendRequest(null), /Choose what to remove/);
});

test('chat addresses are Instagram\'s own', () => {
  assert.equal(chatUrl(CHAT(1)), `https://www.instagram.com/direct/t/${CHAT(1)}/`);
  assert.throws(() => chatUrl('../accounts/'), /Not a chat ID/);
  assert.equal(chatIdFromUrl(chatUrl(CHAT(2))), CHAT(2));
  assert.equal(chatIdFromUrl(`https://www.instagram.com.example/direct/t/${CHAT(2)}/`), '');
  assert.equal(chatIdFromUrl('https://www.instagram.com/direct/inbox/'), '');
  assert.equal(chatIdFromUrl('nonsense'), '');
});

test('chats are worked through in order; only verified removals count', async () => {
  const page = fakePage({ runs: {
    [CHAT(1)]: [{ status: 'preparing' }, { status: 'running', removed: 2, message: '2 unsent.' }, { status: 'waiting', removed: 2 }, { status: 'completed', removed: 3 }],
    [CHAT(2)]: [{ status: 'running', removed: 1 }, { status: 'error', removed: 1, uncertain: 1, message: '1 unsent. 1 action could not be confirmed.' }],
  } });
  const ctx = await setup({ page });
  const started = await ctx.tool.start(request({ chats: [{ fbid: CHAT(1), label: '@pal' }, { fbid: CHAT(2), label: '@kim' }, { fbid: CHAT(3), label: '@sam' }], what: 'newest', count: 5 }));
  assert.equal(started.running, true);
  await assert.rejects(ctx.tool.start(request()), /already running/);
  const run = await ctx.finished();
  assert.equal(run.state, 'done');
  assert.equal(run.removed, 5);
  assert.deepEqual(run.chats.map((chat) => [chat.state, chat.removed]), [['done', 3], ['problem', 1], ['done', 1]]);
  assert.match(run.chats[1].note, /could not be confirmed/);
  assert.equal(run.summary, '5 messages unsent. 1 chat needs a look.');
  assert.deepEqual(page.calls.filter(([name]) => name === 'messages').map((call) => call[1]), [CHAT(1), CHAT(2), CHAT(3)]);
  assert.match(page.calls.find(([name]) => name === 'messages')[2], /"newest", 5, /);
  assert.deepEqual(page.calls.find(([name]) => name === 'engine'), ['engine', ENGINE_FILES.length]);
  assert.deepEqual(page.throttling, [false, true], 'the page keeps running out of sight, only during the run');
  assert.equal(ctx.notes.length, 1);
  assert.equal(ctx.notes[0].options.title, 'DM Unsend finished');
  ctx.notes[0].handlers.click();
  assert.deepEqual(ctx.clicks, ['open']);
  assert.deepEqual(Object.keys((await ctx.store.read('meta')).recentUnsends).sort(), [CHAT(1), CHAT(2), CHAT(3)]);
});

test('a chat Instagram swaps for another is left untouched', async () => {
  const page = fakePage();
  page.openThread = CHAT(9);
  const ctx = await setup({ page });
  await ctx.tool.start(request());
  const run = await ctx.finished();
  assert.equal(run.chats[0].state, 'problem');
  assert.match(run.chats[0].note, /opened a different chat, so nothing was removed/);
  assert.equal(page.calls.some(([name]) => name === 'messages'), false);
});

test('a chat that never loads is reported, and the next one still runs', async () => {
  const ctx = await setup({ page: fakePage({ ready: (id) => id !== CHAT(1) }) });
  await ctx.tool.start(request({ chats: [{ fbid: CHAT(1), label: 'a' }, { fbid: CHAT(2), label: 'b' }] }));
  const run = await ctx.finished();
  assert.deepEqual(run.chats.map((chat) => chat.state), ['problem', 'done']);
  assert.equal(run.chats[0].note, 'Open a conversation first.');
});

test('a sign-out, a security check or a block ends the whole run', async () => {
  for (const [flag, words] of [['signedOut', /signed you out/], ['challenge', /confirm your account/], ['blocked', /blocked this for now/], ['limited', /slow down/]]) {
    const ctx = await setup({ page: fakePage({ runs: { [CHAT(1)]: [{ status: 'running', removed: 1 }, { status: 'error', removed: 1, [flag]: true }] } }) });
    await ctx.tool.start(request({ chats: [{ fbid: CHAT(1), label: 'a' }, { fbid: CHAT(2), label: 'b' }] }));
    const run = await ctx.finished();
    assert.equal(run.state, 'problem', flag);
    assert.match(run.problem, words);
    assert.deepEqual(run.chats.map((chat) => chat.state), ['problem', 'skipped']);
    assert.equal(run.removed, 1);
    assert.equal(ctx.notes[0].options.title, 'DM Unsend stopped');
  }
  const login = await setup({ page: fakePage({ urlFor: () => 'https://www.instagram.com/accounts/login/' }) });
  await login.tool.start(request());
  assert.equal((await login.finished()).state, 'problem');
  assert.equal(runProblem({ status: 'error' }), '');
});

test('Stop ends the current chat and skips the rest, without a notification', async () => {
  const page = fakePage({ runs: { [CHAT(1)]: [{ status: 'running', removed: 1 }] } });
  const ctx = await setup({ page, waitHook: (tool) => { if (tool.snapshot().run?.removed) tool.stop(); } });
  await ctx.tool.start(request({ chats: [{ fbid: CHAT(1), label: 'a' }, { fbid: CHAT(2), label: 'b' }] }));
  const run = await ctx.finished();
  assert.equal(run.state, 'stopped');
  assert.deepEqual(run.chats.map((chat) => chat.state), ['stopped', 'skipped']);
  assert.equal(ctx.notes.length, 0);
  // One chat, stopped: still "stopped", not "finished".
  const one = await setup({ page: fakePage({ runs: { [CHAT(1)]: [{ status: 'running', removed: 1 }] } }), waitHook: (tool) => { if (tool.snapshot().run?.removed) tool.stop(); } });
  await one.tool.start(request());
  assert.equal((await one.finished()).state, 'stopped');
});

test('a page that reloads or freezes ends the chat', async () => {
  const gone = await setup({ page: fakePage({ runs: { [CHAT(1)]: [{ status: 'running', removed: 1 }, null] } }) });
  await gone.tool.start(request());
  assert.match((await gone.finished()).chats[0].note, /page changed while this was running/);
  const frozen = await setup({ page: fakePage({ runs: { [CHAT(1)]: [{ status: 'running', removed: 1 }] } }) });
  await frozen.tool.start(request());
  assert.match((await frozen.finished()).chats[0].note, /stopped responding/);
  assert.equal(frozen.page.url, 'https://www.instagram.com/direct/inbox/', 'leaving the page ends what was running in it');
});

test('reactions run alone, or after the messages', async () => {
  const alone = await setup();
  await alone.tool.start(request({ what: 'reactions' }));
  const only = await alone.finished();
  assert.deepEqual(alone.page.calls.filter(([name]) => ['messages', 'reactions'].includes(name)).map(([name]) => name), ['reactions']);
  assert.equal(only.summary, '2 reactions removed.');
  const both = await setup();
  await both.tool.start(request({ reactions: true }));
  const run = await both.finished();
  assert.deepEqual(both.page.calls.filter(([name]) => ['messages', 'reactions'].includes(name)).map(([name]) => name), ['messages', 'reactions']);
  assert.equal(runSummary(run), '1 message unsent, 2 reactions removed.');
});

test('it needs the right account and a free page', async () => {
  const wrong = await setup({ checkAccount: async () => ({ kind: 'account', reason: 'A different account is signed in.' }) });
  await assert.rejects(wrong.tool.start(request()), /different account/);
  assert.equal(wrong.tool.running, false);
  assert.equal(wrong.page.calls.length, 0, 'nothing is opened');
  const busy = await setup({ busyReason: () => 'Live Like Me is using the Instagram tab. Stop it first.' });
  await assert.rejects(busy.tool.start(request()), /Live Like Me is using/);
});

test('the open chat can be added by hand', async () => {
  const ctx = await setup();
  await assert.rejects(ctx.tool.openChat(), /Open a chat in the Instagram tab first/);
  ctx.page.url = chatUrl(CHAT(7));
  assert.deepEqual(await ctx.tool.openChat(), { fbid: CHAT(7), label: 'Pal' });
});

test('while it runs, nothing else moves the Instagram page', async () => {
  const calls = [];
  const live = { start: () => calls.push('start'), resume: () => calls.push('resume'), stop: () => 'stopped' };
  const instagram = { navigate: () => calls.push('navigate') };
  const dashboard = createDashboardCommands({ service: { store: {} }, live, instagram, unsend: { running: true } });
  for (const name of ['liveStart', 'liveResume', 'instagramNavigate']) await assert.rejects(dashboard.run(name, {}), /DM Unsend is using the Instagram tab/);
  assert.deepEqual(calls, []);
  assert.equal(await dashboard.run('liveStop'), 'stopped');
  const without = createDashboardCommands({ service: { store: {} } });
  assert.deepEqual(await without.run('unsendSnapshot'), { available: false });
  assert.deepEqual(await without.run('mutualSnapshot'), { available: false });
  await assert.rejects(without.run('unsendStart', {}), /DM Unsend is not running in this app/);
});

test('the app ships the engine files, and the page scripts fit the real engine', async () => {
  const { build } = JSON.parse(await readFile(repoFile('package.json'), 'utf8'));
  for (const file of ENGINE_FILES) assert.ok(build.files.includes(file), `${file} ships in the app`);
  assert.notEqual(UNSEND_WORLD_ID, LIVE_WORLD_ID);
  const sources = Object.fromEntries(await Promise.all(ENGINE_FILES.map(async (file) => [file, await readFile(repoFile(file), 'utf8')])));
  const all = Object.values(sources).join('\n;\n');
  for (const name of ['InstaToolboxDmThreadUnsender', 'InstaToolboxInstagramInspector', 'InstaToolboxInstagramViewer', 'InstaToolboxOwnReactions', 'InstaToolboxReactionCleanup']) {
    assert.match(all, new RegExp(`${name}\\b`), name);
  }
  const scripts = [PAGE.loaded(), PAGE.inspect(), PAGE.title(), PAGE.stop(), PAGE.progress('messages'), PAGE.progress('reactions'),
    PAGE.startMessages({ fbid: CHAT(1), scope: 'all', limit: null }), PAGE.startReactions({ fbid: CHAT(1), username: 'me' })];
  for (const code of scripts) assert.doesNotThrow(() => new vm.Script(code));

  // The real plan maker accepts what the page scripts pass.
  const context = vm.createContext({ console, setTimeout, clearTimeout, AbortController, URL, Date });
  context.globalThis = context;
  vm.runInContext(sources['extension/action-labels.js'], context);
  for (const [scope, limit] of [['all', null], ['newest', 10], ['oldest', 1]]) {
    const plan = vm.runInContext(`InstaToolboxDmThreadUnsender.createPlan({ threadId: '${CHAT(1)}', scope: '${scope}', limit: ${limit}, speed: 'standard', expiresAt: Date.now() + 43200000 })`, context);
    assert.equal(plan.scope, scope);
    assert.equal(plan.limit, limit);
  }
  assert.equal(vm.runInContext('typeof InstaToolboxDmThreadUnsender.stop', context), 'function');
});
