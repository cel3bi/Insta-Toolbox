// Insta Toolbox extension worker: hosts the Watch engine in the background.
//
// - Checks run from a chrome.alarms timer, with no Instagram tab needed.
// - Instagram's GraphQL refuses requests that do not look like its own page,
//   so one session rule sets Origin, Referer and Sec-Fetch-Site on requests
//   this extension starts to www.instagram.com. It never touches requests
//   from pages, and it never reads or sets anything else.
// - Storage is chrome.storage.local; the engine is the only writer. Screens
//   (dashboard, in-page Watch tab) send commands as messages.
// - Alerts: Windows notifications, the toolbar badge, an optional sound
//   (played by an offscreen page) and an optional daily summary.

import { describeEvent } from '../extension/watch/change-engine.js';
import { createInstagramClient, createRequestBudget } from '../extension/watch/client.js';
import { createWatchEngine } from '../extension/watch/engine.js';
import { importFriendWatch47 } from '../extension/watch/import-47.js';
import { estimateFriendCycle } from '../extension/watch/scheduler.js';
import { TEST_NOTIFICATION, buildSnapshot as sharedBuildSnapshot, statusText as sharedStatusText } from '../extension/watch/snapshot.js';
import { createWatchStore, unseenCount } from '../extension/watch/store.js';

export const NATIVE_HOST = 'com.insta_toolbox.watch';
export const RELEASES_API = 'https://api.github.com/repos/cel3bi/Insta-Toolbox/releases/latest';
export const EXTENSION_DOWNLOAD = 'https://github.com/cel3bi/Insta-Toolbox/releases/latest/download/insta-toolbox-extension.zip';

export function isNewerVersion(latest, current) {
  const parse = (value) => String(value || '').replace(/^v/, '').split('.').map((part) => Number(part));
  const [a, b] = [parse(latest), parse(current)];
  if (a.length !== 3 || b.length !== 3 || [...a, ...b].some((part) => !Number.isSafeInteger(part) || part < 0)) return false;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return false;
}

export const TICK_ALARM = 'watch-tick';
export const SUMMARY_ALARM = 'watch-daily-summary';
export const HEADER_RULE_ID = 4701;
const INSTAGRAM = 'https://www.instagram.com';
const NAMESPACE = 'main';
const MINUTE = 60_000;

export function headerRule(extensionId) {
  return {
    id: HEADER_RULE_ID,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'origin', operation: 'set', value: INSTAGRAM },
        { header: 'referer', operation: 'set', value: `${INSTAGRAM}/` },
        { header: 'sec-fetch-site', operation: 'set', value: 'same-origin' },
      ],
    },
    condition: {
      urlFilter: '||www.instagram.com/',
      initiatorDomains: [extensionId],
      resourceTypes: ['xmlhttprequest', 'other'],
    },
  };
}

export function chromeKv(storage) {
  return {
    get: async (key) => (await storage.get(key))[key],
    set: (key, value) => storage.set({ [key]: value }),
    remove: (key) => storage.remove(key),
  };
}

// Shared with the userscript lite mode and the desktop app.
export const buildSnapshot = sharedBuildSnapshot;
export const statusText = sharedStatusText;

export function createWatchHost({ chrome, fetchImpl, now = Date.now, random = Math.random }) {
  const store = createWatchStore({ kv: chromeKv(chrome.storage.local), namespace: NAMESPACE, now });
  const budget = createRequestBudget({ now });
  const client = createInstagramClient({ fetchImpl, now, random, budget });
  let notifyTargets = new Map();

  const engine = createWatchEngine({
    client,
    store,
    now,
    onEvents: (events) => alert(events),
  });

  async function settings() {
    return (await store.read('meta')).settings;
  }

  async function updateBadge() {
    const meta = await store.read('meta');
    const show = meta.settings.alerts.badge !== false && meta.unseen > 0;
    await chrome.action?.setBadgeBackgroundColor?.({ color: '#b83d67' });
    await chrome.action?.setBadgeText?.({ text: show ? String(Math.min(meta.unseen, 999)) : '' });
  }

  async function playSound() {
    if (!chrome.offscreen?.createDocument) return;
    try {
      const existing = await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      if (!existing?.length) {
        await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['AUDIO_PLAYBACK'], justification: 'Watch alert sound' });
      }
      await chrome.runtime.sendMessage({ type: 'offscreen:chime' });
    } catch { /* sound is a nicety */ }
  }

  // Optional mirror to the Insta Toolbox desktop app (Chrome native
  // messaging). Only change summaries go there, never page tokens.
  let nativePort = null;
  function mirror(message) {
    if (!chrome.runtime.connectNative) return;
    try {
      if (!nativePort) {
        nativePort = chrome.runtime.connectNative(NATIVE_HOST);
        nativePort.onDisconnect.addListener(() => { nativePort = null; });
        nativePort.postMessage({ type: 'hello', version: chrome.runtime.getManifest?.().version || '' });
      }
      nativePort.postMessage(message);
    } catch {
      nativePort = null;
    }
  }

  async function alert(events) {
    const confirmedOrMaybe = events.filter((event) => event.status !== 'dropped');
    if (!confirmedOrMaybe.length) return;
    const current = await settings();
    if (current.desktopMirror) {
      mirror({ type: 'events', events: confirmedOrMaybe.map((event) => ({ ...event, text: describeEvent(event) })) });
    }
    await updateBadge();
    if (current.alerts.notification && chrome.notifications?.create) {
      const first = confirmedOrMaybe[0];
      const id = `watch-${first.id}`;
      const extra = confirmedOrMaybe.length > 1 ? ` (+${confirmedOrMaybe.length - 1} more)` : '';
      notifyTargets.set(id, first.id);
      await chrome.notifications.create(id, {
        type: 'basic',
        iconUrl: 'icons/icon-128.png',
        title: 'Insta Toolbox Watch',
        message: `${describeEvent(first)}${extra}`,
        priority: 0,
      });
    }
    if (current.alerts.sound) await playSound();
  }

  async function dailySummary() {
    const current = await settings();
    if (!current.alerts.dailySummary || !chrome.notifications?.create) return;
    const since = now() - 24 * 60 * MINUTE;
    const items = (await store.read('events')).items.filter((event) => event.at >= since && event.status !== 'dropped');
    const message = items.length
      ? items.slice(-4).map((event) => describeEvent(event)).join('\n') + (items.length > 4 ? `\n+${items.length - 4} more` : '')
      : 'No changes in the last 24 hours.';
    await chrome.notifications.create('watch-summary', { type: 'basic', iconUrl: 'icons/icon-128.png', title: `Watch: ${items.length} change${items.length === 1 ? '' : 's'} today`, message });
  }

  async function scheduleSummary() {
    const current = await settings();
    await chrome.alarms.clear(SUMMARY_ALARM);
    if (!current.alerts.dailySummary) return;
    const next = new Date(now());
    next.setHours(current.alerts.summaryHour ?? 20, 0, 0, 0);
    if (next.getTime() <= now()) next.setDate(next.getDate() + 1);
    await chrome.alarms.create(SUMMARY_ALARM, { when: next.getTime(), periodInMinutes: 24 * 60 });
  }

  async function installHeaderRule() {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [HEADER_RULE_ID],
      addRules: [headerRule(chrome.runtime.id)],
    });
  }

  // A tick keeps the worker awake with a cheap API call while reads run;
  // unfinished list reads are checkpointed if Chrome stops it anyway.
  // --- Keeping media (M4): while a DM's photo is still served, save a small
  // preview or the whole file, so it survives an unsend. Only with the
  // optional media-host permission the user granted in setup.
  const MEDIA_ORIGINS = ['https://*.cdninstagram.com/*', 'https://*.fbcdn.net/*'];
  const mediaKey = (messageId) => `watch5:${NAMESPACE}:media:${messageId}`;
  const MAX_FULL_BYTES = 15 * 1024 * 1024;
  const THUMB_EDGE = 320;

  async function blobToDataUrl(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`;
  }

  async function thumbnailOf(blob) {
    if (!blob.type.startsWith('image/') || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, THUMB_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return blobToDataUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 }));
  }

  async function keepMedia() {
    const meta = await store.read('meta');
    const keep = meta.settings.keep;
    if (keep !== 'thumbnail' && keep !== 'media') return 0;
    if (!(await chrome.permissions?.contains?.({ origins: MEDIA_ORIGINS }))) return 0;
    const dm = await store.read('dm');
    const pending = [];
    for (const [fbid, thread] of Object.entries(dm.threads || {})) {
      for (const [id, message] of Object.entries(thread.messages || {})) {
        if (message.media?.length && !message.keptAt && !message.keepFailedAt) pending.push({ fbid, id, url: message.media[0] });
      }
    }
    let saved = 0;
    for (const item of pending.slice(0, 10)) {
      let ok = false;
      try {
        const response = await fetchImpl(item.url, { credentials: 'omit', cache: 'no-store' });
        if (response.ok) {
          const blob = await response.blob();
          const dataUrl = keep === 'thumbnail' ? await thumbnailOf(blob) : (blob.size <= MAX_FULL_BYTES ? await blobToDataUrl(blob) : null);
          if (dataUrl) {
            await chrome.storage.local.set({ [mediaKey(item.id)]: { at: now(), type: blob.type, dataUrl } });
            ok = true;
            saved += 1;
          }
        }
      } catch { /* a media copy is best effort */ }
      await store.transact(['dm'], ({ dm: draft }) => {
        const message = draft.threads[item.fbid]?.messages?.[item.id];
        if (message) message[ok ? 'keptAt' : 'keepFailedAt'] = now();
      });
    }
    return saved;
  }

  // Retention: once a day, drop what the user chose not to keep.
  async function pruneDaily() {
    const key = `watch5:${NAMESPACE}:lastPrune`;
    const last = (await chrome.storage.local.get(key))[key] || 0;
    if (now() - last < 24 * 60 * MINUTE) return;
    await store.prune({ at: now() });
    const { feedDays } = (await settings()).retention;
    if (Number.isFinite(feedDays) && feedDays > 0) {
      const cutoff = now() - feedDays * 24 * 60 * MINUTE;
      const all = await chrome.storage.local.get(null);
      const stale = Object.entries(all).filter(([name, value]) => name.startsWith(`watch5:${NAMESPACE}:media:`) && value?.at < cutoff).map(([name]) => name);
      if (stale.length) await chrome.storage.local.remove(stale);
    }
    await chrome.storage.local.set({ [key]: now() });
  }

  // Settings that depend on an optional permission follow what Chrome
  // actually grants, so a permission removed in Chrome is not shown as on.
  let granted = { background: false, nativeMessaging: false, media: false };
  async function reconcilePermissions() {
    if (!chrome.permissions?.contains) return granted;
    const [background, nativeMessaging, media] = await Promise.all([
      chrome.permissions.contains({ permissions: ['background'] }),
      chrome.permissions.contains({ permissions: ['nativeMessaging'] }),
      chrome.permissions.contains({ origins: MEDIA_ORIGINS }),
    ]);
    granted = { background, nativeMessaging, media };
    const current = await settings();
    const patch = {};
    if (current.runWhenChromeClosed && !background) patch.runWhenChromeClosed = false;
    if (current.desktopMirror && !nativeMessaging) patch.desktopMirror = false;
    if (Object.keys(patch).length) await engine.updateSettings(patch);
    return granted;
  }

  // Once a day, ask GitHub for the latest release (no account data is sent).
  // An unpacked extension cannot update itself, so the dashboard shows how.
  const updateKey = `watch5:${NAMESPACE}:update`;
  async function checkForUpdate({ force = false } = {}) {
    const current = await settings();
    if (current.updateCheck === false) return null;
    const saved = (await chrome.storage.local.get(updateKey))[updateKey] || {};
    if (!force && now() - (saved.checkedAt || 0) < 24 * 60 * MINUTE) return saved;
    const installed = chrome.runtime.getManifest?.().version || '0.0.0';
    let next = { ...saved, checkedAt: now() };
    try {
      const response = await fetchImpl(RELEASES_API, { credentials: 'omit', cache: 'no-store', headers: { accept: 'application/vnd.github+json' } });
      if (response.ok) {
        const release = await response.json();
        const latest = String(release?.tag_name || '').replace(/^v/, '');
        if (/^\d+\.\d+\.\d+$/.test(latest)) next = { checkedAt: now(), latest, available: isNewerVersion(latest, installed) };
      }
    } catch { /* offline: try again tomorrow */ }
    await chrome.storage.local.set({ [updateKey]: next });
    if (next.available && next.latest !== saved.notifiedFor && chrome.notifications?.create) {
      await chrome.notifications.create('watch-update', { type: 'basic', iconUrl: 'icons/icon-128.png',
        title: `Insta Toolbox ${next.latest} is available`, message: 'Open Watch to see how to update.' });
      await chrome.storage.local.set({ [updateKey]: { ...next, notifiedFor: next.latest } });
    }
    return next;
  }

  // Overlapping calls (alarm, Check now, a new person) share one run.
  let ticking = null;
  function tick() {
    if (!ticking) ticking = runTick().finally(() => { ticking = null; });
    return ticking;
  }

  async function runTick() {
    const keepAlive = setInterval(() => { chrome.runtime.getPlatformInfo?.(() => {}); }, 20_000);
    try {
      budget.setLimit((await settings()).requestsPerHour);
      const result = await engine.tick({ maxJobs: 6, maxMs: 4 * MINUTE });
      await keepMedia().catch(() => 0);
      await pruneDaily().catch(() => {});
      await checkForUpdate().catch(() => null);
      return result;
    } finally {
      clearInterval(keepAlive);
      await updateBadge();
      const meta = await store.read('meta');
      if (meta.settings.desktopMirror) mirror({ type: 'status', status: meta.status, text: statusText(meta, now()) });
    }
  }

  const commands = {
    snapshot: async () => {
      const permissions = await reconcilePermissions();
      const saved = (await chrome.storage.local.get(updateKey))[updateKey] || {};
      const update = { version: chrome.runtime.getManifest?.().version || '', latest: saved.latest || '', available: Boolean(saved.available), download: EXTENSION_DOWNLOAD };
      return { ...(await buildSnapshot(store, { now: now() })), permissions, update };
    },
    checkForUpdate: () => checkForUpdate({ force: true }),
    checkNow: async () => { await engine.checkNow(); void tick(); return true; },
    addPerson: async ({ id, username }) => { const person = await engine.addPerson({ id, username }); void tick(); return person; },
    removePerson: ({ id }) => engine.removePerson(id),
    updateSettings: async ({ patch }) => {
      await engine.updateSettings(patch);
      await reconcilePermissions();
      await scheduleSummary();
      await updateBadge();
      return true;
    },
    completeSetup: async () => { await engine.completeSetup(); void tick(); return true; },
    markSeen: async ({ ids } = {}) => { await engine.markSeen(ids || null); await updateBadge(); return true; },
    noteYouUnfollowed: async ({ id, username }) => {
      let target = id;
      if (!target && username) {
        const meta = await store.read('meta');
        const members = (await store.read('lists'))[`${meta.owner?.id}:following`]?.baseline?.members || {};
        target = Object.entries(members).find(([, member]) => member.u === username)?.[0];
      }
      if (target) await engine.noteYouUnfollowed(target);
      return Boolean(target);
    },
    learnQuery: ({ name, docId, variables }) => engine.learnQuery(name, { docId, variables, source: 'page' }),
    import47: async ({ snapshot }) => {
      const current = await store.read('meta');
      const imported = importFriendWatch47(snapshot, { at: now(), ownerId: current.owner?.id });
      await store.transact(['meta', 'lists', 'events'], ({ meta, lists, events }) => {
        if (meta.owner && meta.owner.id !== imported.owner.id) throw new Error('That 4.7 download belongs to a different account.');
        meta.owner = meta.owner || imported.owner;
        for (const person of imported.people) if (!meta.people.some((entry) => entry.id === person.id)) meta.people.push(person);
        for (const [key, value] of Object.entries(imported.lists)) if (!lists[key]?.baseline) lists[key] = value;
        const known = new Set(events.items.map((item) => item.id));
        events.items = [...imported.events.filter((item) => !known.has(item.id)), ...events.items].sort((a, b) => a.at - b.at);
        meta.unseen = unseenCount(events);
      });
      return { people: imported.people.length, lists: Object.keys(imported.lists).length, events: imported.events.length, withLists: imported.withLists };
    },
    exportAll: async () => {
      const docs = {};
      for (const doc of ['meta', 'lists', 'events', 'dm', 'stories', 'profiles']) docs[doc] = await store.read(doc);
      docs.meta.queries = {};
      return { format: 'insta-toolbox-watch', version: 1, exportedAt: now(), docs };
    },
    clearAll: async ({ confirm }) => {
      if (confirm !== 'clear-watch') throw new Error('Clearing needs confirmation.');
      await store.clearAll();
      await updateBadge();
      return true;
    },
    prune: () => store.prune({ at: now() }),
    // For the "unlimited friends" pop-up: how often each friend would be read.
    estimateCycle: async ({ count }) => {
      const meta = await store.read('meta');
      const sizes = meta.people.map((person) => person.largestList || 300);
      while (sizes.length < (Number(count) || sizes.length)) sizes.push(300);
      return { hours: estimateFriendCycle(sizes, meta.settings) };
    },
    testSound: async () => { await playSound(); return true; },
    testNotification: async () => {
      if (!chrome.notifications?.create) throw new Error('Chrome notifications are not available.');
      await chrome.notifications.create('watch-test', {
        type: 'basic', iconUrl: 'icons/icon-128.png', title: TEST_NOTIFICATION.title, message: TEST_NOTIFICATION.body, priority: 0,
      });
      return true;
    },
    keptMedia: async ({ messageId }) => (await chrome.storage.local.get(mediaKey(String(messageId))))[mediaKey(String(messageId))] || null,
  };

  async function handleMessage(message, sender) {
    if (!message || typeof message !== 'object') return undefined;
    if (message.type === 'watch:learn-query') {
      // Only Instagram pages may teach query IDs, and only allowlisted ones.
      if (!String(sender?.url || '').startsWith(`${INSTAGRAM}/`)) return { ok: false };
      try { await commands.learnQuery(message); return { ok: true }; } catch { return { ok: false }; }
    }
    if (message.type === 'watch:command') {
      const command = commands[message.command];
      if (!command) return { ok: false, error: 'Unknown command.' };
      try {
        return { ok: true, value: await command(message.args || {}) };
      } catch (error) {
        return { ok: false, error: String(error?.message || error).slice(0, 300) };
      }
    }
    if (message.type === 'toolbox:open-tab') {
      const tab = await chrome.tabs.create({ url: message.url, active: message.active !== false, ...(sender?.tab?.id ? { openerTabId: sender.tab.id } : {}) });
      return { ok: true, tabId: tab.id };
    }
    if (message.type === 'toolbox:close-tab') {
      if (Number.isInteger(message.tabId)) await chrome.tabs.remove(message.tabId).catch(() => {});
      return { ok: true };
    }
    if (message.type === 'toolbox:open-dashboard') {
      await chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html${message.hash ? `#${message.hash}` : ''}`) });
      return { ok: true };
    }
    return undefined;
  }

  async function start() {
    await installHeaderRule();
    await reconcilePermissions().catch(() => {});
    const existing = await chrome.alarms.get(TICK_ALARM);
    if (!existing) await chrome.alarms.create(TICK_ALARM, { periodInMinutes: 1, delayInMinutes: 0.1 });
    await scheduleSummary();
    await updateBadge();
  }

  function attach() {
    chrome.runtime.onInstalled.addListener((details) => {
      void start();
      if (details?.reason === 'install') void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html#setup') });
    });
    chrome.runtime.onStartup.addListener(() => { void start(); });
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === TICK_ALARM) void tick();
      if (alarm.name === SUMMARY_ALARM) void dailySummary();
    });
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      const pending = handleMessage(message, sender);
      if (!pending) return false;
      pending.then(sendResponse, (error) => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    });
    chrome.notifications?.onClicked?.addListener((id) => {
      if (!id.startsWith('watch-')) return;
      if (id === 'watch-update') {
        void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html#settings') });
        chrome.notifications.clear(id);
        return;
      }
      void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html#feed') });
      chrome.notifications.clear(id);
      notifyTargets.delete(id);
    });
    chrome.permissions?.onRemoved?.addListener(() => { void reconcilePermissions(); });
    chrome.action?.onClicked?.addListener(() => { void chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') }); });
    void start();
  }

  return { engine, store, client, commands, handleMessage, tick, start, attach, updateBadge };
}
