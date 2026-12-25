// Watch dashboard page. Draws the snapshot from the background worker and
// sends commands back; the worker is the only writer. Pure logic lives in
// dashboard-model.js. Usernames and message text come from Instagram, so they
// only ever reach the page through textContent and createElement.
//
// The same page is the Insta Toolbox desktop app's Watch window. There a
// preload provides `instaToolboxDesktop` (kind 'desktop'), shaped like the
// parts of chrome.runtime and chrome.storage this page uses, and the app's
// main process answers the same commands. The app also has the Live Like Me
// section, DM Unsend and the Mutual Checker, whose commands only the app
// answers.

import * as M from './dashboard-model.js';

const desktopApi = globalThis.instaToolboxDesktop?.kind === 'desktop' ? globalThis.instaToolboxDesktop : null;
const chromeApi = desktopApi ?? globalThis.chrome;
const HOST = desktopApi ? 'desktop' : 'extension';
const hasWorker = Boolean(chromeApi?.runtime?.sendMessage);
// The platform comes with the first snapshot (desktop only).
const platform = () => String(state.snapshot?.hostInfo?.platform || '');
const words = () => M.hostText(HOST, platform());
const steps = () => M.wizardStepsFor(HOST, platform());
const REFRESH_MS = 30_000;
const DEBOUNCE_MS = 300;
const NOTICE_MS = 12_000;
const MAX_IMPORT_BYTES = 60 * 1024 * 1024;

const state = {
  snapshot: null,
  section: null,
  filter: 'all',
  feedQuery: '',
  keptQuery: '',
  showRequests: false,
  confirmRemove: null,
  wizard: { step: 0, draft: null, ctx: null },
  settingsCtx: null,
  signatures: {},
  live: null,
  liveCtx: null,
  unsend: null,
  mutual: null,
};

// --- DOM helpers ---

const byId = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (typeof value === 'boolean' && key in node) node[key] = value;
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

let uidCounter = 0;
const uid = (prefix) => `${prefix}-${++uidCounter}`;

// Rebuilds a container and puts focus back on the same control if it survives.
function rebuild(container, nodes) {
  const active = document.activeElement;
  const key = active && container.contains(active) ? active.dataset.key : null;
  container.replaceChildren(...nodes);
  if (key) [...container.querySelectorAll('[data-key]')].find((node) => node.dataset.key === key)?.focus();
}

function changed(name, value) {
  const signature = JSON.stringify(value);
  if (state.signatures[name] === signature) return false;
  state.signatures[name] = signature;
  return true;
}

function isoTime(at) {
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

function profileLink(username, key) {
  const name = M.cleanUsername(username);
  const href = M.profileUrl(name);
  if (!href) return el('span', {}, username ? `@${username}` : 'someone');
  return el('a', { class: 'profile', href, target: '_blank', rel: 'noopener noreferrer', dataset: key ? { key } : undefined }, `@${name}`);
}

function download(data, name) {
  downloadText(`${JSON.stringify(data, null, 2)}\n`, name, 'application/json');
}

function downloadText(text, name, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: name, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// --- The one live region: status line plus a short notice ---

const live = byId('live');
const statusText = byId('status-text');
const notice = byId('notice');
let noticeTimer = 0;

function setStatus(text, stateName) {
  if (statusText.textContent !== text) statusText.textContent = text;
  if (stateName) live.dataset.state = stateName;
}

function announce(text) {
  clearTimeout(noticeTimer);
  notice.textContent = '';
  if (!text) return;
  // A fresh text node after a tick, so the same words are read again.
  setTimeout(() => {
    notice.textContent = text;
    noticeTimer = setTimeout(() => { notice.textContent = ''; }, NOTICE_MS);
  }, 50);
}

// --- Messaging ---

async function send(command, args) {
  if (!hasWorker) return { ok: false, error: words().noExtension };
  try {
    const answer = await chromeApi.runtime.sendMessage({ type: 'watch:command', command, args });
    return answer && typeof answer === 'object' ? answer : { ok: false, error: M.TEXT.notConnected };
  } catch {
    return { ok: false, error: M.TEXT.notConnected };
  }
}

let refreshSeq = 0;
let refreshTimer = 0;

async function refresh() {
  const seq = ++refreshSeq;
  const [answer] = await Promise.all([send('snapshot'), refreshLive(), refreshTools()]);
  if (seq !== refreshSeq) return;
  if (!answer.ok || !answer.value?.meta) {
    setStatus(answer.error || M.TEXT.notConnected, 'needs-you');
    return;
  }
  state.snapshot = answer.value;
  render();
}

function scheduleRefresh(delay = DEBOUNCE_MS) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, delay);
}

// --- Permissions (each request runs inside the click or change handler) ---

function permissionGate(path, value) {
  const permissions = chromeApi?.permissions;
  const keep = (result) => Promise.resolve({ value: result, message: '' });
  if (!permissions?.request) return keep(value);
  const ask = (request, onGranted, onDenied) => permissions.request(request).then(
    (granted) => (granted ? onGranted : onDenied),
    () => onDenied,
  );
  const drop = (request) => { permissions.remove?.(request)?.catch?.(() => {}); };
  if (path === 'keep') {
    if (M.MEDIA_KEEP_MODES.includes(value)) {
      return ask({ origins: [...M.MEDIA_ORIGINS] }, { value, message: '' }, { value: 'text', message: M.TEXT.mediaDenied });
    }
    drop({ origins: [...M.MEDIA_ORIGINS] });
    return keep(value);
  }
  if (path === 'runWhenChromeClosed') {
    if (value === true) return ask({ permissions: ['background'] }, { value: true, message: '' }, { value: false, message: M.TEXT.backgroundDenied });
    drop({ permissions: ['background'] });
    return keep(false);
  }
  if (path === 'desktopMirror') {
    if (value === true) return ask({ permissions: ['nativeMessaging'] }, { value: true, message: '' }, { value: false, message: M.TEXT.desktopDenied });
    drop({ permissions: ['nativeMessaging'] });
    return keep(false);
  }
  return keep(value);
}

// --- Controls shared by the wizard and Settings ---
//
// A context binds controls to a value source: the wizard draft, or the saved
// settings. `sync()` copies values into the controls and runs the effects
// (show and hide, enable and disable) without touching a field being typed in.

function createCtx({ get, set }) {
  const ctx = { get, set, controls: [], effects: [] };
  ctx.sync = () => {
    for (const control of ctx.controls) syncControl(control, ctx.get(control.path));
    for (const effect of ctx.effects) effect();
  };
  ctx.when = (node, test) => { ctx.effects.push(() => { node.hidden = !test(); }); return node; };
  return ctx;
}

function syncControl(control, value) {
  const { input, kind } = control;
  if (kind === 'check') input.checked = value === true;
  else if (kind === 'radio') input.checked = String(value) === String(control.value);
  else if (document.activeElement !== input) input.value = value === null || value === undefined ? '' : String(value);
}

function hintNode(id, text) {
  return text ? el('span', { class: 'hint', id }, text) : null;
}

function checkField(ctx, path, label, hint) {
  const id = uid('field');
  const input = el('input', { type: 'checkbox', id, 'aria-describedby': hint ? `${id}-hint` : undefined });
  input.addEventListener('change', () => { ctx.set(path, input.checked); });
  ctx.controls.push({ path, input, kind: 'check' });
  return el('div', { class: 'field field-check' },
    el('label', { class: 'check-row', for: id }, input, el('span', { class: 'check-label' }, label)),
    hintNode(`${id}-hint`, hint));
}

function radioGroup(ctx, path, legend, options, { disabled = {} } = {}) {
  const name = uid('group');
  const fieldset = el('fieldset', { class: 'field-group' }, el('legend', {}, legend));
  for (const option of options) {
    const id = uid('field');
    const input = el('input', { type: 'radio', name, id, value: String(option.value), 'aria-describedby': option.hint ? `${id}-hint` : undefined });
    input.addEventListener('change', () => { if (input.checked) ctx.set(path, option.value); });
    ctx.controls.push({ path, input, kind: 'radio', value: option.value });
    const row = el('div', { class: 'field field-check' },
      el('label', { class: 'check-row', for: id }, input, el('span', { class: 'check-label' }, option.label)),
      hintNode(`${id}-hint`, option.hint));
    const rule = disabled[option.value];
    if (rule) {
      const reason = el('span', { class: 'hint', id: `${id}-why` });
      row.append(reason);
      ctx.effects.push(() => {
        const why = rule();
        input.disabled = Boolean(why) && !input.checked;
        row.classList.toggle('is-disabled', input.disabled);
        reason.textContent = why || '';
        reason.hidden = !why;
      });
    }
    fieldset.append(row);
  }
  return fieldset;
}

function selectField(ctx, path, label, options, hint) {
  const id = uid('field');
  const select = el('select', { class: 'input', id, 'aria-describedby': hint ? `${id}-hint` : undefined },
    options.map((option) => el('option', { value: String(option.value) }, option.label)));
  select.addEventListener('change', () => { ctx.set(path, Number(select.value)); });
  ctx.controls.push({ path, input: select, kind: 'value' });
  return el('div', { class: 'field' }, el('label', { class: 'field-label', for: id }, label), select, hintNode(`${id}-hint`, hint));
}

function numberField(ctx, path, label, { min, max, hint }) {
  const id = uid('field');
  const input = el('input', { class: 'input input-number', type: 'number', id, min, max, step: 1, inputmode: 'numeric', 'aria-describedby': hint ? `${id}-hint` : undefined });
  input.addEventListener('change', () => { ctx.set(path, input.value); });
  ctx.controls.push({ path, input, kind: 'value' });
  return el('div', { class: 'field' }, el('label', { class: 'field-label', for: id }, label), input, hintNode(`${id}-hint`, hint));
}

function noteNode(effect) {
  const node = el('p', { class: 'note' });
  return { node, effect: () => effect(node) };
}

function trackControls(ctx) {
  const threads = () => state.snapshot?.threads || [];
  const scope = radioGroup(ctx, 'dmScope', 'Which chats', M.DM_SCOPE_OPTIONS, {
    disabled: { chosen: () => (threads().length ? '' : M.TEXT.noThreads) },
  });
  const chooser = ctx.when(threadChooser(ctx), () => ctx.get('dmScope') === 'chosen' && threads().length > 0);
  const ready = noteNode((node) => {
    const isReady = M.dmTrackingReady(state.snapshot?.meta);
    node.textContent = isReady ? words().dmReady : words().dmNotReady;
    node.classList.toggle('note-warn', !isReady);
  });
  ctx.effects.push(ready.effect);
  const dms = ctx.when(el('div', { class: 'nested' }, scope, chooser, ready.node), () => ctx.get('track.dms') === true);
  // The chat choice sits right under "Unsent DMs", the option it belongs to.
  const fields = [];
  for (const option of M.TRACK_OPTIONS) {
    fields.push(checkField(ctx, `track.${option.key}`, option.label, option.hint));
    if (option.key === 'dms') fields.push(dms);
  }
  return [el('fieldset', { class: 'field-group' }, el('legend', {}, 'Watch for'), fields)];
}

function threadChooser(ctx) {
  const box = el('fieldset', { class: 'field-group' }, el('legend', {}, 'Chats to watch'));
  const list = el('div', { class: 'thread-list' });
  box.append(list);
  let signature = null;
  let inputs = [];
  ctx.effects.push(() => {
    const threads = state.snapshot?.threads || [];
    const next = JSON.stringify(threads.map((thread) => [thread.fbid, thread.isGroup, thread.users]));
    if (next !== signature) {
      signature = next;
      inputs = [];
      rebuild(list, threads.map((thread) => {
        const id = uid('field');
        const input = el('input', { type: 'checkbox', id, value: String(thread.fbid), dataset: { key: `thread:${thread.fbid}` } });
        input.addEventListener('change', () => {
          const chosen = new Set(ctx.get('dmChosen') || []);
          if (input.checked) chosen.add(String(thread.fbid));
          else chosen.delete(String(thread.fbid));
          ctx.set('dmChosen', [...chosen]);
        });
        inputs.push(input);
        return el('div', { class: 'field field-check' },
          el('label', { class: 'check-row', for: id }, input, el('span', { class: 'check-label' }, M.threadLabel(thread))));
      }));
    }
    const chosen = new Set((ctx.get('dmChosen') || []).map(String));
    for (const input of inputs) input.checked = chosen.has(input.value);
  });
  return box;
}

function keepControls(ctx) {
  return [radioGroup(ctx, 'keep', 'Keep a copy of what was unsent or deleted', M.keepOptionsFor(HOST))];
}

function alertControls(ctx) {
  const flags = M.alertOptionsFor(HOST, platform()).map((option) => {
    const field = checkField(ctx, `alerts.${option.key}`, option.label, option.hint);
    if (option.key === 'sound') {
      const test = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Play test sound');
      test.addEventListener('click', async () => {
        const answer = await send('testSound');
        if (!answer.ok) announce(answer.error);
      });
      field.append(el('div', { class: 'field-extra' }, test));
    }
    if (option.key === 'notification') {
      const test = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Send a test notification');
      test.addEventListener('click', async () => {
        test.disabled = true;
        const answer = await send('testNotification');
        test.disabled = false;
        announce(answer.ok ? M.TEXT.testNotificationSent : answer.error);
      });
      field.append(el('div', { class: 'field-extra' }, test));
    }
    return field;
  });
  const hour = ctx.when(
    selectField(ctx, 'alerts.summaryHour', 'Send the summary at', M.HOURS.map((value) => ({ value, label: M.hourLabel(value) }))),
    () => ctx.get('alerts.dailySummary') === true,
  );
  hour.classList.add('nested');
  return [el('fieldset', { class: 'field-group' }, el('legend', {}, 'Tell me with'), flags, hour)];
}

function retentionControls(ctx) {
  const days = ctx.when(numberField(ctx, 'customDays', 'Days to keep changes', {
    min: M.CUSTOM_DAYS.min,
    max: M.CUSTOM_DAYS.max,
    hint: `From ${M.CUSTOM_DAYS.min} to ${M.CUSTOM_DAYS.max}. The detailed log is kept for ${M.DEFAULT_LOG_DAYS} days, or fewer if you pick fewer.`,
  }), () => ctx.get('retentionChoice') === 'custom');
  days.classList.add('nested');
  return [radioGroup(ctx, 'retentionChoice', 'Keep changes', M.RETENTION_OPTIONS), days];
}

function cadenceControls(ctx) {
  const fixed = ctx.when(
    selectField(ctx, 'fixedMinutes', 'Check every', M.FIXED_MINUTES.map((value) => ({ value, label: M.minutesLabel(value) }))),
    () => ctx.get('cadence') === 'fixed',
  );
  fixed.classList.add('nested');
  const poll = selectField(ctx, 'dmPollMinutes', 'Check DMs every', M.DM_POLL_MINUTES.map((value) => ({ value, label: M.minutesLabel(value) })),
    'Watch reads the inbox at this pace, then reads only the chats that changed.');
  return [radioGroup(ctx, 'cadence', 'Lists and profiles', M.CADENCE_OPTIONS), fixed, poll];
}

// After Chrome closes (extension), or Start with Windows (desktop app). Both
// use the `runWhenChromeClosed` setting; the app turns it into its login item.
function backgroundControls(ctx) {
  const words = M.backgroundSetting(HOST, platform());
  return [checkField(ctx, 'runWhenChromeClosed', words.label, words.hint)];
}

// --- People picker and limit, used in the wizard and People ---

function createLimitControls() {
  const text = el('p', { class: 'muted limit-text' });
  const button = el('button', { type: 'button', class: 'btn' });
  button.addEventListener('click', async () => {
    const info = M.limitInfo(state.snapshot?.meta);
    if (!info.uncapped) { openUncap(button); return; }
    const answer = await send('updateSettings', { patch: { uncapped: false } });
    announce(answer.ok ? `The limit is back at ${info.limit}. People already watched stay watched.` : answer.error);
    await refresh();
  });
  const update = () => {
    const info = M.limitInfo(state.snapshot?.meta);
    text.textContent = info.text;
    button.textContent = info.uncapped ? `Limit to ${info.limit} again` : `Watch more than ${info.limit} people`;
  };
  return { root: el('div', { class: 'limit' }, text, button), update };
}

function createPicker() {
  const id = uid('picker');
  const input = el('input', { type: 'search', class: 'input', id, autocomplete: 'off', spellcheck: 'false', 'aria-describedby': `${id}-hint` });
  const label = el('label', { class: 'field-label', for: id }, 'Search your followers and following');
  const hint = el('p', { class: 'hint', id: `${id}-hint` });
  const error = el('p', { class: 'error-text', hidden: true });
  const results = el('ul', { class: 'picker-results' });
  const searchField = el('div', { class: 'field' }, label, input);
  input.addEventListener('input', () => update(true));

  async function add(entry, button) {
    button.disabled = true;
    const answer = await send('addPerson', { id: entry.id, username: entry.username });
    if (!answer.ok) {
      error.textContent = answer.error;
      error.hidden = false;
      announce(answer.error);
      button.disabled = false;
      return;
    }
    error.hidden = true;
    announce(`Now watching @${M.cleanUsername(entry.username)}.`);
    input.focus();
    await refresh();
  }

  function update(force = false) {
    const snap = state.snapshot;
    if (!snap) return;
    const directory = snap.directory || [];
    const watched = [snap.meta.owner?.id, ...snap.meta.people.map((person) => person.id)].filter(Boolean);
    const info = M.limitInfo(snap.meta);
    searchField.hidden = directory.length === 0;
    if (!directory.length) {
      hint.textContent = M.TEXT.directoryEmpty;
      results.replaceChildren();
      return;
    }
    const typed = input.value.trim().length > 0;
    const matches = M.searchDirectory(directory, input.value, { exclude: watched, limit: typed ? 20 : 5 });
    let words = `${M.plural(directory.length, 'account')} to pick from.`;
    if (!matches.length) words += ' No match.';
    else if (!typed) words += ' Type a name to find someone.';
    hint.textContent = info.full ? `You are watching ${info.count} of ${info.limit} people. Lift the limit to add more.` : words;
    const fresh = changed(`picker:${id}`, [input.value, info.full, matches.map((entry) => entry.id)]);
    if (!force && !fresh) return;
    rebuild(results, matches.map((entry) => {
      const name = M.cleanUsername(entry.username);
      const button = el('button', {
        type: 'button', class: 'btn btn-small', disabled: info.full, dataset: { key: `add:${entry.id}` },
        'aria-label': `Add @${name}`,
      }, 'Add');
      button.addEventListener('click', () => add(entry, button));
      return el('li', { class: 'picker-row' },
        el('div', { class: 'picker-who' }, profileLink(name, `addlink:${entry.id}`), el('span', { class: 'muted small' }, M.relationText(entry))),
        button);
    }));
  }

  return { root: el('div', { class: 'picker' }, searchField, hint, error, results), update };
}

function removeControls(person, onDone) {
  const name = M.cleanUsername(person.username);
  if (state.confirmRemove !== person.id) {
    return el('div', { class: 'card-actions' }, el('button', {
      type: 'button', class: 'btn btn-quiet', dataset: { key: `remove:${person.id}` }, 'aria-label': `Remove @${name}`,
      onclick: () => { state.confirmRemove = person.id; onDone(`confirm:${person.id}`); },
    }, 'Remove'));
  }
  return el('div', { class: 'card-actions confirm' },
    el('p', { class: 'small' }, `Stop watching @${name}? Their saved lists are deleted.`),
    el('div', { class: 'button-row' },
      el('button', {
        type: 'button', class: 'btn danger', dataset: { key: `confirm:${person.id}` },
        onclick: async (event) => {
          event.currentTarget.disabled = true;
          const answer = await send('removePerson', { id: person.id });
          state.confirmRemove = null;
          announce(answer.ok ? `Stopped watching @${name}.` : answer.error);
          await refresh();
          onDone(null);
        },
      }, 'Remove'),
      el('button', {
        type: 'button', class: 'btn', dataset: { key: `cancel:${person.id}` },
        onclick: () => { state.confirmRemove = null; onDone(`remove:${person.id}`); },
      }, 'Cancel')));
}

// --- Unlimited friends pop-up ---

const uncapDialog = byId('uncap-dialog');
const uncapTitle = byId('uncap-title');
const uncapText = byId('uncap-text');
const uncapConfirm = byId('uncap-confirm');
let uncapOpener = null;

async function openUncap(opener) {
  const meta = state.snapshot?.meta;
  if (!meta || uncapDialog.open) return;
  uncapOpener = opener;
  const limit = meta.settings.friendLimit || 10;
  const count = M.uncapEstimateCount(meta.people.length, limit);
  uncapTitle.textContent = `Watch more than ${limit} people?`;
  uncapText.textContent = 'Working out how often each friend would be read.';
  uncapConfirm.disabled = true;
  uncapDialog.showModal();
  const answer = await send('estimateCycle', { count });
  uncapText.textContent = M.uncapMessage(count, answer.ok ? answer.value?.hours : null);
  uncapConfirm.disabled = false;
}

uncapConfirm.addEventListener('click', async () => {
  uncapConfirm.disabled = true;
  const answer = await send('updateSettings', { patch: { uncapped: true } });
  uncapDialog.close();
  announce(answer.ok ? 'The limit is lifted.' : answer.error);
  await refresh();
});
byId('uncap-cancel').addEventListener('click', () => uncapDialog.close());
uncapDialog.addEventListener('close', () => {
  if (uncapOpener?.isConnected) uncapOpener.focus();
  uncapOpener = null;
});

// --- Import from 4.7 (wizard and Settings) ---

function createImportControl() {
  const id = uid('import');
  const input = el('input', { type: 'file', class: 'input-file', id, accept: '.json,application/json', 'aria-describedby': `${id}-hint` });
  const result = el('p', { class: 'result', hidden: true });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const show = (text, ok) => {
      result.textContent = text;
      result.className = ok ? 'result' : 'error-text';
      result.hidden = false;
      announce(text);
    };
    try {
      if (file.size > MAX_IMPORT_BYTES) throw new Error('That file is too large to import.');
      const snapshot = M.parseJsonFile(await file.text());
      const answer = await send('import47', { snapshot });
      if (!answer.ok) throw new Error(answer.error);
      show(M.importSummary(answer.value), true);
      await refresh();
    } catch (error) {
      show(String(error?.message || error), false);
    } finally {
      input.value = '';
    }
  });
  return el('div', { class: 'field' },
    el('label', { class: 'field-label', for: id }, 'Friend Watch 4.7 download'),
    el('span', { class: 'hint', id: `${id}-hint` }, M.TEXT.importHint),
    input,
    result);
}

async function exportAll(button) {
  button.disabled = true;
  const answer = await send('exportAll');
  button.disabled = false;
  if (!answer.ok) { announce(answer.error); return; }
  download(answer.value, M.exportFileName('all'));
  announce(words().exportSaved);
}

// --- Header and tabs ---

const tabs = Object.fromEntries(M.SECTIONS.map((section) => [section, byId(`tab-${section}`)]));
const panels = Object.fromEntries(M.SECTIONS.map((section) => [section, byId(`panel-${section}`)]));
const unseenBadge = byId('unseen');
const checkNowButton = byId('check-now');

function go(section) {
  if (location.hash !== `#${section}`) location.hash = section;
  else render();
}

for (const section of M.SECTIONS) tabs[section].addEventListener('click', () => go(section));
// Live Like Me, DM Unsend, the Mutual Checker and the Instagram tab are in
// the desktop app only.
for (const section of M.DESKTOP_SECTIONS) tabs[section].hidden = HOST !== 'desktop';
// The app asks for a section (Instagram from the tray, a profile link).
desktopApi?.onShowSection?.((section) => { if (M.SECTIONS.includes(section)) go(section); });

byId('tabs').addEventListener('keydown', (event) => {
  const visible = M.SECTIONS.map((section) => tabs[section]).filter((tab) => !tab.hidden);
  const index = visible.indexOf(document.activeElement);
  if (index < 0) return;
  const targets = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: visible.length - 1 };
  if (!(event.key in targets)) return;
  event.preventDefault();
  const next = visible[(targets[event.key] + visible.length) % visible.length];
  next.focus();
  go(next.dataset.section);
});

checkNowButton.addEventListener('click', async () => {
  if (state.snapshot && !state.snapshot.meta.setupDone) {
    announce('Checks start when you finish setup.');
    return;
  }
  checkNowButton.disabled = true;
  const answer = await send('checkNow');
  if (!answer.ok) announce(answer.error);
  setTimeout(() => { checkNowButton.disabled = false; }, 3000);
  scheduleRefresh(DEBOUNCE_MS);
});

const updateRestart = byId('update-restart');
updateRestart.addEventListener('click', async () => {
  updateRestart.disabled = true;
  announce('Restarting to install the update.');
  const answer = await send('installUpdate');
  if (!answer.ok) {
    announce(answer.error);
    updateRestart.disabled = false;
  }
});

function renderUpdate(snap) {
  const banner = M.updateBanner(snap.update, HOST);
  byId('update').hidden = !banner.show;
  if (!banner.show) return;
  byId('update-title').textContent = banner.title;
  // Extension: how to update by hand. Desktop: restart, or a GitHub link.
  byId('update-steps').hidden = banner.mode !== 'steps';
  byId('update-actions').hidden = banner.mode === 'steps';
  updateRestart.hidden = banner.mode !== 'restart';
  const link = byId('update-link');
  link.hidden = banner.mode !== 'link';
  if (banner.href) {
    byId('update-download').href = banner.href;
    link.href = banner.href;
  }
}

function renderHeader(snap) {
  renderUpdate(snap);
  // Setup is one focused flow: no section tabs and no Check now until it is done.
  document.body.classList.toggle('is-setup', !snap.meta.setupDone);
  setStatus(snap.statusText || '', snap.meta.status?.state || 'setting-up');
  const unseen = Number(snap.meta.unseen) || 0;
  unseenBadge.hidden = unseen === 0;
  unseenBadge.textContent = '';
  if (unseen) unseenBadge.append(String(unseen), el('span', { class: 'visually-hidden' }, ' new'));
  document.title = unseen ? `(${unseen}) Watch · Insta Toolbox` : 'Watch · Insta Toolbox';
}

// On narrow screens the tab strip scrolls sideways; keep the selected tab in it.
function revealTab(tab) {
  const strip = tab.parentElement;
  const box = strip.getBoundingClientRect();
  const rect = tab.getBoundingClientRect();
  if (rect.left < box.left) strip.scrollLeft -= box.left - rect.left + 8;
  else if (rect.right > box.right) strip.scrollLeft += rect.right - box.right + 8;
}

function showSection(section, snap) {
  tabs.setup.hidden = snap.meta.setupDone && section !== 'setup';
  for (const name of M.SECTIONS) {
    const selected = name === section;
    panels[name].hidden = !selected;
    tabs[name].setAttribute('aria-selected', String(selected));
    tabs[name].tabIndex = selected ? 0 : -1;
  }
  revealTab(tabs[section]);
}

function focusSectionHeading(section) {
  panels[section].querySelector('.panel-title')?.focus();
}

// --- Feed ---

const feedList = byId('feed-list');
const feedFilters = byId('feed-filters');
const markSeenButton = byId('mark-seen');

for (const filter of M.FEED_FILTERS) {
  feedFilters.append(el('button', {
    type: 'button', class: 'pill', 'aria-pressed': String(filter.id === state.filter), dataset: { filter: filter.id },
    onclick: () => {
      state.filter = filter.id;
      for (const button of feedFilters.children) button.setAttribute('aria-pressed', String(button.dataset.filter === filter.id));
      render();
    },
  }, filter.label));
}

byId('feed-search').addEventListener('input', (event) => {
  state.feedQuery = event.currentTarget.value;
  render();
});

markSeenButton.addEventListener('click', async () => {
  markSeenButton.disabled = true;
  const answer = await send('markSeen', {});
  announce(answer.ok ? 'All changes marked as seen.' : answer.error);
  await refresh();
});

let tipCounter = 0;

// One drawn icon per kind of change (24px grid, 1.75 stroke).
const ICON_PATHS = {
  added: ['M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6', 'M19 8v6', 'M16 11h6'],
  removed: ['M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6', 'M16 11h6'],
  maybe: ['M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6', 'M16.5 9.5a2.5 2.5 0 1 1 3.2 2.4c-.5.2-.7.6-.7 1.1v.5', 'M19 16.5v.01'],
  back: ['M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6', 'M16 11.5l2 2 4-4'],
  gone: ['M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6', 'M16.5 8.5l5 5', 'M21.5 8.5l-5 5'],
  renamed: ['M4 20h4L18.5 9.5a2.8 2.8 0 0 0-4-4L4 16v4Z', 'M13.5 6.5l4 4'],
  unsent: ['M4 5.5h16v10.5H9.5L4 20V5.5Z', 'M3 3l18 18'],
  story: ['M12 4a8 8 0 1 1 0 16a8 8 0 1 1 0-16Z', 'M9 12h6'],
  posts: ['M4.5 4.5h6v6h-6z', 'M13.5 4.5h6v6h-6z', 'M4.5 13.5h6v6h-6z', 'M14 16.5h5'],
};
const SVG_NS = 'http://www.w3.org/2000/svg';
function eventIcon(kind) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'event-icon-svg');
  for (const d of ICON_PATHS[kind] || ICON_PATHS.added) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return el('span', { class: 'event-icon', dataset: { kind } }, svg);
}

function eventTextNode(event, unseen) {
  const node = el('p', { class: 'event-text' });
  if (unseen) node.append(el('span', { class: 'visually-hidden' }, 'New: '));
  for (const part of M.splitMentions(M.eventDisplayText(event))) {
    node.append(part.username ? profileLink(part.username, `link:${event.id}:${part.username}`) : document.createTextNode(part.text));
  }
  return node;
}

function eventRow(event, { withDate = false } = {}) {
  const unseen = event.seen === false;
  const row = el('li', { class: `event${unseen ? ' is-unseen' : ''}${event.status === 'maybe' ? ' is-maybe' : ''}` });
  const body = el('div', { class: 'event-body' });
  row.append(eventIcon(M.eventKind(event)), body);
  body.append(eventTextNode(event, unseen));
  const meta = el('div', { class: 'event-meta' },
    el('time', { datetime: isoTime(event.at) }, withDate ? M.formatWhen(event.at) : M.formatTime(event.at)));
  if (event.status === 'maybe') {
    const tipId = `maybe-tip-${++tipCounter}`;
    meta.append(
      el('span', { class: 'maybe-wrap', tabindex: '0', 'aria-describedby': tipId, dataset: { key: `maybe:${event.id}` } },
        el('span', { class: 'chip chip-maybe' }, 'maybe')),
      el('span', { class: 'tip', id: tipId }, M.TEXT.maybeTip),
    );
  }
  if (event.imported) meta.append(el('span', { class: 'chip' }, 'From 4.7'));
  body.append(meta);
  const kept = M.keptText(event);
  if (kept !== null) body.append(el('blockquote', { class: 'kept-text' }, kept));
  if (event.type === 'dm' && event.message?.hasMedia) body.append(keptMediaFigure(event.message.id));
  return row;
}

// A saved preview or copy of an unsent photo or video, loaded on demand.
const keptMediaCache = new Map();
function keptMediaFigure(messageId) {
  const figure = el('figure', { class: 'kept-media' }, el('figcaption', {}, 'Looking for a saved copy…'));
  const fill = (media) => {
    if (!media?.dataUrl || !/^data:(image|video)\//.test(media.dataUrl)) {
      figure.replaceChildren(el('figcaption', {}, 'No copy was saved (it was unsent before Watch could save it, or copies are off).'));
      return;
    }
    const isVideo = media.dataUrl.startsWith('data:video/');
    const node = document.createElement(isVideo ? 'video' : 'img');
    node.src = media.dataUrl;
    if (isVideo) node.controls = true; else node.alt = 'Saved copy of the unsent photo';
    figure.replaceChildren(node, el('figcaption', {}, 'Saved copy'));
  };
  if (keptMediaCache.has(messageId)) fill(keptMediaCache.get(messageId));
  else {
    void send('keptMedia', { messageId }).then((answer) => {
      const media = answer.ok ? answer.value : null;
      keptMediaCache.set(messageId, media);
      fill(media);
    });
  }
  return figure;
}

function renderFeed(snap) {
  markSeenButton.disabled = !(Number(snap.meta.unseen) > 0);
  const events = M.filterEvents(snap.events, state.filter, state.feedQuery);
  const older = byId('feed-older');
  older.hidden = !(snap.totalEvents > (snap.events || []).length);
  older.textContent = M.TEXT.feedOlder;
  const signature = [state.filter, state.feedQuery, M.dayKey(Date.now()), events.map((event) => [event.id, event.status, event.seen, event.text])];
  if (!changed('feed', signature)) return;
  if (!events.length) {
    const anyEvents = M.feedEvents(snap.events).length > 0;
    const words = !anyEvents ? M.TEXT.feedEmpty : (state.feedQuery.trim() ? M.TEXT.feedNoMatch : M.TEXT.feedFilterEmpty);
    rebuild(feedList, [el('p', { class: 'empty' }, words)]);
    return;
  }
  rebuild(feedList, M.groupByDay(events).map((group) => {
    const headingId = `day-${group.key}`;
    return el('section', { class: 'day', 'aria-labelledby': headingId },
      el('h3', { class: 'day-title', id: headingId }, group.label),
      el('ul', { class: 'events' }, group.events.map((event) => eventRow(event))));
  }));
}

// --- People ---

const peopleCards = byId('people-cards');
const peopleLimit = createLimitControls();
const peoplePicker = createPicker();
byId('people-limit').append(peopleLimit.root);
byId('people-picker').append(peoplePicker.root);

function focusKey(container, key) {
  if (!key) return;
  [...container.querySelectorAll('[data-key]')].find((node) => node.dataset.key === key)?.focus();
}

function personCard(person) {
  const summary = M.personSummary(person);
  const card = el('li', { class: 'card person' },
    el('h3', { class: 'card-title' }, profileLink(person.username, `person:${person.id}`), person.isOwner ? el('span', { class: 'chip' }, 'You') : null),
    el('p', { class: 'counts' }, summary.countsText),
    summary.readText ? el('p', { class: 'muted small' }, summary.readText) : null,
    summary.progressText ? el('p', { class: 'muted small' }, summary.progressText) : null,
    summary.partialNote ? el('p', { class: 'muted small' }, summary.partialNote) : null,
    summary.errorText ? el('p', { class: 'error-text small' }, summary.errorText) : null,
    summary.unavailableText ? el('p', { class: 'warn-text small' }, summary.unavailableText) : null);
  if (!person.isOwner) {
    card.append(removeControls(person, (key) => {
      state.signatures.people = null;
      renderPeople(state.snapshot);
      if (key) focusKey(peopleCards, key);
      else focusSectionHeading('people');
    }));
  }
  return card;
}

function renderPeople(snap) {
  peopleLimit.update();
  peoplePicker.update();
  const people = snap.people || [];
  const signature = [Math.floor(Date.now() / 60_000), state.confirmRemove, people];
  if (changed('people', signature)) {
    rebuild(peopleCards, people.length
      ? people.map(personCard)
      : [el('li', { class: 'empty' }, M.TEXT.noPeople)]);
  }
  renderFollowBack(snap);
  const rows = M.unavailableRows(snap.meta.unavailable);
  byId('unavailable-block').hidden = rows.length === 0;
  if (changed('unavailable', [Math.floor(Date.now() / 60_000), rows])) {
    rebuild(byId('unavailable-list'), rows.map((row) => el('li', { class: 'plain-row' },
      row.username ? profileLink(row.username, `gone:${row.id}`) : el('span', {}, 'An account'),
      el('span', { class: 'muted small' }, row.text))));
  }
}

// The two follow-back lists. The <details> stay put so an open one stays
// open; only their rows and counts are redrawn.
function renderFollowBack(snap) {
  const result = M.followBack(snap.people, snap.directory);
  // In the app the Mutual Checker tab has these lists.
  byId('follow-back-block').hidden = !result || HOST === 'desktop';
  if (byId('follow-back-block').hidden) return;
  const ids = (rows) => rows.map((entry) => entry.id).join(',');
  if (!changed('followBack', [result.mutual, result.hiddenText, ids(result.notFollowingBack), ids(result.notFollowedBack)])) return;
  byId('follow-back-note').textContent = [M.TEXT.followBackNote, result.mutualText, result.hiddenText].filter(Boolean).join(' ');
  const fill = (name, rows, empty) => {
    byId(`follow-back-${name}-count`).textContent = rows.length.toLocaleString();
    rebuild(byId(`follow-back-${name}-list`), rows.length
      ? rows.map((entry) => el('li', { class: 'plain-row' }, profileLink(entry.username, `back-${name}:${entry.id}`)))
      : [el('li', { class: 'muted small fold-empty' }, empty)]);
  };
  fill('not', result.notFollowingBack, 'Everyone you follow follows you back.');
  fill('you', result.notFollowedBack, 'You follow everyone who follows you.');
}

// --- Kept ---

const keptList = byId('kept-list');
byId('kept-note').textContent = M.TEXT.keptNote;
byId('kept-search').addEventListener('input', (event) => {
  state.keptQuery = event.currentTarget.value;
  render();
});

function renderKept(snap) {
  const events = M.keptEvents(snap.events, state.keptQuery);
  const signature = [state.keptQuery, M.dayKey(Date.now()), events.map((event) => [event.id, event.seen, event.text])];
  if (!changed('kept', signature)) return;
  if (!events.length) {
    rebuild(keptList, [el('li', { class: 'empty' }, state.keptQuery.trim() ? M.TEXT.keptNoMatch : M.TEXT.keptEmpty)]);
    return;
  }
  rebuild(keptList, events.map((event) => eventRow(event, { withDate: true })));
}

// --- Log ---

const logList = byId('log-list');
byId('log-requests').addEventListener('change', (event) => {
  state.showRequests = event.currentTarget.checked;
  render();
});
byId('log-export').addEventListener('click', () => {
  if (!state.snapshot) return;
  download(M.logExport(state.snapshot), M.exportFileName('log'));
  announce(words().logSaved);
});

function renderLog(snap) {
  const rows = M.logRows(snap, { showRequests: state.showRequests });
  const signature = [state.showRequests, M.dayKey(Date.now()), rows.length, rows[0]?.at, rows[0]?.name];
  if (!changed('log', signature)) return;
  if (!rows.length) {
    rebuild(logList, [el('li', { class: 'empty' }, M.TEXT.logEmpty)]);
    return;
  }
  rebuild(logList, rows.map((row) => el('li', { class: `log-row log-${row.kind}${row.ok ? '' : ' is-failed'}` },
    el('time', { class: 'log-time', datetime: isoTime(row.at) }, M.formatWhen(row.at)),
    el('span', { class: 'log-name' }, row.name),
    row.kind === 'job' ? el('span', { class: 'log-outcome' }, [row.outcomeText, row.duration].filter(Boolean).join(' · ')) : null,
    row.kind === 'request' ? el('span', { class: 'log-detail' }, row.detail) : null)));
}

// --- Settings ---

const settingsBody = byId('settings-body');
let settingsLimit = null;

function settingsGet(path) {
  const settings = state.snapshot?.meta?.settings || {};
  if (path === 'retentionChoice') return M.retentionChoice(settings.retention);
  if (path === 'customDays') return Number.isInteger(settings.retention?.feedDays) ? settings.retention.feedDays : '';
  return M.getPath(settings, path);
}

async function settingsSet(path, value) {
  const gated = await permissionGate(path, value);
  const meta = state.snapshot?.meta;
  if (!meta) return;
  const patch = M.settingPatch(path, gated.value, meta.settings);
  if (!patch) {
    announce(M.settingError(path));
    state.settingsCtx.sync();
    return;
  }
  meta.settings = M.mergeSettings(meta.settings, patch);
  state.settingsCtx.sync();
  const answer = await send('updateSettings', { patch });
  announce(answer.ok ? (gated.message || 'Saved.') : answer.error);
  await refresh();
}

function settingsBlock(title, ...children) {
  const id = uid('settings');
  return el('section', { class: 'settings-block', 'aria-labelledby': id }, el('h3', { id }, title), children);
}

function buildSettings() {
  const ctx = createCtx({ get: settingsGet, set: settingsSet });
  state.settingsCtx = ctx;
  settingsLimit = createLimitControls();

  const exportButton = el('button', { type: 'button', class: 'btn' }, 'Export all Watch data');
  exportButton.addEventListener('click', () => exportAll(exportButton));

  const clearId = uid('clear');
  const clearInput = el('input', { class: 'input', id: clearId, autocomplete: 'off', spellcheck: 'false', 'aria-describedby': `${clearId}-hint` });
  const clearButton = el('button', { type: 'button', class: 'btn danger', disabled: true }, 'Clear all Watch data');
  clearInput.addEventListener('input', () => { clearButton.disabled = !M.clearConfirmed(clearInput.value); });
  clearButton.addEventListener('click', async () => {
    if (!M.clearConfirmed(clearInput.value)) return;
    clearButton.disabled = true;
    const answer = await send('clearAll', { confirm: 'clear-watch' });
    if (!answer.ok) { announce(answer.error); clearButton.disabled = false; return; }
    clearInput.value = '';
    state.wizard = { step: 0, draft: null, ctx: null };
    state.signatures = {};
    announce('All Watch data is cleared.');
    await refresh();
    go('setup');
  });

  // The desktop mirror is how the extension reaches the app; the app has none.
  const desktop = HOST === 'desktop' ? null
    : settingsBlock('Desktop app', checkField(ctx, 'desktopMirror', 'Send changes to the Insta Toolbox desktop app', M.TEXT.desktopNeedsApp));
  const updateWords = M.updateSetting(HOST, platform());
  const updates = checkField(ctx, 'updateCheck', updateWords.label, updateWords.hint);
  const perHour = numberField(ctx, 'requestsPerHour', 'Most requests per hour', {
    min: M.REQUESTS_PER_HOUR.min,
    max: M.REQUESTS_PER_HOUR.max,
    hint: `From ${M.REQUESTS_PER_HOUR.min} to ${M.REQUESTS_PER_HOUR.max}; 240 to start. Fewer requests means slower checks and less chance Instagram asks Watch to slow down.`,
  });

  settingsBody.replaceChildren(...[
    settingsBlock('What to watch', trackControls(ctx)),
    settingsBlock('What to keep', keepControls(ctx)),
    settingsBlock('Alerts', alertControls(ctx)),
    settingsBlock('How long to keep changes', retentionControls(ctx)),
    settingsBlock('How often to check', cadenceControls(ctx)),
    settingsBlock('People', settingsLimit.root),
    settingsBlock('Requests to Instagram', perHour),
    settingsBlock(M.backgroundSetting(HOST, platform()).title, backgroundControls(ctx)),
    desktop,
    settingsBlock('Updates', updates),
    settingsBlock('Your data',
      el('div', { class: 'field' }, exportButton, el('span', { class: 'hint' }, 'A JSON file with every change, list and setting.')),
      createImportControl()),
    settingsBlock('Setup', el('button', {
      type: 'button', class: 'btn',
      onclick: () => { state.wizard = { step: 0, draft: null, ctx: null }; go('setup'); },
    }, 'Run setup again')),
    settingsBlock('Clear all Watch data',
      el('p', { class: 'muted', id: `${clearId}-hint` }, M.TEXT.clearHint),
      el('div', { class: 'field' }, el('label', { class: 'field-label', for: clearId }, 'Type clear to confirm'), clearInput),
      clearButton),
  ].filter(Boolean));
}

function renderSettings() {
  if (!state.settingsCtx) buildSettings();
  state.settingsCtx.sync();
  settingsLimit.update();
}

// --- Live Like Me (desktop app only) ---
//
// The app's main process runs the routine (desktop/live-like-me.mjs); this
// section shows it and sends its commands, named live*, which only the app
// answers. Problems from the planner block Start and show next to the
// controls they are about.

const LIVE_TICK_MS = 1_000;
const liveEls = {
  intro: byId('live-intro'),
  status: byId('live-status'),
  statusText: byId('live-status-text'),
  primary: byId('live-primary'),
  secondary: byId('live-secondary'),
  countdown: byId('live-countdown'),
  problems: byId('live-problems'),
  meters: byId('live-meters'),
  summary: byId('live-summary'),
  dryRun: byId('live-dry-run'),
  window: byId('live-window'),
  body: byId('live-body'),
};
const LIVE_DONE = Object.freeze({
  Start: 'Live Like Me started.',
  Resume: 'Live Like Me resumed.',
  Stop: 'Live Like Me stopped. The log stays.',
});

function liveCommand(name, args) {
  return send(`live${name}`, args);
}

async function refreshLive() {
  if (HOST !== 'desktop') return;
  const answer = await liveCommand('Snapshot');
  state.live = answer.ok && answer.value ? answer.value : { available: false };
}

function liveGet(path) {
  return M.getPath(state.live?.settings || {}, path);
}

async function liveSet(path, value, message = 'Saved.') {
  const live = state.live;
  if (!live?.settings) return false;
  const patch = M.liveSettingPatch(path, value);
  if (!patch) {
    announce(M.liveSettingError(path));
    state.liveCtx?.sync();
    return false;
  }
  state.live = { ...live, settings: M.mergeLiveSettings(live.settings, patch) };
  renderLive();
  const answer = await liveCommand('UpdateSettings', { patch });
  if (answer.ok && answer.value?.available) state.live = answer.value;
  announce(answer.ok ? message : answer.error);
  renderLive();
  return answer.ok;
}

async function liveRun(command, button) {
  button.disabled = true;
  const dry = state.live?.settings?.dryRun === true;
  const answer = await liveCommand(command);
  if (answer.ok && answer.value?.available) state.live = answer.value;
  const done = command === 'Start' && dry ? 'Dry run started. Nothing is clicked.' : LIVE_DONE[command];
  announce(answer.ok ? done : answer.error);
  renderLive();
}

liveEls.primary.addEventListener('click', () => {
  void liveRun(M.liveControls(state.live).primary.command, liveEls.primary);
});
liveEls.secondary.addEventListener('click', () => {
  const secondary = M.liveControls(state.live).secondary;
  if (secondary) void liveRun(secondary.command, liveEls.secondary);
});
liveEls.window.addEventListener('click', async () => {
  const answer = await liveCommand('ShowWindow');
  if (!answer.ok) announce(answer.error);
});

function liveNumber(ctx, path, label, { min, max, step = 1, hint = '' } = {}) {
  const id = uid('live');
  const input = el('input', {
    class: 'input input-number', type: 'number', id, min, max, step,
    inputmode: step < 1 ? 'decimal' : 'numeric', 'aria-describedby': `${id}-hint`,
  });
  input.addEventListener('change', () => { ctx.set(path, input.value); });
  ctx.controls.push({ path, input, kind: 'value' });
  const labelNode = el('label', { class: 'field-label', for: id }, label);
  const hintNode = el('span', { class: 'hint', id: `${id}-hint` }, hint);
  return { root: el('div', { class: 'field' }, labelNode, input, hintNode), input, label: labelNode, hint: hintNode };
}

// Problems from the planner that belong to one block, shown in it.
function liveProblemNode(ctx, block) {
  const node = el('p', { class: 'error-text small live-block-problem', hidden: true });
  ctx.effects.push(() => {
    const problems = M.liveProblems(state.live, block);
    node.textContent = problems.join(' ');
    node.hidden = problems.length === 0;
  });
  return node;
}

// A list of usernames with add and remove (Sources, Don't unfollow).
function liveTagField(path, { label, hint, listLabel, empty, rows }) {
  const id = uid('tags');
  const input = el('input', {
    class: 'input', id, autocomplete: 'off', spellcheck: 'false', placeholder: 'username', 'aria-describedby': `${id}-hint`,
  });
  const add = el('button', { type: 'button', class: 'btn' }, 'Add');
  const error = el('p', { class: 'error-text small', hidden: true });
  const list = el('ul', { class: 'tags', 'aria-label': listLabel });
  async function submit() {
    const { names, invalid } = M.parseUsernames(input.value);
    error.textContent = invalid.length ? `Not a username: ${invalid.join(', ')}` : '';
    error.hidden = invalid.length === 0;
    if (!names.length) {
      if (invalid.length) announce(error.textContent);
      return;
    }
    const current = liveGet(path) || [];
    const fresh = names.filter((name) => !current.includes(name));
    if (!fresh.length) {
      announce(names.length === 1 ? `@${names[0]} is already on the list.` : 'They are already on the list.');
      input.value = invalid.join(' ');
      return;
    }
    add.disabled = true;
    const saved = await liveSet(path, [...current, ...fresh], `Added ${fresh.map((name) => `@${name}`).join(', ')}.`);
    add.disabled = false;
    if (saved) input.value = invalid.join(' ');
    input.focus();
  }
  async function remove(name) {
    await liveSet(path, (liveGet(path) || []).filter((entry) => entry !== name), `Removed @${name}.`);
    input.focus();
  }
  add.addEventListener('click', () => { void submit(); });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void submit();
  });
  const draw = () => {
    const items = rows();
    if (!changed(`live-tags:${path}`, items)) return;
    rebuild(list, items.length ? items.map((item) => el('li', { class: 'tag' },
      el('div', { class: 'tag-who' },
        profileLink(item.username, `${path}:link:${item.username}`),
        item.note ? el('span', { class: 'muted small' }, item.note) : null),
      el('button', {
        type: 'button', class: 'btn btn-quiet btn-small', 'aria-label': `Remove @${item.username}`,
        dataset: { key: `${path}:remove:${item.username}` }, onclick: () => { void remove(item.username); },
      }, 'Remove'))) : [el('li', { class: 'tags-empty muted small' }, empty)]);
  };
  const root = el('div', { class: 'field' },
    el('label', { class: 'field-label', for: id }, label),
    el('div', { class: 'tag-add' }, input, add),
    el('span', { class: 'hint', id: `${id}-hint` }, hint),
    error,
    list);
  return { root, draw };
}

function liveActivities(ctx) {
  const likes = selectField(ctx, 'likesPerUser', 'Likes per person',
    M.LIVE_LIKES_PER_USER.map((value) => ({ value, label: value === 0 ? 'None' : M.plural(value, 'recent post') })),
    'Recent posts of each person it follows, liked soon after the follow. 2 to start.');
  const days = liveNumber(ctx, 'unfollow.afterDays', 'Days to wait before unfollowing', { min: 1, max: 90, hint: 'From 1 to 90; 5 to start.' });
  const wait = ctx.when(days.root, () => ctx.get('unfollow.enabled') === true);
  wait.classList.add('nested');
  const notes = el('div', { class: 'stack' });
  ctx.effects.push(() => {
    const items = state.live?.notes || [];
    if (changed('live-notes', items)) rebuild(notes, items.map((text) => el('p', { class: 'note note-warn' }, text)));
    notes.hidden = items.length === 0;
  });
  const engage = el('fieldset', { class: 'field-group is-disabled' },
    el('legend', {}, 'Engage ', el('span', { class: 'chip' }, 'Coming soon')),
    ...['Like posts in your home feed', 'View stories'].map((text) => {
      const id = uid('live');
      return el('div', { class: 'field field-check' },
        el('label', { class: 'check-row', for: id }, el('input', { type: 'checkbox', id, disabled: true }), el('span', { class: 'check-label' }, text)));
    }),
    el('span', { class: 'hint' }, M.LIVE_TEXT.engageSoon));
  return [
    checkField(ctx, 'follow', 'Follow people who follow your sources'),
    likes,
    checkField(ctx, 'unfollow.enabled', 'Unfollow people who did not follow back', M.LIVE_TEXT.unfollowHint),
    wait,
    notes,
    engage,
  ];
}

function liveFilters(ctx) {
  const pairs = M.LIVE_FILTER_PAIRS.map((pair) => {
    const from = liveNumber(ctx, `filters.${pair.min}`, 'From', { min: 0, step: pair.step });
    const to = liveNumber(ctx, `filters.${pair.max}`, 'To', { min: 0, step: pair.step });
    ctx.effects.push(() => {
      const defaults = state.live?.defaults?.filters || {};
      from.hint.textContent = `Default ${defaults[pair.min] ?? ''}`;
      to.hint.textContent = `Default ${defaults[pair.max] ?? ''}`;
    });
    return el('fieldset', { class: 'field-group' }, el('legend', {}, pair.label), el('div', { class: 'live-range' }, from.root, to.root));
  });
  return [
    checkField(ctx, 'filters.skipPrivate', 'Skip private accounts'),
    ...pairs,
    liveProblemNode(ctx, 'filters'),
    el('p', { class: 'note' }, M.LIVE_TEXT.filtersAlways),
  ];
}

function liveLimits(ctx) {
  const fields = M.LIVE_LIMIT_FIELDS.map((field) => {
    const number = liveNumber(ctx, `limits.${field.key}`, field.label, { min: field.min, max: field.max });
    const chip = el('span', { class: 'chip' }, 'Default');
    const warn = el('span', { class: 'hint warn-text', id: `${number.input.id}-warn`, hidden: true });
    number.label.append(' ', chip);
    number.root.append(warn);
    number.input.setAttribute('aria-describedby', `${number.input.id}-hint ${number.input.id}-warn`);
    ctx.effects.push(() => {
      const info = M.liveLimitInfo(state.live, field.key);
      chip.hidden = !info.isDefault;
      number.hint.textContent = info.hint;
      warn.textContent = info.warning;
      warn.hidden = !info.warning;
    });
    return number.root;
  });
  return [...fields, liveProblemNode(ctx, 'limits'),
    el('p', { class: 'hint' }, 'Follows and unfollows count together. The hourly limit must allow the daily one: 16 hours at the hourly limit has to reach it.')];
}

function liveActiveHours(ctx) {
  const start = selectField(ctx, 'activeHours.start', 'From', M.LIVE_START_HOURS.map((value) => ({ value, label: M.hourLabel(value) })));
  const end = selectField(ctx, 'activeHours.end', 'Until', M.LIVE_END_HOURS.map((value) => ({ value, label: M.liveHourLabel(value) })));
  return [el('div', { class: 'live-range' }, start, end), liveProblemNode(ctx, 'activeHours'),
    el('p', { class: 'hint' }, M.LIVE_TEXT.activeHoursHint)];
}

function liveLog() {
  const id = uid('live-log');
  const search = el('input', { type: 'search', class: 'input', id, autocomplete: 'off', spellcheck: 'false' });
  const exportButton = el('button', { type: 'button', class: 'btn' }, 'Export log');
  const count = el('p', { class: 'muted small', hidden: true });
  const list = el('ul', { class: 'log-list live-log' });
  let query = '';
  search.addEventListener('input', () => { query = search.value; draw(); });
  exportButton.addEventListener('click', async () => {
    exportButton.disabled = true;
    const answer = await liveCommand('ExportLog');
    exportButton.disabled = false;
    if (!answer.ok) { announce(answer.error); return; }
    download(answer.value, M.liveLogFileName());
    announce(words().logSaved);
  });
  function draw() {
    const live = state.live || {};
    const rows = M.liveLogRows(live.log, query);
    const total = Number(live.logTotal) || 0;
    const shown = (live.log || []).length;
    count.hidden = total <= shown;
    count.textContent = `Showing the newest ${shown} of ${total} entries. Export the log for all of them.`;
    if (!changed('live-log', [query, M.dayKey(Date.now()), rows.length, rows[0]?.key, rows[0]?.text])) return;
    if (!rows.length) {
      rebuild(list, [el('li', { class: 'empty' }, query.trim() ? M.LIVE_TEXT.logNoMatch : M.LIVE_TEXT.logEmpty)]);
      return;
    }
    rebuild(list, rows.map((row) => el('li', { class: `log-row log-job${row.failed ? ' is-failed' : ''}${row.dryRun ? ' is-dry' : ''}` },
      el('time', { class: 'log-time', datetime: isoTime(row.at) }, M.formatWhen(row.at)),
      el('span', { class: 'log-name' }, row.text),
      el('span', { class: 'log-outcome' }, row.outcome))));
  }
  const root = [
    el('div', { class: 'live-log-tools' },
      el('div', { class: 'field' }, el('label', { class: 'field-label', for: id }, 'Search the log'), search),
      exportButton),
    count,
    list,
  ];
  return { root, draw };
}

function buildLive() {
  const ctx = createCtx({ get: liveGet, set: liveSet });
  state.liveCtx = ctx;
  liveEls.intro.textContent = M.LIVE_TEXT.intro;
  const dry = checkField(ctx, 'dryRun', 'Dry run', M.LIVE_TEXT.dryRunHint);
  dry.querySelector('input')?.setAttribute('role', 'switch');
  liveEls.dryRun.replaceChildren(dry);

  const sources = liveTagField('sources', {
    label: 'Add a source account',
    hint: M.LIVE_TEXT.sourcesHint,
    listLabel: 'Sources',
    empty: 'No sources yet.',
    rows: () => M.liveSourceRows(state.live),
  });
  const sourcesNote = el('p', { class: 'note note-warn', hidden: true });
  ctx.effects.push(() => {
    const warning = M.liveWarning(state.live, 'sources');
    sourcesNote.textContent = warning;
    sourcesNote.hidden = !warning;
  });
  const keep = liveTagField('dontUnfollow', {
    label: 'Add an account',
    hint: M.LIVE_TEXT.dontUnfollowHint,
    listLabel: 'Don\'t unfollow',
    empty: 'Nobody on this list yet.',
    rows: () => (state.live?.settings?.dontUnfollow || []).map((username) => ({ username, note: '' })),
  });
  const log = liveLog();
  ctx.effects.push(sources.draw, keep.draw, log.draw);

  liveEls.body.replaceChildren(
    settingsBlock('Sources', sources.root, sourcesNote, liveProblemNode(ctx, 'sources')),
    settingsBlock('Activities', liveActivities(ctx)),
    settingsBlock('Who it follows', liveFilters(ctx)),
    settingsBlock('Limits', liveLimits(ctx)),
    settingsBlock('Active hours', liveActiveHours(ctx)),
    settingsBlock('Don\'t unfollow', keep.root),
    settingsBlock('Log', log.root),
    el('p', { class: 'muted small' }, M.LIVE_TEXT.safety),
  );
}

function updateLiveCountdown() {
  const text = M.liveCountdown(state.live?.next, Date.now());
  if (liveEls.countdown.textContent !== text) liveEls.countdown.textContent = text;
  liveEls.countdown.hidden = !text;
}

function renderLive() {
  if (HOST !== 'desktop') return;
  if (!state.liveCtx) buildLive();
  const live = state.live;
  const controls = M.liveControls(live);
  liveEls.primary.textContent = controls.primary.label;
  liveEls.primary.disabled = controls.primary.disabled;
  liveEls.secondary.hidden = !controls.secondary;
  if (controls.secondary) {
    liveEls.secondary.textContent = controls.secondary.label;
    liveEls.secondary.disabled = controls.secondary.disabled;
  }
  liveEls.status.dataset.state = M.liveStatusState(live);
  const line = M.liveStatusLine(live);
  if (liveEls.statusText.textContent !== line) liveEls.statusText.textContent = line;
  const problems = [...M.liveProblems(live), M.liveBlockedText(live)].filter(Boolean);
  if (changed('live-problems', problems)) rebuild(liveEls.problems, problems.map((text) => el('li', {}, text)));
  liveEls.problems.hidden = problems.length === 0;
  const meters = M.liveMeters(live);
  if (changed('live-meters', meters)) {
    rebuild(liveEls.meters, meters.map((meter) => {
      const fill = el('span', { class: 'meter-fill' });
      fill.style.width = `${Math.round(meter.ratio * 100)}%`;
      return el('li', { class: `meter${meter.full ? ' is-full' : ''}` },
        el('span', { class: 'meter-label' }, meter.label),
        el('span', { class: 'meter-count' }, meter.text),
        el('span', { class: 'meter-track', 'aria-hidden': 'true' }, fill));
    }));
  }
  liveEls.summary.textContent = live?.available ? M.liveSummaryText(live) : '';
  liveEls.window.disabled = !live?.available;
  liveEls.body.hidden = !live?.available;
  updateLiveCountdown();
  state.liveCtx.sync();
}

setInterval(() => {
  if (state.section === 'live' && !document.hidden) updateLiveCountdown();
}, LIVE_TICK_MS);

// --- DM Unsend (desktop app only) ---
//
// The app does the work in its Instagram page; this section collects the
// choices, asks once, and shows progress. While a run is going the section
// asks the app for its state every second.

const TOOL_TICK_MS = 1_000;
const unsendEls = Object.fromEntries(['intro', 'run', 'status', 'status-text', 'show', 'stop', 'detail', 'chats-run', 'form', 'search', 'all',
  'list', 'add', 'what', 'start', 'error', 'dialog', 'dialog-title', 'dialog-chats', 'dialog-text', 'cancel', 'confirm']
  .map((name) => [name, byId(`unsend-${name}`)]));
const unsendForm = { what: 'all', count: 10, reactions: false, query: '', chosen: new Map(), added: [], ctx: null, request: null };

async function refreshTools() {
  if (HOST !== 'desktop') return;
  const [unsend, mutual] = await Promise.all([send('unsendSnapshot'), send('mutualSnapshot')]);
  state.unsend = unsend.ok && unsend.value ? unsend.value : { available: false };
  state.mutual = mutual.ok && mutual.value ? mutual.value : { available: false };
}

const unsendRows = (query = '') => M.unsendChats(state.snapshot?.threads, unsendForm.added, query);

function showUnsendError(text) {
  unsendEls.error.textContent = text || '';
  unsendEls.error.hidden = !text;
  if (text) announce(text);
}

function buildUnsend() {
  unsendEls.intro.textContent = M.UNSEND_TEXT.intro;
  const ctx = createCtx({
    get: (path) => unsendForm[path],
    set: (path, value) => { unsendForm[path] = value; showUnsendError(''); ctx.sync(); },
  });
  unsendForm.ctx = ctx;
  const counted = () => unsendForm.what === 'newest' || unsendForm.what === 'oldest';
  unsendEls.what.replaceChildren(
    radioGroup(ctx, 'what', 'Remove', M.UNSEND_WHAT_OPTIONS),
    ctx.when(numberField(ctx, 'count', 'How many in each chat', { min: 1, max: M.UNSEND_MAX_COUNT }), counted),
    ctx.when(checkField(ctx, 'reactions', 'Also remove my reactions'), () => unsendForm.what !== 'reactions'));
}

function drawUnsendList() {
  const all = unsendRows();
  const rows = unsendRows(unsendForm.query);
  // A chat that is gone from the list can't stay chosen.
  const known = new Map(all.map((row) => [row.fbid, row]));
  for (const fbid of unsendForm.chosen.keys()) if (!known.has(fbid)) unsendForm.chosen.delete(fbid);
  const chosen = unsendForm.chosen;
  if (changed('unsend-list', [Math.floor(Date.now() / 60_000), rows])) {
    rebuild(unsendEls.list, rows.length ? rows.map((row) => {
      const id = uid('field');
      const input = el('input', { type: 'checkbox', id, value: row.fbid, dataset: { key: `unsend:${row.fbid}` } });
      input.addEventListener('change', () => {
        if (input.checked) chosen.set(row.fbid, row);
        else chosen.delete(row.fbid);
        showUnsendError('');
        syncUnsendChoice();
      });
      return el('label', { class: 'check-row pick-row', for: id }, input,
        el('span', { class: 'check-label pick-name' }, row.label),
        row.lastAt ? el('span', { class: 'muted small pick-when' }, M.formatAgo(row.lastAt)) : null);
    }) : [el('p', { class: 'muted small pick-empty' }, all.length ? M.UNSEND_TEXT.noMatch : M.UNSEND_TEXT.noChats)]);
  }
  unsendEls.search.closest('.live-log-tools').hidden = all.length === 0;
  syncUnsendChoice();
}

function syncUnsendChoice() {
  const { chosen } = unsendForm;
  for (const input of unsendEls.list.querySelectorAll('input')) input.checked = chosen.has(input.value);
  const rows = unsendRows(unsendForm.query);
  const allChosen = rows.length > 0 && rows.every((row) => chosen.has(row.fbid));
  unsendEls.all.textContent = allChosen ? 'Clear' : 'Select all';
  unsendEls.all.disabled = rows.length === 0;
  unsendEls.start.textContent = chosen.size > 1 ? `Continue with ${chosen.size} chats` : 'Continue';
}

function renderUnsend() {
  if (HOST !== 'desktop') return;
  if (!unsendForm.ctx) buildUnsend();
  const { unsend } = state;
  const status = M.unsendStatus(unsend);
  const run = unsend?.run || null;
  unsendEls.run.hidden = Boolean(unsend?.available) && !run;
  unsendEls.status.dataset.state = status.state;
  if (unsendEls['status-text'].textContent !== status.line) unsendEls['status-text'].textContent = status.line;
  unsendEls.detail.textContent = status.detail;
  unsendEls.detail.hidden = !status.detail;
  unsendEls.stop.hidden = !unsend?.running;
  unsendEls.stop.disabled = unsend?.stopping === true;
  unsendEls.show.hidden = !run;
  const rows = (run?.chats || []).map((chat) => [chat.fbid, chat.label, chat.state, M.unsendChatText(chat, run)]);
  if (changed('unsend-run', rows)) {
    rebuild(unsendEls['chats-run'], rows.map(([, label, chatState, text]) => el('li', { class: 'plain-row run-chat', dataset: { state: chatState } },
      el('span', { class: 'run-chat-name' }, label),
      el('span', { class: 'muted small run-chat-text' }, text))));
  }
  unsendEls.form.hidden = !unsend?.available || unsend.running;
  if (!unsendEls.form.hidden) {
    drawUnsendList();
    unsendForm.ctx.sync();
  }
}

unsendEls.search.addEventListener('input', () => { unsendForm.query = unsendEls.search.value; drawUnsendList(); });
unsendEls.all.addEventListener('click', () => {
  const rows = unsendRows(unsendForm.query);
  const { chosen } = unsendForm;
  if (rows.every((row) => chosen.has(row.fbid))) for (const row of rows) chosen.delete(row.fbid);
  else for (const row of rows) if (chosen.size < M.UNSEND_MAX_CHATS) chosen.set(row.fbid, row);
  if (chosen.size === M.UNSEND_MAX_CHATS && rows.length > chosen.size) announce(`The first ${M.UNSEND_MAX_CHATS} chats are selected, the most for one run.`);
  showUnsendError('');
  syncUnsendChoice();
});
unsendEls.add.addEventListener('click', async () => {
  unsendEls.add.disabled = true;
  const answer = await send('unsendOpenChat');
  unsendEls.add.disabled = false;
  if (!answer.ok) { showUnsendError(answer.error); return; }
  if (!unsendRows().some((row) => row.fbid === answer.value.fbid)) unsendForm.added.unshift(answer.value);
  const row = unsendRows().find((entry) => entry.fbid === answer.value.fbid);
  unsendForm.chosen.set(row.fbid, row);
  unsendForm.query = '';
  unsendEls.search.value = '';
  showUnsendError('');
  drawUnsendList();
  announce(`${row.label} is selected.`);
});
unsendEls.show.addEventListener('click', () => go('instagram'));
unsendEls.stop.addEventListener('click', async () => {
  unsendEls.stop.disabled = true;
  const answer = await send('unsendStop');
  if (answer.ok) state.unsend = answer.value;
  else announce(answer.error);
  renderUnsend();
});
unsendEls.form.addEventListener('submit', (event) => {
  event.preventDefault();
  // A count still being typed counts too.
  unsendForm.count = unsendEls.what.querySelector('input[type="number"]').value;
  const { request, error } = M.unsendRequest({ ...unsendForm, chats: [...unsendForm.chosen.values()] });
  showUnsendError(error);
  if (!request) return;
  unsendForm.request = request;
  const words = M.unsendConfirmation(request);
  unsendEls['dialog-title'].textContent = words.title;
  unsendEls['dialog-chats'].textContent = words.chats;
  unsendEls['dialog-chats'].hidden = !words.chats;
  unsendEls['dialog-text'].textContent = words.text;
  unsendEls.confirm.textContent = words.action;
  unsendEls.confirm.disabled = false;
  unsendEls.dialog.showModal();
});
unsendEls.cancel.addEventListener('click', () => unsendEls.dialog.close());
unsendEls.dialog.addEventListener('close', () => { if (!unsendEls.form.hidden) unsendEls.start.focus(); });
unsendEls.confirm.addEventListener('click', async () => {
  unsendEls.confirm.disabled = true;
  const answer = await send('unsendStart', { ...unsendForm.request, confirm: 'unsend' });
  unsendEls.dialog.close();
  if (!answer.ok) { showUnsendError(answer.error); return; }
  unsendForm.chosen.clear();
  state.unsend = answer.value;
  announce('DM Unsend started.');
  renderUnsend();
  focusSectionHeading('unsend');
});

// --- Mutual Checker (desktop app only) ---

const mutualEls = Object.fromEntries(['intro', 'form', 'username', 'check', 'stop', 'progress', 'progress-text', 'progress-fill', 'error', 'result',
  'title', 'when', 'own', 'note', 'views', 'search', 'copy', 'download', 'list', 'more'].map((name) => [name, byId(`mutual-${name}`)]));
const mutualView = { own: true, key: '', lists: null, view: 'notFollowingBack', query: '', shown: M.MUTUAL_PAGE, wasRunning: false };

// Your own comparison comes from Watch's lists, already in the snapshot.
function ownMutual() {
  const back = M.followBack(state.snapshot?.people, state.snapshot?.directory);
  if (!back) return null;
  const owner = state.snapshot.people.find((person) => person.isOwner);
  return {
    own: true,
    username: owner.username,
    when: 'From Watch\'s latest read of your lists.',
    note: back.hiddenText,
    lists: { notFollowingBack: back.notFollowingBack, notFollowedBack: back.notFollowedBack, mutual: back.mutualRows },
  };
}

function shownMutual() {
  const result = state.mutual?.result;
  if (!mutualView.own && result && mutualView.lists && mutualView.key === result.key) {
    return { own: false, username: result.username, when: `Checked ${M.formatAgo(result.at)}.`, note: result.notes.join(' '), lists: mutualView.lists };
  }
  return ownMutual();
}

// The lists of a finished check are fetched once.
async function loadMutualResult() {
  const key = state.mutual?.result?.key;
  if (!key || mutualView.key === key) return;
  const answer = await send('mutualResult', { key });
  if (!answer.ok || !answer.value) return;
  mutualView.key = key;
  mutualView.lists = answer.value.lists;
}

function drawMutualList(shown) {
  const rows = M.mutualRows(shown.lists[mutualView.view], mutualView.query);
  if (!changed('mutual-list', [shown.own, shown.username, mutualView.view, mutualView.query, mutualView.shown, rows.map((row) => row.id)])) return;
  const empty = mutualView.query ? M.MUTUAL_TEXT.noMatch : (shown.own ? M.MUTUAL_TEXT.emptyOwn : M.MUTUAL_TEXT.empty)[mutualView.view];
  rebuild(mutualEls.list, rows.length
    ? rows.slice(0, mutualView.shown).map((row) => el('li', { class: 'plain-row' }, profileLink(row.username, `mutual:${row.id}`)))
    : [el('li', { class: 'muted small fold-empty' }, empty)]);
  const left = rows.length - mutualView.shown;
  mutualEls.more.hidden = left <= 0;
  mutualEls.more.textContent = `Show ${Math.min(left, M.MUTUAL_PAGE)} more`;
  for (const name of ['copy', 'download']) mutualEls[name].disabled = !rows.length;
}

function renderMutual() {
  if (HOST !== 'desktop') return;
  const { mutual } = state;
  const running = Boolean(mutual?.running);
  if (mutualView.wasRunning && !running && mutual?.result && !mutual.problem) mutualView.own = false;
  mutualView.wasRunning = running;
  mutualEls.intro.textContent = M.MUTUAL_TEXT.intro;
  mutualEls.check.hidden = running;
  mutualEls.check.disabled = !mutual?.available;
  mutualEls.stop.hidden = !running;
  mutualEls.username.readOnly = running;
  const progress = M.mutualProgress(mutual?.check);
  mutualEls.progress.hidden = !running;
  mutualEls['progress-text'].textContent = progress.text;
  mutualEls['progress-fill'].style.width = `${Math.round(progress.ratio * 100)}%`;
  const problem = mutual?.available ? (mutual.problem?.text || '') : M.MUTUAL_TEXT.notAvailable;
  if (!running && problem) mutualEls.error.textContent = problem;
  mutualEls.error.hidden = running || !mutualEls.error.textContent;

  if (!mutualView.own && mutual?.result && mutualView.key !== mutual.result.key) {
    void loadMutualResult().then(() => { if (state.section === 'mutual' && mutualView.key) renderMutual(); });
  }
  const shown = shownMutual();
  mutualEls.result.hidden = running || !shown;
  if (!shown) {
    if (!running && mutual?.available && !mutual.problem) mutualEls.intro.textContent = `${M.MUTUAL_TEXT.intro} ${M.MUTUAL_TEXT.ownWaiting}`;
    return;
  }
  mutualEls.title.textContent = shown.own ? `Your account, @${shown.username}` : `@${shown.username}`;
  mutualEls.when.textContent = shown.when;
  mutualEls.note.textContent = shown.note;
  mutualEls.note.hidden = !shown.note;
  const last = mutual?.result;
  mutualEls.own.hidden = shown.own && !last;
  mutualEls.own.textContent = shown.own ? `Show @${last?.username}` : 'Show my account';
  const counts = M.MUTUAL_VIEWS.map((view) => M.mutualRows(shown.lists[view]).length);
  if (changed('mutual-views', [shown.own, mutualView.view, counts])) {
    rebuild(mutualEls.views, M.MUTUAL_VIEWS.map((view, index) => el('button', {
      type: 'button',
      class: 'pill',
      'aria-pressed': String(view === mutualView.view),
      dataset: { key: `view:${view}` },
      onclick: () => { mutualView.view = view; mutualView.shown = M.MUTUAL_PAGE; renderMutual(); },
    }, M.mutualViewLabel(view, shown.own), ' ', el('span', { class: 'pill-count' }, counts[index].toLocaleString('en-US')))));
  }
  drawMutualList(shown);
}

function showMutual(own) {
  mutualView.own = own;
  mutualView.shown = M.MUTUAL_PAGE;
  mutualView.query = '';
  mutualEls.search.value = '';
  renderMutual();
}

mutualEls.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.mutual?.running) return;
  mutualEls.error.textContent = '';
  const typed = mutualEls.username.value.trim();
  const owner = state.snapshot?.people?.find((person) => person.isOwner)?.username;
  // Your own account needs no check.
  if (ownMutual() && (!typed || M.cleanUsername(typed).toLowerCase() === owner)) { showMutual(true); return; }
  const answer = await send('mutualStart', { username: typed });
  if (answer.ok) {
    state.mutual = answer.value;
    mutualView.wasRunning = true;
  } else {
    mutualEls.error.textContent = answer.error;
    announce(answer.error);
  }
  renderMutual();
});
mutualEls.stop.addEventListener('click', async () => {
  const answer = await send('mutualStop');
  announce(answer.ok ? 'Check stopped.' : answer.error);
  mutualView.wasRunning = false;
  await refresh();
});
mutualEls.own.addEventListener('click', () => showMutual(!mutualView.own));
mutualEls.search.addEventListener('input', () => {
  mutualView.query = mutualEls.search.value;
  mutualView.shown = M.MUTUAL_PAGE;
  renderMutual();
});
mutualEls.more.addEventListener('click', () => { mutualView.shown += M.MUTUAL_PAGE; renderMutual(); });
mutualEls.copy.addEventListener('click', () => {
  const rows = M.mutualRows(shownMutual()?.lists[mutualView.view], mutualView.query);
  // The app gives pages no clipboard permission; copying a selection needs none.
  const box = el('textarea', { class: 'visually-hidden', 'aria-hidden': 'true', tabindex: '-1' });
  box.value = rows.map((row) => `@${row.username}`).join('\n');
  document.body.append(box);
  box.select();
  const copied = document.execCommand('copy');
  box.remove();
  mutualEls.copy.focus();
  announce(copied ? `Copied ${M.plural(rows.length, 'username')}.` : 'Copying did not work. Download the list instead.');
});
mutualEls.download.addEventListener('click', () => {
  const shown = shownMutual();
  if (!shown) return;
  downloadText(M.mutualCsv(shown.lists, shown.own), M.mutualFileName(shown.username), 'text/csv');
  announce('All three lists are saved to your downloads.');
});

setInterval(async () => {
  if (HOST !== 'desktop' || document.hidden || !['unsend', 'mutual'].includes(state.section)) return;
  const tool = state.section;
  if (!state[tool]?.running) return;
  const answer = await send(tool === 'unsend' ? 'unsendSnapshot' : 'mutualSnapshot');
  if (!answer.ok || !answer.value) return;
  state[tool] = answer.value;
  if (state.section !== tool) return;
  if (tool === 'unsend') renderUnsend();
  else renderMutual();
}, TOOL_TICK_MS);

// --- Setup wizard ---

const wizard = {
  count: byId('wizard-count'),
  progress: byId('wizard-progress'),
  title: byId('wizard-title'),
  intro: byId('wizard-intro'),
  body: byId('wizard-body'),
  error: byId('wizard-error'),
  back: byId('wizard-back'),
  next: byId('wizard-next'),
  quick: byId('wizard-quick'),
};

function wizardContext() {
  const meta = state.snapshot?.meta;
  const info = M.limitInfo(meta);
  return { peopleCount: info.count, limit: info.limit, uncapped: info.uncapped, kind: HOST, platform: platform() };
}

function showWizardError(message, { tone = 'error' } = {}) {
  wizard.error.textContent = message || '';
  wizard.error.className = tone === 'note' ? 'note' : 'error-text';
  wizard.error.hidden = !message;
  if (message) announce(message);
}

async function wizardSet(path, value) {
  const gated = await permissionGate(path, value);
  state.wizard.draft = M.setPath(state.wizard.draft, path, gated.value);
  state.wizard.ctx?.sync();
  const step = steps()[state.wizard.step];
  if (gated.message) showWizardError(gated.message, { tone: 'note' });
  else if (!wizard.error.hidden && M.validateWizardStep(step.id, state.wizard.draft, wizardContext()).ok) showWizardError('');
}

function accountStep(ctx) {
  const who = el('p', { class: 'owner' });
  const help = el('div', { class: 'stack' });
  const again = el('button', { type: 'button', class: 'btn' }, 'Check again');
  const after = el('p', { class: 'hint', hidden: true }, M.TEXT.ownerOnFirstCheck);
  again.addEventListener('click', async () => {
    again.disabled = true;
    const answer = await send('checkNow');
    if (!answer.ok) announce(answer.error);
    await refresh();
    again.disabled = false;
    after.hidden = Boolean(state.snapshot?.meta.owner);
  });
  // The extension opens Instagram in a browser tab; the app switches to its
  // own Instagram tab, where you sign in.
  let open;
  if (HOST === 'desktop') {
    open = el('button', { type: 'button', class: 'btn primary' }, 'Open Instagram');
    open.addEventListener('click', () => go('instagram'));
  } else {
    open = el('a', { class: 'btn', href: 'https://www.instagram.com/', target: '_blank', rel: 'noopener noreferrer' }, 'Open Instagram');
  }
  help.append(
    el('p', {}, words().noOwner),
    el('div', { class: 'button-row' }, open, again),
    after);
  ctx.effects.push(() => {
    const owner = state.snapshot?.meta.owner;
    help.hidden = Boolean(owner);
    who.hidden = !owner;
    if (owner && changed('wizard-owner', owner)) who.replaceChildren('Signed in as ', profileLink(owner.username, 'owner'), '.');
  });
  return [who, help];
}

function peopleStep(ctx) {
  const limit = createLimitControls();
  const picker = createPicker();
  const watching = el('ul', { class: 'plain-list' });
  const watchingBlock = el('div', { class: 'stack' }, el('h3', {}, 'Watching'), watching);
  ctx.effects.push(() => {
    limit.update();
    picker.update();
    const people = state.snapshot?.meta.people || [];
    watchingBlock.hidden = people.length === 0;
    if (changed('wizard-people', [state.confirmRemove, people])) {
      rebuild(watching, people.map((person) => el('li', { class: 'plain-row' },
        profileLink(person.username, `wperson:${person.id}`),
        removeControls(person, (key) => {
          state.signatures['wizard-people'] = null;
          ctx.sync();
          if (key) focusKey(watching, key);
          else wizard.title.focus();
        }))));
    }
  });
  return [limit.root, picker.root, watchingBlock];
}

function desktopStep(ctx) {
  const status = el('p', {});
  const connect = el('button', { type: 'button', class: 'btn primary' });
  connect.addEventListener('click', () => { ctx.set('desktopMirror', ctx.get('desktopMirror') !== true); });
  ctx.effects.push(() => {
    const on = ctx.get('desktopMirror') === true;
    status.textContent = on ? 'Watch will send each change to the desktop app.' : 'Not connected.';
    connect.textContent = on ? 'Disconnect the desktop app' : 'Connect the Insta Toolbox desktop app';
  });
  return [el('p', { class: 'note' }, M.TEXT.desktopNeedsApp), status, el('div', { class: 'button-row' }, connect)];
}

function stepContent(id, ctx) {
  switch (id) {
    case 'account': return accountStep(ctx);
    case 'people': return peopleStep(ctx);
    case 'track': return trackControls(ctx);
    case 'keep': return keepControls(ctx);
    case 'alerts': return alertControls(ctx);
    case 'retention': return retentionControls(ctx);
    case 'cadence': return cadenceControls(ctx);
    case 'background': return backgroundControls(ctx);
    case 'import': return [createImportControl()];
    case 'desktop': return desktopStep(ctx);
    default: return [];
  }
}

function buildWizardStep() {
  const index = state.wizard.step;
  const step = steps()[index];
  const total = steps().length;
  const ctx = createCtx({ get: (path) => M.getPath(state.wizard.draft, path), set: wizardSet });
  state.wizard.ctx = ctx;
  state.signatures['wizard-owner'] = null;
  state.signatures['wizard-people'] = null;
  wizard.count.textContent = `Step ${index + 1} of ${total}`;
  wizard.progress.style.width = `${Math.round(((index + 1) / total) * 100)}%`;
  wizard.title.textContent = step.title;
  wizard.intro.textContent = step.intro;
  wizard.body.replaceChildren(...stepContent(step.id, ctx));
  wizard.back.disabled = index === 0;
  wizard.next.textContent = index === total - 1 ? 'Finish' : 'Next';
  // After the account and people, everything else has a recommended default.
  wizard.quick.hidden = index < 1 || index === total - 1;
  showWizardError('');
  ctx.sync();
}

function goToStep(index) {
  state.wizard.step = Math.max(0, Math.min(steps().length - 1, index));
  buildWizardStep();
  wizard.title.focus();
}

wizard.back.addEventListener('click', () => goToStep(state.wizard.step - 1));

wizard.next.addEventListener('click', async () => {
  const step = steps()[state.wizard.step];
  const check = M.validateWizardStep(step.id, state.wizard.draft, wizardContext());
  if (!check.ok) { showWizardError(check.message); return; }
  // The recommended keep mode is preselected, so its image permission is
  // asked for here, inside this click, when no radio click asked already.
  if (step.id === 'keep' && M.MEDIA_KEEP_MODES.includes(state.wizard.draft.keep)) {
    const gated = await permissionGate('keep', state.wizard.draft.keep);
    if (gated.value !== state.wizard.draft.keep) {
      state.wizard.draft = M.setPath(state.wizard.draft, 'keep', gated.value);
      state.wizard.ctx?.sync();
      showWizardError(gated.message, { tone: 'note' });
      return;
    }
  }
  if (state.wizard.step < steps().length - 1) { goToStep(state.wizard.step + 1); return; }
  await finishWizard();
});

wizard.quick.addEventListener('click', async () => {
  const step = steps()[state.wizard.step];
  const check = M.validateWizardStep(step.id, state.wizard.draft, wizardContext());
  if (!check.ok) { showWizardError(check.message); return; }
  // Thumbnails are recommended; their image permission is asked inside this click.
  if (M.MEDIA_KEEP_MODES.includes(state.wizard.draft.keep)) {
    const gated = await permissionGate('keep', state.wizard.draft.keep);
    state.wizard.draft = M.setPath(state.wizard.draft, 'keep', gated.value);
  }
  await finishWizard();
});

async function finishWizard() {
  const all = M.validateWizard(state.wizard.draft, wizardContext());
  if (!all.ok) { goToStep(all.step); showWizardError(all.message); return; }
  wizard.next.disabled = true;
  wizard.quick.disabled = true;
  let answer = await send('updateSettings', { patch: M.buildSettingsPatch(state.wizard.draft) });
  if (answer.ok) answer = await send('completeSetup');
  wizard.next.disabled = false;
  wizard.quick.disabled = false;
  if (!answer.ok) { showWizardError(answer.error); return; }
  state.wizard = { step: 0, draft: null, ctx: null };
  announce('Setup is done. Watch is starting its first check.');
  state.signatures = {};
  go('feed');
  await refresh();
}

function renderSetup(snap, entered) {
  if (!state.wizard.draft) {
    state.wizard.draft = M.wizardDraft(snap.meta.settings, { kind: HOST, setupDone: snap.meta.setupDone === true });
    state.wizard.step = 0;
    buildWizardStep();
  } else if (entered || !state.wizard.ctx) {
    buildWizardStep();
  } else {
    state.wizard.ctx.sync();
  }
}

// --- Instagram (desktop app) ---
//
// The app lays its Instagram page exactly over #ig-frame while this tab is
// on screen, and keeps it out of sight otherwise. Pop out moves the same page
// into a window of its own; this tab then offers to bring it back.

const ig = {
  frame: byId('ig-frame'),
  away: byId('ig-away'),
  note: byId('ig-note'),
  setup: byId('ig-setup'),
  popout: byId('ig-popout'),
  nav: ['back', 'forward', 'reload', 'home'].map((action) => ({ action, button: byId(`ig-${action}`) })),
};
let igReported = '';
let igFrameQueued = false;

const igPopped = () => state.snapshot?.hostInfo?.instagram?.mode === 'popped';

// Where the page goes, or null when it should be out of sight.
function igFrameRect() {
  if (state.section !== 'instagram' || igPopped() || document.hidden) return null;
  const top = ig.frame.getBoundingClientRect().top;
  ig.frame.style.height = `${Math.max(240, Math.floor(window.innerHeight - top))}px`;
  const rect = ig.frame.getBoundingClientRect();
  return { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
}

function reportIgFrame() {
  if (HOST !== 'desktop' || igFrameQueued) return;
  igFrameQueued = true;
  requestAnimationFrame(() => {
    igFrameQueued = false;
    const rect = igFrameRect();
    const key = JSON.stringify(rect);
    if (key === igReported) return;
    igReported = key;
    void send('instagramFrame', { rect }).then((answer) => { if (!answer.ok) igReported = ''; });
  });
}

if (HOST === 'desktop') {
  // The frame moves when the header, its notice or the update banner change
  // height, not only when the window resizes.
  const frameWatcher = new ResizeObserver(reportIgFrame);
  for (const node of [ig.frame, document.querySelector('.top'), byId('update'), document.querySelector('.ig-bar')]) {
    if (node) frameWatcher.observe(node);
  }
  window.addEventListener('resize', reportIgFrame);
  document.addEventListener('visibilitychange', reportIgFrame);
}

for (const { action, button } of ig.nav) {
  button.addEventListener('click', async () => {
    const answer = await send('instagramNavigate', { action });
    if (!answer.ok) announce(answer.error);
  });
}
ig.popout.addEventListener('click', async () => {
  const answer = await send('instagramPopOut');
  if (!answer.ok) announce(answer.error);
  await refresh();
});
byId('ig-show').addEventListener('click', async () => {
  const answer = await send('instagramPopOut');
  if (!answer.ok) announce(answer.error);
});
byId('ig-dock').addEventListener('click', async () => {
  const answer = await send('instagramDock');
  announce(answer.ok ? 'Instagram is back in this tab.' : answer.error);
  await refresh();
});
ig.setup.addEventListener('click', () => go('setup'));

function renderInstagram(snap) {
  const popped = igPopped();
  ig.away.hidden = !popped;
  ig.popout.hidden = popped;
  for (const { button } of ig.nav) button.disabled = popped || Boolean(state.unsend?.running);
  ig.setup.hidden = snap.meta.setupDone === true;
  const owner = snap.meta.owner;
  let note = '';
  if (!snap.meta.setupDone) {
    note = owner?.username ? `Signed in as @${owner.username}. Go back to setup to continue.`
      : 'Sign in below. Instagram may ask for a code the first time.';
  } else if (state.unsend?.running) note = M.UNSEND_TEXT.working;
  if (ig.note.textContent !== note) ig.note.textContent = note;
  reportIgFrame();
}

// --- Render ---

function render({ fromHash = false } = {}) {
  const snap = state.snapshot;
  if (!snap) return;
  renderHeader(snap);
  const section = M.sectionFromHash(location.hash, snap.meta.setupDone, HOST);
  const entered = section !== state.section;
  state.section = section;
  showSection(section, snap);
  if (section === 'setup') renderSetup(snap, entered);
  else if (section === 'feed') renderFeed(snap);
  else if (section === 'people') renderPeople(snap);
  else if (section === 'kept') renderKept(snap);
  else if (section === 'log') renderLog(snap);
  else if (section === 'live') renderLive();
  else if (section === 'unsend') renderUnsend();
  else if (section === 'mutual') renderMutual();
  else if (section === 'instagram') renderInstagram(snap);
  else if (section === 'settings') renderSettings();
  document.body.classList.toggle('is-instagram', section === 'instagram');
  if (section !== 'instagram') reportIgFrame();
  if (entered && fromHash && !document.activeElement?.matches?.('[role="tab"]')) focusSectionHeading(section);
}

window.addEventListener('hashchange', () => render({ fromHash: true }));

// --- Start ---

if (!hasWorker) {
  setStatus(words().noExtension, 'needs-you');
  checkNowButton.disabled = true;
} else {
  chromeApi.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && Object.keys(changes).some((key) => key.startsWith('watch5:'))) scheduleRefresh();
  });
  setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleRefresh(0); });
  refresh();
}
