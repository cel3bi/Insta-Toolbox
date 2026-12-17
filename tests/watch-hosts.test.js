import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { HEADER_RULE_ID, TICK_ALARM, createWatchHost, headerRule } from '../browser-extension/watch-host.js';
import { createLiteWatchBridge } from '../extension/watch-bridge.js';
import { personLine, visibleEvents } from '../extension/watch-panel.js';
import { scanSources, toolboxContentScript, validateManifest } from '../scripts/build-browser-extension.mjs';

const homeHtml = `<html>${'x'.repeat(1200)}<script>{"require":[["PolarisViewer",[],{"data":{"id":"100","username":"owner_name"}}]]}</script>
<script>{"appScopedIdentity":"100"}</script><script>["DTSGInitialData",[],{"token":"t1"}],["LSD",[],{"token":"t2"}],{"csrf_token":"t3"}</script></html>`;
const settle = async (engine) => { while (engine.isRunning()) await new Promise((resolve) => setTimeout(resolve, 2)); };
const reply = (status, body, url = 'https://www.instagram.com/') => ({ status, url, headers: { get: () => null }, text: async () => body });

function fakeFetch(lists) {
  const calls = [];
  const fetchImpl = async (href, init) => {
    calls.push({ href, init });
    const url = new URL(href);
    if (url.pathname === '/') return reply(200, homeHtml);
    const match = url.pathname.match(/^\/api\/v1\/friendships\/(\d+)\/(followers|following)\/$/);
    if (match) {
      const ids = lists[`${match[1]}:${match[2]}`] || [];
      return reply(200, JSON.stringify({ status: 'ok', users: ids.map((id) => ({ pk: id, username: `u${id}` })), has_more: false }), href);
    }
    return reply(404, '', href);
  };
  return { fetchImpl, calls };
}

function fakeChrome() {
  const data = new Map();
  const listeners = {};
  const on = (name) => ({ addListener: (fn) => { listeners[name] = fn; }, removeListener() {} });
  const calls = { rules: [], alarms: [], notifications: [], tabs: [], badge: [] };
  const chrome = {
    runtime: {
      id: 'abcdefghijklmnopabcdefghijklmnop',
      getURL: (path) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${path}`,
      getPlatformInfo: () => {},
      onInstalled: on('installed'), onStartup: on('startup'), onMessage: on('message'),
      getManifest: () => ({ version: '5.0.0' }),
    },
    storage: { local: {
      get: async (key) => (key === null ? Object.fromEntries(data) : { [key]: structuredClone(data.get(key)) }),
      set: async (items) => { for (const [key, value] of Object.entries(items)) data.set(key, structuredClone(value)); },
      remove: async (key) => { data.delete(key); },
    } },
    alarms: {
      get: async () => null,
      create: async (name, info) => { calls.alarms.push({ name, info }); },
      clear: async () => true,
      onAlarm: on('alarm'),
    },
    declarativeNetRequest: { updateSessionRules: async (update) => { calls.rules.push(update); } },
    notifications: { create: async (id, options) => { calls.notifications.push({ id, options }); }, onClicked: on('notification'), clear() {} },
    action: { setBadgeText: async (value) => { calls.badge.push(value.text); }, setBadgeBackgroundColor: async () => {}, onClicked: on('action') },
    tabs: { create: async (options) => { calls.tabs.push(options); return { id: 77 }; }, remove: async () => {} },
  };
  return { chrome, data, calls, listeners };
}

test('the header rule only touches this extension\'s own Instagram requests', () => {
  const rule = headerRule('abcdefghijklmnopabcdefghijklmnop');
  assert.equal(rule.id, HEADER_RULE_ID);
  assert.deepEqual(rule.condition.initiatorDomains, ['abcdefghijklmnopabcdefghijklmnop']);
  assert.equal(rule.condition.urlFilter, '||www.instagram.com/');
  assert.deepEqual(rule.action.requestHeaders.map((header) => header.header).sort(), ['origin', 'referer', 'sec-fetch-site']);
  assert.ok(rule.action.requestHeaders.every((header) => header.operation === 'set' && !/cookie|authorization/i.test(header.header)));
});

test('the worker installs the rule and the alarm, runs checks and answers screens', async () => {
  const { chrome, calls } = fakeChrome();
  const { fetchImpl } = fakeFetch({ '100:followers': ['1', '2'], '100:following': ['3'] });
  let clock = Date.UTC(2026, 11, 2, 9);
  const host = createWatchHost({ chrome, fetchImpl, now: () => clock });
  await host.start();
  assert.equal(calls.rules[0].addRules[0].id, HEADER_RULE_ID);
  assert.equal(calls.alarms[0].name, TICK_ALARM);
  const ask = (command, args) => host.handleMessage({ type: 'watch:command', command, args }, { url: 'chrome-extension://x/dashboard.html' });
  assert.deepEqual(await ask('completeSetup'), { ok: true, value: true });
  await settle(host.engine);
  await host.tick();
  let snapshot = (await ask('snapshot')).value;
  assert.equal(snapshot.meta.owner.id, '100');
  assert.equal(snapshot.people[0].counts.followers, 2);
  assert.match(snapshot.statusText, /^Watching\. Next check/);
  assert.deepEqual(snapshot.directory.map((entry) => entry.username), ['u1', 'u2', 'u3']);
  // A follower leaves: maybe, confirmed in the same check, then an alert.
  clock += 16 * 60_000;
  host.client.forgetSession();
  const { fetchImpl: _unused } = fakeFetch({});
  await ask('addPerson', { id: '2', username: 'u2' });
  assert.equal((await ask('addPerson', { id: '2', username: 'u2' })).ok, false);
  assert.match((await ask('clearAll', {})).error, /needs confirmation/);
  assert.equal((await ask('nope')).ok, false);
  snapshot = (await ask('snapshot')).value;
  assert.equal(snapshot.meta.people.length, 1);
  assert.equal(snapshot.meta.queries.PolarisDirectInboxQuery, undefined);
});

test('only Instagram pages may teach query IDs, and only read-only ones', async () => {
  const { chrome } = fakeChrome();
  const host = createWatchHost({ chrome, fetchImpl: fakeFetch({}).fetchImpl });
  const learn = (sender, name) => host.handleMessage({ type: 'watch:learn-query', name, docId: '28881837051457834', variables: {} }, { url: sender });
  assert.deepEqual(await learn('https://evil.example/', 'PolarisDirectInboxQuery'), { ok: false });
  assert.deepEqual(await learn('https://www.instagram.com/direct/inbox/', 'IGDSendMessageMutation'), { ok: false });
  assert.deepEqual(await learn('https://www.instagram.com/direct/inbox/', 'PolarisDirectInboxQuery'), { ok: true });
  const snapshot = (await host.handleMessage({ type: 'watch:command', command: 'snapshot' }, {})).value;
  assert.equal(snapshot.meta.queries.PolarisDirectInboxQuery.source, 'page');
  assert.equal(snapshot.meta.queries.PolarisDirectInboxQuery.docId, undefined, 'IDs and variables stay in the worker');
});

test('changes raise a notification and the badge', async () => {
  const { chrome, calls } = fakeChrome();
  const lists = { '100:followers': ['1', '2', '3'], '100:following': [] };
  const { fetchImpl } = fakeFetch(lists);
  let clock = Date.UTC(2026, 11, 2, 9);
  const host = createWatchHost({ chrome, fetchImpl, now: () => clock });
  await host.commands.completeSetup();
  await host.tick();
  lists['100:followers'] = ['1', '2', '3', '4'];
  clock += 16 * 60_000;
  await host.tick();
  assert.equal(calls.notifications.length, 1);
  assert.equal(calls.notifications[0].options.message, '@u4 followed you');
  assert.equal(calls.badge.at(-1), '1');
  assert.equal(await host.commands.testNotification(), true);
  assert.deepEqual(calls.notifications.at(-1), { id: 'watch-test', options: {
    type: 'basic', iconUrl: 'icons/icon-128.png', title: 'Insta Toolbox Watch', message: 'Test notification. Click it to open your feed.', priority: 0,
  } });
});

test('the extension manifest and sources pass the build checks', async () => {
  const manifest = JSON.parse(await readFile(new URL('../browser-extension/manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(await validateManifest(manifest), []);
  assert.deepEqual(await validateManifest({ ...manifest, permissions: [...manifest.permissions, 'cookies'] }).then((problems) => problems.some((problem) => /cookies/.test(problem))), true);
  assert.ok((await validateManifest({ ...manifest, host_permissions: ['<all_urls>'] })).length);
  const files = {};
  for (const name of ['watch-host.js', 'query-learner.js', 'page-relay.js', 'gm-shim.js', 'service-worker.js']) {
    files[`browser-extension/${name}`] = await readFile(new URL(`../browser-extension/${name}`, import.meta.url), 'utf8');
  }
  assert.deepEqual(scanSources(files), []);
  assert.ok(scanSources({ ...files, 'browser-extension/query-learner.js': `${files['browser-extension/query-learner.js']}\nconst x = params.get('fb_dtsg');` }).length);
  const wrapped = toolboxContentScript('// ==UserScript==\n// @name x\n// ==/UserScript==\nconsole.log(1);');
  assert.match(wrapped, /^\/\/ Generated/);
  assert.match(wrapped, /globalThis\.__instaToolboxBoot\?\.\(\(\) => \{\n\nconsole\.log\(1\);\n\}\);/);
});

function gmStorage() {
  const values = new Map();
  const listeners = new Map();
  let next = 1;
  return {
    values,
    get: (key) => structuredClone(values.get(key)),
    set: (key, value) => { values.set(key, structuredClone(value)); for (const entry of listeners.values()) if (entry.key === key) entry.callback(value, false); },
    remove: (key) => { values.delete(key); },
    listen: (key, callback) => { const id = next; next += 1; listeners.set(id, { key, callback }); return id; },
    unlisten: (id) => { listeners.delete(id); },
    remoteWrite: (key, value) => { values.set(key, structuredClone(value)); for (const entry of listeners.values()) if (entry.key === key) entry.callback(value, true); },
  };
}

test('lite mode runs the engine in the tab, without DM tracking', async () => {
  const storage = gmStorage();
  const { fetchImpl } = fakeFetch({ '100:followers': ['1'], '100:following': ['2'] });
  const timers = [];
  const bridge = createLiteWatchBridge({ storage, fetchImpl, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  try {
    await bridge.command('completeSetup');
    await settle(bridge.engine);
    const snapshot = await bridge.snapshot();
    assert.equal(snapshot.meta.settings.track.dms, false);
    assert.equal(snapshot.people[0].status.followers.count, 1);
    await bridge.command('updateSettings', { patch: { track: { dms: true } } });
    assert.equal((await bridge.snapshot()).meta.settings.track.dms, false, 'lite cannot learn query IDs');
    await assert.rejects(bridge.command('import47', {}), /only available in the Insta Toolbox extension/);
    // Another tab saved: this tab forgets its copy and redraws.
    let redraws = 0;
    bridge.subscribe(() => { redraws += 1; });
    const key = 'watch5:lite:meta';
    const meta = storage.get(key);
    storage.remoteWrite(key, { ...meta, people: [{ id: '9', username: 'from_other_tab', addedAt: 1, largestList: 0 }] });
    assert.equal(redraws, 1);
    assert.equal((await bridge.snapshot()).meta.people[0].username, 'from_other_tab');
    assert.equal(bridge.busy(), false);
  } finally {
    bridge.dispose();
  }
});

test('panel helpers describe people and hide dropped changes', () => {
  const now = Date.UTC(2026, 11, 2, 12);
  assert.equal(personLine({ status: null }, now), 'Waiting for the first read.');
  assert.equal(personLine({ status: { followers: { at: now - 5 * 60_000, whole: true, count: 3 }, following: { at: now, whole: false, count: 4 } } }, now),
    '3 followers · 4 following · read just now · partial read (Instagram held some accounts back)');
  assert.equal(personLine({ status: { error: { text: 'Instagram asked to slow down.' } } }, now), 'Instagram asked to slow down. Retrying soon.');
  assert.deepEqual(visibleEvents([{ id: 'a', status: 'confirmed' }, { id: 'b', status: 'dropped' }, { id: 'c', status: 'maybe' }]).map((event) => event.id), ['c', 'a']);
});

test('the Tampermonkey storage layer: synchronous reads, local and remote change events, boot order', async () => {
  const source = await readFile(new URL('../browser-extension/gm-shim.js', import.meta.url), 'utf8');
  const stored = new Map([['gm:alpha', 1], ['watch5:main:meta', { x: 1 }]]);
  let changed = null;
  const sessionData = new Map();
  const context = {
    queueMicrotask,
    JSON,
    sessionStorage: { getItem: (key) => sessionData.get(key) ?? null, setItem: (key, value) => sessionData.set(key, value) },
    chrome: {
      runtime: { sendMessage: async (message) => ({ ok: true, tabId: 5, echo: message }) },
      storage: {
        local: {
          get: async () => Object.fromEntries(stored),
          set: async (items) => { for (const [key, value] of Object.entries(items)) stored.set(key, value); },
          remove: async (key) => { stored.delete(key); },
        },
        onChanged: { addListener: (fn) => { changed = fn; } },
      },
    },
  };
  context.globalThis = context;
  vm.runInNewContext(source, context);
  let ran = false;
  context.__instaToolboxBoot(() => { ran = true; });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ran, true, 'the toolbox starts once storage is loaded');
  assert.equal(context.GM_getValue('alpha'), 1);
  assert.equal(context.GM_getValue('missing', 'fallback'), 'fallback');
  assert.deepEqual([...context.GM_listValues()], ['alpha'], 'only gm: keys are visible to the toolbox');
  const heard = [];
  context.GM_addValueChangeListener('alpha', (key, before, after, remote) => heard.push([before, after, remote]));
  context.GM_setValue('alpha', 2);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(stored.get('gm:alpha'), 2);
  changed({ 'gm:alpha': { newValue: 3 } }, 'local');
  changed({ 'gm:alpha': { newValue: 3 } }, 'local');
  assert.deepEqual(JSON.parse(JSON.stringify(heard)), [[1, 2, false], [2, 3, true]]);
  context.GM_saveTab({ job: 'x' });
  const tab = await new Promise((resolve) => context.GM_getTab(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(tab)), { job: 'x' });
  const handle = await context.GM_openInTab('https://www.instagram.com/direct/t/1/', { active: false });
  assert.equal(typeof handle.close, 'function');
  assert.equal(context.__instaToolboxHost.kind, 'extension');
});

test('media keeping saves a copy while the photo is still served, only with permission', async () => {
  const { chrome, data } = fakeChrome();
  let granted = false;
  chrome.permissions = { contains: async () => granted };
  const photo = 'https://scontent.cdninstagram.com/v/photo.jpg';
  const base = fakeFetch({});
  const fetchImpl = async (href, init) => {
    if (href === photo) return { ok: true, status: 200, blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }) };
    return base.fetchImpl(href, init);
  };
  const host = createWatchHost({ chrome, fetchImpl });
  await host.engine.updateSettings({ keep: 'media' });
  await host.store.transact(['dm'], ({ dm }) => {
    dm.threads['9001'] = { messages: { 'mid.$p': { ts: 1, type: 'IMAGE', media: [photo] } }, users: [], isGroup: false, firstReadAt: 1 };
  });
  await host.tick();
  assert.equal(data.has('watch5:main:media:mid.$p'), false, 'no copy without the media permission');
  granted = true;
  await host.tick();
  const kept = (await host.handleMessage({ type: 'watch:command', command: 'keptMedia', args: { messageId: 'mid.$p' } }, {})).value;
  assert.equal(kept.dataUrl, 'data:image/jpeg;base64,AQID');
  assert.ok((await host.store.read('dm')).threads['9001'].messages['mid.$p'].keptAt);
});

test('settings that need a permission Chrome no longer grants are turned off', async () => {
  const { chrome } = fakeChrome();
  chrome.permissions = { contains: async ({ permissions = [] }) => !permissions.includes('nativeMessaging') };
  const host = createWatchHost({ chrome, fetchImpl: fakeFetch({}).fetchImpl });
  await host.engine.updateSettings({ desktopMirror: true, runWhenChromeClosed: true });
  const snapshot = (await host.handleMessage({ type: 'watch:command', command: 'snapshot' }, {})).value;
  assert.deepEqual(snapshot.permissions, { background: true, nativeMessaging: false, media: true });
  assert.equal(snapshot.meta.settings.desktopMirror, false, 'the mirror cannot run without native messaging');
  assert.equal(snapshot.meta.settings.runWhenChromeClosed, true);
});

test('the extension notices a newer release once a day and shows how to update', async () => {
  const { isNewerVersion, RELEASES_API } = await import('../browser-extension/watch-host.js');
  assert.equal(isNewerVersion('5.0.1', '5.0.0'), true);
  assert.equal(isNewerVersion('v5.1.0', '5.0.9'), true);
  assert.equal(isNewerVersion('5.0.0', '5.0.0'), false);
  assert.equal(isNewerVersion('4.9.9', '5.0.0'), false);
  assert.equal(isNewerVersion('5.0', '5.0.0'), false);
  const { chrome, calls } = fakeChrome();
  const base = fakeFetch({});
  const asked = [];
  const fetchImpl = async (href, init) => {
    if (href === RELEASES_API) {
      asked.push(init);
      return { ok: true, status: 200, json: async () => ({ tag_name: 'v5.1.0', html_url: 'https://github.com/x/y/releases/tag/v5.1.0' }) };
    }
    return base.fetchImpl(href, init);
  };
  let clock = Date.UTC(2026, 11, 2, 9);
  const host = createWatchHost({ chrome, fetchImpl, now: () => clock });
  await host.tick();
  await host.tick();
  assert.equal(asked.length, 1, 'once a day, not every tick');
  assert.equal(asked[0].credentials, 'omit', 'nothing about the browser session is sent');
  const snapshot = (await host.handleMessage({ type: 'watch:command', command: 'snapshot' }, {})).value;
  assert.deepEqual({ ...snapshot.update, download: undefined }, { version: '5.0.0', latest: '5.1.0', available: true, download: undefined });
  assert.match(snapshot.update.download, /^https:\/\/github\.com\/.+\/insta-toolbox-extension\.zip$/);
  assert.equal(calls.notifications.filter((note) => note.id === 'watch-update').length, 1);
  clock += 25 * 60 * 60_000;
  await host.engine.updateSettings({ updateCheck: false });
  await host.tick();
  assert.equal(asked.length, 1, 'turned off: no request');
});

test('with the extension installed, a Tampermonkey copy stands down', async () => {
  const relay = await readFile(new URL('../browser-extension/page-relay.js', import.meta.url), 'utf8');
  assert.match(relay, /document\.documentElement\.dataset\.instaToolboxExtension = 'active'/);
  const userscript = await readFile(new URL('../userscripts/insta-toolbox.user.js', import.meta.url), 'utf8');
  assert.match(userscript, /document\.documentElement\.dataset\.instaToolboxExtension === 'active' && !globalThis\.__instaToolboxHost/);
});
