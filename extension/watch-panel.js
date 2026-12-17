// The in-page Watch tab: one-line status, the latest changes, who is
// watched, and Check now. In the extension it hands the full feed, log and
// settings to the dashboard; in the Tampermonkey lite mode it is the whole UI.

import { friendWatchHistoryFile } from './watch/import-47.js';

const FEED_LIMIT = 8;
const MATCH_LIMIT = 8;

export function ago(at, now = Date.now()) {
  if (!at) return '';
  const ms = Math.max(0, now - at);
  if (ms < 60_000) return 'just now';
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h ago`;
  try { return new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' }); } catch { return ''; }
}

export function personLine(person, now = Date.now()) {
  const status = person.status || {};
  if (status.error) return `${status.error.text} Retrying soon.`;
  if (status.reading) return `Reading a long list in steps to spare requests (pass ${status.reading.pass}, ${status.reading.seen} accounts so far).`;
  const notShown = ['followers', 'following'].filter((list) => status[list]?.reason === 'not-shown');
  if (notShown.length === 2) return 'Instagram doesn\'t show you their lists (a private account you don\'t follow, for example).';
  const reads = ['followers', 'following'].filter((list) => !notShown.includes(list)).map((list) => status[list]).filter(Boolean);
  if (!reads.length) return 'Waiting for the first read.';
  const latest = Math.max(...reads.map((read) => read.at));
  const counts = ['followers', 'following'].map((list) => (status[list] ? `${status[list].count} ${list}` : null)).filter(Boolean).join(' · ');
  const partial = reads.some((read) => !read.whole) ? ' · partial read (Instagram held some accounts back)' : '';
  const hidden = reads.reduce((sum, read) => sum + (read.hidden || 0), 0);
  return `${counts} · read ${ago(latest, now)}${partial}${hidden ? ` · ${hidden} hidden by Instagram` : ''}`;
}

// The maybe tag already says "maybe"; links go inline on each @username.
export function eventParts(event) {
  const text = event.status === 'maybe' ? String(event.text || '').replace(/^Maybe:\s*/, '') : String(event.text || '');
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(/@([a-z0-9._]{1,30})/g)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ username: match[1] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

export function visibleEvents(events) {
  return events.filter((event) => event.status !== 'dropped').slice().reverse();
}

const STYLE = `
.wt{display:grid;gap:12px;min-width:0}
.wt .card{margin:0}
.wt h2,.wt h3{margin:0}
.wt h2{font-size:17px}.wt h3{font-size:14px}
.wt-status{margin:6px 0 0;color:var(--insta-toolbox-text-muted);font-size:12px;line-height:1.45;overflow-wrap:anywhere}
.wt-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.wt-actions .button{flex:1 1 120px;min-height:44px}
.wt-note{margin:8px 0 0;color:var(--insta-toolbox-text-muted);font-size:11px;line-height:1.45}
.wt-list{list-style:none;margin:8px 0 0;padding:0}
.wt-item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px;align-items:center;padding:9px 0;border-top:1px solid var(--insta-toolbox-line);font-size:12px;line-height:1.4}
.wt-item:first-child{border-top:0}
.wt-item[data-unseen="true"] .wt-text{font-weight:750}
.wt-text{min-width:0;overflow-wrap:anywhere}
.wt-text a{color:inherit}
.wt-meta{grid-column:1;color:var(--insta-toolbox-text-muted);font-size:11px}
.wt-chip{display:inline-block;margin-right:6px;padding:1px 7px;border-radius:999px;border:1px solid currentColor;color:var(--insta-toolbox-accent);font-size:10px;font-weight:750}
.wt-quote{grid-column:1/-1;margin:4px 0 0;padding:6px 8px;border:1px solid var(--insta-toolbox-line);border-radius:8px;color:var(--insta-toolbox-text-muted);overflow-wrap:anywhere}
.wt-item .button{grid-row:1/span 2;grid-column:2;min-height:44px;padding:4px 10px;font-size:12px}
.wt-add{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;margin-top:10px}
.wt-add input{min-height:44px;min-width:0}
.wt-matches{display:flex;flex-wrap:wrap;gap:6px;list-style:none;margin:0;padding:0}
.wt-matches button{min-height:44px;padding:4px 10px;border:1px solid var(--insta-toolbox-line);border-radius:999px;background:transparent;color:inherit;font-size:12px;font-weight:650}
.wt-matches button:hover,.wt-matches button:focus-visible{border-color:var(--insta-toolbox-accent)}
`;

// In Tampermonkey, Watch lives in the Insta Toolbox app: it checks around the
// clock from the tray, which a browser tab cannot do. This card says so.
export const APP_RELEASES_URL = 'https://github.com/cel3bi/Insta-Toolbox/releases/latest';
export const WATCH_GUIDE_URL = 'https://github.com/cel3bi/Insta-Toolbox/blob/main/docs/WATCH.md';

// history47, in Tampermonkey: read() returns the Friend Watch 4.6/4.7 states
// still saved there, save(name, payload) downloads a JSON file.
export function historyFileName(at = Date.now()) {
  return `insta-toolbox-friend-watch-history-${new Date(at).toISOString().slice(0, 10)}.json`;
}

export function mountWatchAppCard({ container, document, history47 = null, onStatus = () => {}, now = () => Date.now() }) {
  if (!container) throw new Error('mountWatchAppCard needs a container');
  const create = (tag, text = '', className = '') => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const link = (text, href, className) => {
    const node = create('a', text, className);
    node.href = href;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
  };
  const root = create('div', '', 'wt');
  const style = create('style', STYLE);
  const card = create('section', '', 'card');
  const title = create('h2', 'Watch runs in the Insta Toolbox app');
  const lead = create('p', 'Watch keeps an eye on Instagram around the clock, so it lives in the desktop app, which runs quietly in the tray even when your browser is closed.', 'wt-status');
  const list = create('ul', '', 'wt-list');
  for (const line of [
    'Who follows and unfollows you, and what the people you pick do',
    'DMs someone unsends, with the text kept',
    'Stories deleted early and posts removed',
    'Live Like Me with daily limits and a full log',
  ]) list.append(create('li', line, 'wt-item'));
  const actions = create('div', '', 'wt-actions');
  const get = link('Get the app (Windows and macOS)', APP_RELEASES_URL, 'button primary');
  get.dataset.role = 'watch-get-app';
  actions.append(get, link('How Watch works', WATCH_GUIDE_URL, 'button quiet'));
  const note = create('p', 'Mutual Checker, Presence and DM Unsend stay right here in Tampermonkey.', 'wt-note');
  card.append(title, lead, list, actions, note);
  root.append(style, card);
  container.replaceChildren(root);

  // Friend Watch 4.6/4.7 kept its history in Tampermonkey. Offer it as a file
  // the app's Watch setup imports, but only when there is something to save.
  let disposed = false;
  const history = create('section', '', 'card');
  history.dataset.role = 'watch-history-47';
  history.hidden = true;
  const historyTitle = create('h3', 'Bring your Friend Watch history');
  const historyText = create('p', '', 'wt-status');
  const historySteps = create('p', 'In the app, choose Import from 4.7 during Watch setup (or later under Settings) and pick this file.', 'wt-note');
  const save = create('button', 'Download Friend Watch history', 'button quiet');
  save.type = 'button';
  save.dataset.role = 'watch-download-47';
  const historyActions = create('div', '', 'wt-actions');
  historyActions.append(save);
  history.append(historyTitle, historyText, historyActions, historySteps);
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const fresh = await history47.read();
      const file = friendWatchHistoryFile(fresh, { at: now() });
      if (!file.accounts.length) throw new Error('There is no Friend Watch history left to download.');
      history47.save(historyFileName(now()), file);
      onStatus('Friend Watch history saved to your downloads.');
    } catch (error) {
      onStatus(String(error?.message || error));
    } finally {
      save.disabled = false;
    }
  });
  if (history47 && typeof history47.read === 'function' && typeof history47.save === 'function') {
    root.append(history);
    Promise.resolve().then(() => history47.read()).then((found) => {
      if (disposed) return;
      const states = friendWatchHistoryFile(found, { at: now() }).accounts;
      if (!states.length) return;
      const people = states.reduce((sum, state) => sum + state.watch.length, 0);
      const changes = states.reduce((sum, state) => sum + state.events.length, 0);
      const accounts = states.map((state) => `@${state.owner.username}`).join(', ');
      historyText.textContent = `Friend Watch saved ${changes} change${changes === 1 ? '' : 's'} and ${people} watched `
        + `${people === 1 ? 'person' : 'people'} for ${accounts} in Tampermonkey. Save them as a file to carry them into the app.`;
      history.hidden = false;
    }, () => {});
  }
  return Object.freeze({ render() {}, shown() {}, hidden() {}, snapshot: () => null, dispose() { disposed = true; } });
}

export function mountWatchPanel({ container, document, bridge, onStatus = () => {}, onUnseen = () => {}, now = () => Date.now() }) {
  if (!container || !bridge) throw new Error('mountWatchPanel needs a container and a bridge');
  const create = (tag, text = '', className = '') => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (text, className = 'button quiet') => {
    const node = create('button', text, className);
    node.type = 'button';
    return node;
  };
  const profileLink = (username) => {
    const link = create('a', `@${username}`);
    link.href = `https://www.instagram.com/${encodeURIComponent(username)}/`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  };

  const root = create('div', '', 'wt');
  const style = create('style', STYLE);
  const hero = create('section', '', 'card');
  const title = create('h2', 'Watch');
  const statusLine = create('p', 'Loading…', 'wt-status');
  statusLine.dataset.role = 'watch-status';
  const actions = create('div', '', 'wt-actions');
  const start = button('Start watching', 'button primary');
  start.dataset.role = 'watch-start';
  const check = button('Check now', 'button primary');
  check.dataset.role = 'watch-check';
  const dashboard = button('Open dashboard');
  dashboard.dataset.role = 'watch-dashboard';
  actions.append(start, check, dashboard);
  const liteNote = create('p', 'Watch is running in this tab, so it checks only while Instagram is open. '
    + 'The Insta Toolbox extension checks in the background with no tab open, and also catches unsent DMs.', 'wt-note');
  liteNote.dataset.role = 'watch-lite-note';
  const getExtension = create('a', 'How to add the extension');
  getExtension.href = 'https://github.com/cel3bi/Insta-Toolbox/blob/main/docs/INSTALLATION.md#insta-toolbox-app';
  getExtension.target = '_blank';
  getExtension.rel = 'noopener noreferrer';
  liteNote.append(document.createTextNode(' '), getExtension);
  statusLine.hidden = true;
  hero.append(title, statusLine, actions, liteNote);

  const feedCard = create('section', '', 'card');
  const feedHead = create('h3', 'Latest changes');
  const feed = create('ul', '', 'wt-list');
  feed.dataset.role = 'watch-feed';
  const feedActions = create('div', '', 'wt-actions');
  const seen = button('Mark all seen');
  seen.dataset.role = 'watch-seen';
  feedActions.append(seen);
  feedCard.append(feedHead, feed, feedActions);

  const peopleCard = create('section', '', 'card');
  const peopleHead = create('h3', 'Watching');
  const people = create('ul', '', 'wt-list');
  people.dataset.role = 'watch-people';
  const add = create('div', '', 'wt-add');
  const addLabel = create('label', 'Add someone from your followers or following');
  const addInput = create('input');
  addInput.type = 'search';
  addInput.autocomplete = 'off';
  addInput.placeholder = 'Search by username';
  addInput.dataset.role = 'watch-add-input';
  addInput.id = 'insta-toolbox-watch-add';
  addLabel.htmlFor = addInput.id;
  const matches = create('ul', '', 'wt-matches');
  matches.dataset.role = 'watch-matches';
  const limitNote = create('p', '', 'wt-note');
  add.append(addLabel, addInput, matches, limitNote);
  peopleCard.append(peopleHead, people, add);

  root.append(style, hero, feedCard, peopleCard);
  container.replaceChildren(root);

  let snapshot = null;
  let visible = false;
  let disposed = false;
  let rendering = null;

  async function act(task, done = '') {
    try {
      await task();
      if (done) onStatus(done);
    } catch (error) {
      onStatus(String(error?.message || error));
    }
    await render();
  }

  function drawFeed() {
    const items = visibleEvents(snapshot.events).slice(0, FEED_LIMIT);
    if (!items.length) {
      feed.replaceChildren(create('li', 'No changes yet. Watch compares each new read with the last one.', 'wt-note'));
      return;
    }
    feed.replaceChildren(...items.map((event) => {
      const item = create('li', '', 'wt-item');
      item.dataset.unseen = String(!event.seen);
      const text = create('span', '', 'wt-text');
      if (event.status === 'maybe') text.append(create('span', 'maybe', 'wt-chip'));
      for (const part of eventParts(event)) text.append(part.username ? profileLink(part.username) : document.createTextNode(part.text));
      const meta = create('span', ago(event.at, now()), 'wt-meta');
      item.append(text, meta);
      if (event.type === 'dm' && typeof event.message?.text === 'string' && event.message.text) {
        item.append(create('blockquote', event.message.text, 'wt-quote'));
      }
      return item;
    }));
  }

  function drawPeople() {
    people.replaceChildren(...snapshot.people.map((person) => {
      const item = create('li', '', 'wt-item');
      const name = create('span', '', 'wt-text');
      if (person.isOwner) name.append(document.createTextNode('You · '));
      name.append(profileLink(person.username));
      item.append(name, create('span', personLine(person, now()), 'wt-meta'));
      if (!person.isOwner) {
        const remove = button('Remove');
        remove.setAttribute('aria-label', `Stop watching @${person.username}`);
        remove.addEventListener('click', () => act(() => bridge.command('removePerson', { id: person.id }), `Stopped watching @${person.username}.`));
        item.append(remove);
      }
      return item;
    }));
    const settings = snapshot.meta.settings;
    const friends = snapshot.meta.people.length;
    const full = !settings.uncapped && friends >= settings.friendLimit;
    addInput.disabled = full || !snapshot.meta.owner;
    limitNote.textContent = !snapshot.meta.owner
      ? 'Your followers and following appear here after the first check.'
      : full ? `Watching ${friends} of ${settings.friendLimit}. Remove someone to add another.` : `Watching ${friends} of ${settings.uncapped ? 'unlimited' : settings.friendLimit}.`;
    drawMatches();
  }

  function drawMatches() {
    const term = addInput.value.trim().replace(/^@/, '').toLowerCase();
    if (!term || !snapshot) { matches.replaceChildren(); return; }
    const watched = new Set(snapshot.people.map((person) => person.id));
    const found = snapshot.directory.filter((entry) => !watched.has(entry.id) && entry.username.includes(term)).slice(0, MATCH_LIMIT);
    matches.replaceChildren(...found.map((entry) => {
      const item = create('li');
      const pick = button(`@${entry.username}`, '');
      pick.addEventListener('click', () => {
        addInput.value = '';
        void act(() => bridge.command('addPerson', { id: entry.id, username: entry.username }), `Watching @${entry.username}. Reading now.`);
      });
      item.append(pick);
      return item;
    }));
    if (!found.length) matches.replaceChildren(create('li', 'No match in your followers or following.', 'wt-note'));
  }

  async function render() {
    if (disposed) return;
    if (rendering) return rendering;
    rendering = (async () => {
      try {
        snapshot = await bridge.snapshot();
      } catch (error) {
        statusLine.textContent = String(error?.message || error);
        return;
      }
      if (disposed) return;
      const meta = snapshot.meta;
      statusLine.textContent = snapshot.statusText;
      start.hidden = meta.setupDone || bridge.kind === 'extension';
      check.hidden = !meta.setupDone;
      dashboard.hidden = bridge.kind !== 'extension';
      dashboard.textContent = meta.setupDone ? 'Open dashboard' : 'Finish setup';
      liteNote.hidden = bridge.kind !== 'lite';
      drawFeed();
      drawPeople();
      seen.disabled = !meta.unseen;
      onUnseen(meta.unseen || 0);
      if (visible && meta.unseen) await bridge.command('markSeen').catch(() => {});
    })();
    try { await rendering; } finally { rendering = null; }
  }

  start.addEventListener('click', () => act(() => bridge.command('completeSetup'), 'Watch is on. The first read takes a quiet baseline.'));
  check.addEventListener('click', () => act(() => bridge.command('checkNow'), 'Checking now.'));
  dashboard.addEventListener('click', () => act(() => bridge.openDashboard?.(snapshot?.meta?.setupDone ? 'feed' : 'setup')));
  seen.addEventListener('click', () => act(() => bridge.command('markSeen')));
  addInput.addEventListener('input', drawMatches);

  const unsubscribe = bridge.subscribe(() => { void render(); });
  const refresh = setInterval(() => { void render(); }, 30_000);
  void render();

  return Object.freeze({
    render,
    shown() { visible = true; void render(); },
    hidden() { visible = false; },
    snapshot: () => snapshot,
    dispose() { disposed = true; clearInterval(refresh); unsubscribe(); },
  });
}
