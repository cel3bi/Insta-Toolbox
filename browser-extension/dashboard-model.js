// Watch dashboard: the pure parts. Grouping, filters, wording, the settings
// patch and the setup checks live here, with no DOM and no chrome.* calls, so
// they run under node:test. dashboard.js does the DOM work and the messaging.

const MINUTE = 60_000;

export const SECTIONS = Object.freeze(['setup', 'feed', 'people', 'kept', 'log', 'live', 'unsend', 'mutual', 'instagram', 'settings']);
// Sections only the desktop app has.
export const DESKTOP_SECTIONS = Object.freeze(['live', 'unsend', 'mutual', 'instagram']);

// --- Settings vocabulary (mirrors extension/watch/scheduler.js and engine.js) ---

export const CADENCES = Object.freeze(['adaptive', 'fixed']);
export const FIXED_MINUTES = Object.freeze([15, 30, 60, 120, 360]);
export const DM_POLL_MINUTES = Object.freeze([2, 5, 15, 30]);
export const DM_SCOPES = Object.freeze(['all', 'one-to-one', 'chosen']);
export const KEEP_MODES = Object.freeze(['media', 'thumbnail', 'text', 'record']);
export const MEDIA_KEEP_MODES = Object.freeze(['media', 'thumbnail']);
export const TRACK_KEYS = Object.freeze(['yourLists', 'friendLists', 'dms', 'stories', 'posts']);
export const ALERT_FLAGS = Object.freeze(['notification', 'badge', 'sound', 'dailySummary']);
export const RETENTION_CHOICES = Object.freeze(['forever', 'year', 'custom']);
export const REQUESTS_PER_HOUR = Object.freeze({ min: 30, max: 1000 });
export const CUSTOM_DAYS = Object.freeze({ min: 1, max: 3650 });
export const DEFAULT_LOG_DAYS = 30;
export const DEFAULT_CUSTOM_DAYS = 90;
export const DM_QUERY_NAMES = Object.freeze(['PolarisDirectInboxQuery', 'IGDThreadDetailQuery']);
export const MEDIA_ORIGINS = Object.freeze(['https://*.cdninstagram.com/*', 'https://*.fbcdn.net/*']);
const LISTS = Object.freeze(['followers', 'following']);

export const TRACK_OPTIONS = Object.freeze([
  { key: 'yourLists', label: 'Your follows and followers' },
  { key: 'friendLists', label: 'Friends\' follows and followers' },
  { key: 'dms', label: 'Unsent DMs' },
  { key: 'stories', label: 'Deleted stories', hint: 'Stories from the people you watch.' },
  { key: 'posts', label: 'Fewer posts', hint: 'A post count went down: a post was deleted or archived.' },
]);

export const DM_SCOPE_OPTIONS = Object.freeze([
  { value: 'all', label: 'All chats' },
  { value: 'one-to-one', label: 'One-to-one chats only' },
  { value: 'chosen', label: 'Chosen chats' },
]);

export const KEEP_OPTIONS = Object.freeze([
  { value: 'media', label: 'Full media copy', hint: 'Text, plus a copy of photos and videos. Uses the most space.' },
  { value: 'thumbnail', label: 'Text plus thumbnail (recommended)', hint: 'Message text and a small preview image.' },
  { value: 'text', label: 'Text only', hint: 'Message text, no images.' },
  { value: 'record', label: 'Record only', hint: 'Who and when, without the message text.' },
]);

export const ALERT_OPTIONS = Object.freeze([
  { key: 'notification', label: 'Windows notification' },
  { key: 'badge', label: 'Toolbar badge', hint: 'The number of new changes on the Watch icon.' },
  { key: 'sound', label: 'Sound' },
  { key: 'dailySummary', label: 'Daily summary', hint: 'One notification a day with the last 24 hours of changes.' },
]);

export const RETENTION_OPTIONS = Object.freeze([
  { value: 'forever', label: 'Keep changes forever, and the detailed log for 30 days (recommended)' },
  { value: 'year', label: 'Keep changes for 1 year' },
  { value: 'custom', label: 'Keep changes for a number of days' },
]);

export const CADENCE_OPTIONS = Object.freeze([
  { value: 'adaptive', label: 'Adaptive (recommended)', hint: 'Your lists every 15 minutes. Each friend every hour, every 3 hours when a list has 500 or more accounts, or every 6 hours at 2,000 or more.' },
  { value: 'fixed', label: 'Fixed interval', hint: 'Everyone on the same interval.' },
]);

export const WIZARD_STEPS = Object.freeze([
  { id: 'account', title: 'Your Instagram account', intro: 'Watch reads Instagram as the account signed in to this browser.' },
  { id: 'people', title: 'Pick people to watch', intro: 'Pick people from your followers and following. You are always watched too.' },
  { id: 'track', title: 'What to watch', intro: 'Choose which changes Watch looks for.' },
  { id: 'keep', title: 'What to keep', intro: 'When a message is unsent or a story is deleted, Watch can keep what it saw before.' },
  { id: 'alerts', title: 'Alerts', intro: 'Choose how Watch tells you about changes.' },
  { id: 'retention', title: 'How long to keep changes', intro: 'Everything stays on this computer. Choose how long Watch keeps it.' },
  { id: 'cadence', title: 'How often to check', intro: 'Choose how often Watch reads Instagram.' },
  { id: 'background', title: 'After Chrome closes', intro: 'Watch checks while Chrome is open. It can also keep checking after you close Chrome.' },
  { id: 'import', title: 'Import from Friend Watch 4.7', intro: 'If you used Friend Watch in Insta Toolbox 4.7, you can bring its history here. This is optional.' },
  { id: 'desktop', title: 'Desktop app', intro: 'Watch can send each change to the Insta Toolbox desktop app too. This is optional.' },
]);

// --- Hosts: the extension's worker, or the Insta Toolbox desktop app ---
//
// The desktop app loads this same page in its Watch window. Its steps and
// words differ where the extension talks about Chrome: setup signs in
// through the app's own Instagram tab, "After Chrome closes" becomes
// Start with Windows (Open at login on macOS), the desktop mirror step is
// gone, and updates install themselves.

export const HOST_KINDS = Object.freeze(['extension', 'desktop']);

export function hostKind(value) {
  return value === 'desktop' ? 'desktop' : 'extension';
}

const isMac = (platform) => platform === 'darwin';

export function loginItemTitle(platform) {
  return isMac(platform) ? 'Open at login' : 'Start with Windows';
}

function desktopBackgroundHint(platform) {
  const tray = isMac(platform) ? 'menu bar' : 'tray';
  return `Insta Toolbox starts in the ${tray} when you sign in, so Watch keeps checking. Closing the window keeps it running in the ${tray}.`;
}

export function wizardStepsFor(kind = 'extension', platform = '') {
  if (hostKind(kind) !== 'desktop') return WIZARD_STEPS;
  return Object.freeze(WIZARD_STEPS.filter((step) => step.id !== 'desktop').map((step) => {
    if (step.id === 'account') {
      return Object.freeze({ ...step, intro: 'Watch reads Instagram as the account signed in to the app\'s Instagram tab.' });
    }
    if (step.id === 'background') {
      return Object.freeze({
        ...step,
        title: loginItemTitle(platform),
        intro: 'Watch checks while Insta Toolbox is running, even with its window closed.',
      });
    }
    return step;
  }));
}

// The words that differ by host, over the shared TEXT.
export function hostText(kind = 'extension', platform = '') {
  if (hostKind(kind) !== 'desktop') return TEXT;
  // The extension's permission and mirror words have no place in the app.
  const { desktopDenied: _denied, desktopNeedsApp: _needsApp, ...shared } = TEXT;
  return Object.freeze({
    ...shared,
    noOwner: 'Sign in to Instagram in the app\'s Instagram tab. Instagram may treat this as a new device and email you or ask for a code once.',
    dmNotReady: 'DM tracking starts after you open your Instagram inbox once in the Instagram tab.',
    mediaDenied: 'Photos from Instagram could not be saved, so Watch keeps text only.',
    backgroundDenied: `Insta Toolbox could not turn on ${loginItemTitle(platform)}.`,
    backgroundHint: desktopBackgroundHint(platform),
    noExtension: 'Watch is not running. Restart Insta Toolbox.',
    exportSaved: 'Export ready. Choose where to save it.',
    logSaved: 'Log ready. Choose where to save it.',
  });
}

// The "Start with Windows" or "After Chrome closes" control.
export function backgroundSetting(kind = 'extension', platform = '') {
  if (hostKind(kind) === 'desktop') {
    const label = `${loginItemTitle(platform)} (in the ${isMac(platform) ? 'menu bar' : 'tray'})`;
    return { title: loginItemTitle(platform), label, hint: desktopBackgroundHint(platform) };
  }
  return { title: 'After Chrome closes', label: 'Keep checking after Chrome closes', hint: TEXT.backgroundHint };
}

export function updateSetting(kind = 'extension', platform = '') {
  if (hostKind(kind) !== 'desktop') {
    return { label: 'Check for a new version once a day', hint: 'Asks GitHub for the latest release number. Nothing about you or your account is sent.' };
  }
  // Unsigned macOS builds cannot install updates themselves.
  if (isMac(platform)) {
    return { label: 'Check for updates', hint: 'Asks GitHub for the latest release when Insta Toolbox starts and every 6 hours, and tells you when one is out. Nothing about you or your account is sent.' };
  }
  return {
    label: 'Install updates automatically',
    hint: 'Insta Toolbox checks GitHub when it starts and every 6 hours, downloads a new version in the background and installs it when you restart. Nothing about you or your account is sent.',
  };
}

export function alertOptionsFor(kind = 'extension', platform = '') {
  if (hostKind(kind) !== 'desktop') return ALERT_OPTIONS;
  // The app has no toolbar badge; the window title and the tray show the count.
  return Object.freeze(ALERT_OPTIONS.filter((option) => option.key !== 'badge').map((option) => (
    option.key === 'notification' && isMac(platform) ? Object.freeze({ ...option, label: 'Notification' }) : option
  )));
}

export function keepOptionsFor(kind = 'extension') {
  if (hostKind(kind) !== 'desktop') return KEEP_OPTIONS;
  // The app keeps photo copies; videos keep their text and a record.
  return Object.freeze(KEEP_OPTIONS.map((option) => (
    option.value === 'media' ? Object.freeze({ ...option, hint: 'Text, plus a full copy of photos. Uses the most space.' }) : option
  )));
}

// What the update banner shows. The extension explains how to update by
// hand; the desktop app says when an update is ready to install, or, where
// it cannot install one itself, links to the release on GitHub.
export function updateBanner(update, kind = 'extension') {
  if (!update || typeof update !== 'object') return { show: false };
  const href = /^https:\/\/github\.com\//.test(String(update.download || '')) ? update.download : null;
  if (hostKind(kind) !== 'desktop') {
    if (!update.available) return { show: false };
    return { show: true, mode: 'steps', title: `Insta Toolbox ${update.latest} is available (you have ${update.version}).`, href };
  }
  const latest = /^\d+\.\d+\.\d+$/.test(String(update.latest || '')) ? update.latest : '';
  if (update.ready && latest) {
    return { show: true, mode: 'restart', title: `Insta Toolbox ${latest} is ready — it installs when you restart.` };
  }
  // Still downloading in the background: nothing to do yet.
  if (!update.available || !latest || !href) return { show: false };
  return { show: true, mode: 'link', title: `Insta Toolbox ${latest} is available (you have ${update.version}).`, href };
}

export const FEED_FILTERS = Object.freeze([
  { id: 'all', label: 'All' },
  { id: 'you', label: 'You' },
  { id: 'friends', label: 'Friends' },
  { id: 'dms', label: 'DMs' },
  { id: 'deletions', label: 'Deletions' },
]);

// --- Copy used in more than one place ---

export const TEXT = Object.freeze({
  feedEmpty: 'No changes yet. Watch compares each new read with the last one.',
  feedFilterEmpty: 'No changes of this kind yet.',
  feedOlder: 'Older changes are saved but not shown here. Export all from Settings to see them.',
  maybeTip: 'The next read will confirm this or drop it.',
  keptEmpty: 'Nothing kept yet.',
  keptNoMatch: 'Nothing matches your search.',
  feedNoMatch: 'No changes match your search.',
  testNotificationSent: 'Test notification sent. If it doesn\'t show, notifications may be off for this app in your system settings.',
  followBackNote: 'From your own followers and following, as Watch last read them. This takes no extra requests.',
  keptNote: 'Watch can\'t catch a message that was sent and unsent between two DM checks.',
  logEmpty: 'Nothing logged yet. Each check adds a row here.',
  noOwner: 'Open Instagram in this browser and sign in, then come back.',
  ownerOnFirstCheck: 'Watch learns your account on its first check, which starts when you finish setup. You can carry on.',
  noPeople: 'Watch learns your account on its first check.',
  directoryEmpty: 'Your followers and following show here after Watch reads your lists. You can add people later from People.',
  dmNotReady: 'DM tracking starts after you open your Instagram inbox once in this browser.',
  dmReady: 'DM tracking is ready.',
  noThreads: 'Chats show here after Watch first reads your inbox.',
  mediaDenied: 'Chrome did not allow loading images from Instagram, so Watch keeps text only.',
  backgroundDenied: 'Chrome did not allow it, so Watch stops when Chrome closes.',
  backgroundHint: 'Chrome then stays running in the tray and starts with Windows. To stop it, quit Chrome from the tray icon.',
  desktopDenied: 'Chrome did not allow connecting to the desktop app.',
  desktopNeedsApp: 'This needs the Insta Toolbox desktop app installed on this computer.',
  notConnected: 'Watch did not answer. Try again in a moment.',
  noExtension: 'Open this page from the Insta Toolbox extension.',
  importHint: 'Use the file from "Download Friend Watch history" in the Tampermonkey Watch tab, or from 4.7\'s "Download changes" button.',
  notJson: 'That file is not a JSON file.',
  clearHint: 'This deletes every change, list and setting Watch has saved. It can\'t be undone.',
  exportSaved: 'Export saved to your downloads.',
  logSaved: 'Log saved to your downloads.',
});

// --- Small helpers ---

const isBool = (value) => typeof value === 'boolean';

function toInt(value) {
  if (value === null || value === undefined || value === '' || isBool(value)) return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

const pad = (number) => String(number).padStart(2, '0');

export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

export function cleanUsername(value) {
  const name = String(value ?? '').trim().replace(/^@/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(name) ? name : '';
}

export function profileUrl(username) {
  const name = cleanUsername(username);
  return name ? `https://www.instagram.com/${name}/` : null;
}

export function getPath(object, path) {
  return String(path).split('.').reduce((value, key) => (value == null ? undefined : value[key]), object);
}

// Returns a copy of `object` with `path` set to `value`.
export function setPath(object, path, value) {
  const [key, ...rest] = String(path).split('.');
  const base = object && typeof object === 'object' ? object : {};
  if (!rest.length) return { ...base, [key]: value };
  return { ...base, [key]: setPath(base[key], rest.join('.'), value) };
}

function normalizeQuery(query) {
  return String(query || '').trim().toLowerCase().replace(/^@/, '');
}

// Newest first; among equal times, the later-saved one first.
function newestFirst(items) {
  return items
    .map((item, index) => [item, index])
    .sort((a, b) => (Number(b[0].at) || 0) - (Number(a[0].at) || 0) || b[1] - a[1])
    .map(([item]) => item);
}

// --- Sections ---

export function sectionFromHash(hash, setupDone, kind = 'extension') {
  const name = String(hash || '').replace(/^#/, '').trim().toLowerCase();
  if (SECTIONS.includes(name) && (hostKind(kind) === 'desktop' || !DESKTOP_SECTIONS.includes(name))) return name;
  return setupDone ? 'feed' : 'setup';
}

// --- Times ---

export function dayKey(at) {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dayLabel(at, now = Date.now(), locale = undefined) {
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const key = dayKey(at);
  if (key === dayKey(today)) return 'Today';
  if (key === dayKey(yesterday)) return 'Yesterday';
  const date = new Date(at);
  const sameYear = date.getFullYear() === today.getFullYear();
  return date.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function formatTime(at, locale = undefined) {
  return new Date(at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

export function formatDate(at, locale = undefined) {
  return new Date(at).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
}

// A time on today's rows; a short date and time on older ones.
export function formatWhen(at, now = Date.now(), locale = undefined) {
  if (dayKey(at) === dayKey(now)) return formatTime(at, locale);
  return new Date(at).toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function formatAgo(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return 'never';
  const minutes = Math.floor((now - at) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

export function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < MINUTE) return `${(value / 1000).toFixed(1)} s`;
  return `${Math.round(value / MINUTE)} min`;
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function minutesLabel(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

export function hourLabel(hour, locale = undefined) {
  return new Date(2000, 0, 1, hour).toLocaleTimeString(locale, { hour: 'numeric' });
}

export function formatHours(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return '';
  if (hours < 1) return plural(Math.max(1, Math.round(hours * 60)), 'minute');
  const rounded = Math.round(hours * 10) / 10;
  return rounded === 1 ? '1 hour' : `${rounded} hours`;
}

// --- Feed ---

export function isDropped(event) {
  return event?.status === 'dropped';
}

// Dropped "maybe" changes never reach the feed; the log keeps a note.
export function feedEvents(events) {
  return (Array.isArray(events) ? events : []).filter((event) => event && !isDropped(event));
}

export function matchesFilter(event, filter = 'all') {
  switch (filter) {
    case 'you': return event.type === 'follow' && event.subject?.isOwner === true;
    case 'friends': return event.type === 'follow' && event.subject?.isOwner !== true;
    case 'dms': return event.type === 'dm';
    case 'deletions': return (event.type === 'dm' && event.change === 'unsent')
      || (event.type === 'story' && event.change === 'deleted')
      || (event.type === 'post' && event.change === 'fewer-posts');
    default: return true;
  }
}

export function filterEvents(events, filter = 'all', query = '') {
  const needle = normalizeQuery(query);
  return newestFirst(feedEvents(events).filter((event) => matchesFilter(event, filter)
    && (!needle || eventSearchText(event).includes(needle))));
}

// [{ key, label, events }] newest day first, newest event first in each day.
export function groupByDay(events, { now = Date.now(), locale = undefined } = {}) {
  const groups = [];
  const byKey = new Map();
  for (const event of newestFirst(events || [])) {
    const key = dayKey(event.at);
    let group = byKey.get(key);
    if (!group) {
      group = { key, label: dayLabel(event.at, now, locale), events: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.events.push(event);
  }
  return groups;
}

// Usernames worth a profile link: the friend whose list changed, then the
// account that changed. Never the old name of a renamed account.
export function eventPeople(event) {
  const names = [];
  const add = (value) => {
    const name = cleanUsername(value);
    if (name && !names.includes(name)) names.push(name);
  };
  if (event?.type === 'follow' && event.subject && event.subject.isOwner !== true) add(event.subject.username);
  add(event?.account?.username);
  return names;
}

// What kind of change a row shows, for its icon.
export function eventKind(event) {
  if (event?.type === 'dm') return 'unsent';
  if (event?.type === 'story') return 'story';
  if (event?.type === 'post') return 'posts';
  if (event?.type === 'account') return 'back';
  if (event?.change === 'renamed') return 'renamed';
  if (event?.classification === 'unavailable') return 'gone';
  if (event?.status === 'maybe') return 'maybe';
  return event?.change === 'added' ? 'added' : 'removed';
}

// The row text: the maybe tag already says "maybe", so the prefix goes.
export function eventDisplayText(event) {
  const text = String(event?.text || '');
  return event?.status === 'maybe' ? text.replace(/^Maybe:\s*/, '') : text;
}

// Splits text into plain parts and @username mentions (for inline links).
export function splitMentions(text) {
  const parts = [];
  let last = 0;
  for (const match of String(text || '').matchAll(/@([a-z0-9._]{1,30})/g)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ username: match[1] });
    last = match.index + match[0].length;
  }
  if (last < String(text || '').length) parts.push({ text: text.slice(last) });
  return parts;
}

export function keptText(event) {
  if (event?.type !== 'dm' || !event.message) return null;
  const text = event.message.text;
  return typeof text === 'string' && text.length ? text : null;
}

export function isKept(event) {
  return (event?.type === 'dm' && event.change === 'unsent')
    || (event?.type === 'story' && event.change === 'deleted')
    || (event?.type === 'post' && event.change === 'fewer-posts');
}

function eventSearchText(event) {
  return [event.text, keptText(event), event.account?.username, event.account?.previousUsername, event.subject?.username]
    .filter((part) => typeof part === 'string' && part).join('\n').toLowerCase();
}

export function keptEvents(events, query = '') {
  const needle = normalizeQuery(query);
  return newestFirst(feedEvents(events).filter(isKept).filter((event) => !needle || eventSearchText(event).includes(needle)));
}

export function unseenText(count) {
  return count > 0 ? `${count} new` : '';
}

// --- People ---

export function searchDirectory(directory, query = '', { exclude = [], limit = 20 } = {}) {
  const needle = normalizeQuery(query);
  const skip = new Set(exclude);
  const rows = (Array.isArray(directory) ? directory : [])
    .filter((entry) => entry && entry.id && cleanUsername(entry.username) && !skip.has(entry.id));
  const matched = needle ? rows.filter((entry) => entry.username.toLowerCase().includes(needle)) : rows;
  // Typed: names that start with the text first. Untyped: mutual follows
  // first, since those are most likely the friends worth watching.
  const rank = (entry) => (needle
    ? (entry.username.toLowerCase().startsWith(needle) ? 0 : 1)
    : (entry.followers && entry.following ? 0 : 1));
  return [...matched]
    .sort((a, b) => rank(a) - rank(b) || a.username.localeCompare(b.username))
    .slice(0, limit);
}

// Who doesn't follow you back, and whom you don't follow back, from the
// owner's own lists in the snapshot directory. Null until both lists have
// had a whole read, since half a picture would list everyone.
export function followBack(people, directory, { locale = undefined } = {}) {
  const owner = (Array.isArray(people) ? people : []).find((person) => person?.isOwner);
  if (!owner || !LISTS.every((list) => Number.isFinite(owner.counts?.[list]))) return null;
  const rows = (Array.isArray(directory) ? directory : []).filter((entry) => entry?.id && cleanUsername(entry.username));
  const status = owner.status || {};
  const hidden = LISTS.reduce((sum, list) => sum + (Number(status[list]?.hidden) || 0), 0);
  const mutualRows = rows.filter((entry) => entry.followers && entry.following);
  const mutual = mutualRows.length;
  return {
    notFollowingBack: rows.filter((entry) => entry.following && !entry.followers),
    notFollowedBack: rows.filter((entry) => entry.followers && !entry.following),
    mutual,
    mutualRows,
    mutualText: `${mutual.toLocaleString(locale)} mutual follow${mutual === 1 ? '' : 's'}.`,
    hiddenText: hidden
      ? `Instagram hides ${hidden.toLocaleString(locale)} account${hidden === 1 ? '' : 's'} from your lists, so a few names here may be wrong.`
      : '',
  };
}

export function relationText(entry) {
  if (entry?.followers && entry?.following) return 'Follows you. You follow them.';
  if (entry?.followers) return 'Follows you.';
  if (entry?.following) return 'You follow them.';
  return '';
}

export function limitInfo(meta) {
  const count = Array.isArray(meta?.people) ? meta.people.length : 0;
  const limit = meta?.settings?.friendLimit || 10;
  const uncapped = meta?.settings?.uncapped === true;
  return {
    count,
    limit,
    uncapped,
    full: !uncapped && count >= limit,
    text: uncapped ? `Watching ${plural(count, 'person', 'people')}. No limit.` : `Watching ${count} of ${limit} people.`,
  };
}

// The "unlimited" pop-up estimates a list twice the default size.
export function uncapEstimateCount(peopleCount, limit = 10) {
  return Math.max(limit * 2, (Number(peopleCount) || 0) + 1);
}

export function uncapMessage(count, hours) {
  const risk = 'More people means more requests to Instagram, which raises the chance it asks Watch to slow down.';
  const every = formatHours(hours);
  return every ? `With ${count} people, each friend would be read about every ${every}. ${risk}` : risk;
}

export const PARTIAL_WORDS = Object.freeze({
  withheld: 'Instagram held some accounts back',
  'instagram-limited': 'Instagram cut the list short',
  'stopped-early': 'the read stopped early',
  'union-unstable': 'the list kept changing between passes',
});

const listWord = (list, count) => (list === 'followers' ? (count === 1 ? 'follower' : 'followers') : 'following');
const listTitle = (list) => (list === 'followers' ? 'Followers' : 'Following');

export function personSummary(person, { now = Date.now(), locale = undefined } = {}) {
  const status = person?.status || {};
  // Lists Instagram does not show you (a private account you don't follow).
  const notShown = LISTS.filter((list) => status[list]?.reason === 'not-shown');
  // `counts` come from a whole read. Without one, the last read gives a floor.
  const counts = LISTS.filter((list) => !notShown.includes(list)).map((list) => {
    const whole = person?.counts?.[list];
    if (Number.isFinite(whole)) return `${whole.toLocaleString(locale)} ${listWord(list, whole)}`;
    const read = status[list];
    if (!Number.isFinite(read?.count)) return null;
    return `${read.whole ? '' : 'at least '}${read.count.toLocaleString(locale)} ${listWord(list, read.count)}`;
  }).filter(Boolean);
  const times = LISTS.map((list) => status[list]?.at).filter(Number.isFinite);
  const hidden = LISTS.reduce((sum, list) => sum + (Number(status[list]?.hidden) || 0), 0);
  const waiting = Number(status.waiting?.until) > now
    ? ` Paused to save requests for your own lists and DMs; continues around ${formatTime(status.waiting.until, locale)}.` : '';
  const readText = (times.length
    ? `Read ${formatAgo(Math.max(...times), now)}.${hidden ? ` Instagram hides ${hidden.toLocaleString(locale)} account${hidden === 1 ? '' : 's'} from these lists.` : ''}`
    : '') + waiting;
  const partialList = LISTS.find((list) => status[list] && status[list].whole === false && !notShown.includes(list));
  const why = partialList ? PARTIAL_WORDS[status[partialList].reason] : '';
  const error = status.error;
  return {
    countsText: counts.length ? counts.join(' · ') : (error?.text || notShown.length ? '' : readingText(status.reading, locale) || 'Waiting for the first read.'),
    progressText: counts.length ? readingText(status.reading, locale) : '',
    readText,
    partialNote: [
      notShown.length ? notShownText(notShown) : '',
      partialList ? `${listTitle(partialList)} was a partial read${why ? ` (${why})` : ''}, so nobody is marked as removed from it.` : '',
    ].filter(Boolean).join(' '),
    errorText: error?.text ? `${LISTS.includes(error.list) ? `${listTitle(error.list)}: ` : ''}${error.text} Will retry.` : '',
    unavailableText: status.profile?.exists === false ? 'Instagram says this account is not available.' : '',
  };
}

// A long list read in steps, one pass per check.
export function readingText(reading, locale = undefined) {
  if (!reading || !LISTS.includes(reading.list)) return '';
  const seen = Number(reading.seen) || 0;
  return `Reading ${reading.list === 'followers' ? 'followers' : 'following'} in steps to spare requests: pass ${Number(reading.pass) || 1}, ${seen.toLocaleString(locale)} account${seen === 1 ? '' : 's'} so far.`;
}

export function notShownText(lists) {
  const which = lists.length === 2 ? 'their followers or following' : `their ${lists[0]}`;
  return `Instagram doesn't show you ${which} (a private account you don't follow, for example), so Watch can't track ${lists.length === 2 ? 'them' : 'it'}.`;
}

export function unavailableRows(unavailable, { now = Date.now(), locale = undefined } = {}) {
  return Object.entries(unavailable || {})
    .map(([id, entry]) => ({
      id,
      username: cleanUsername(entry?.username),
      text: [
        Number.isFinite(entry?.since) ? `Unavailable since ${formatDate(entry.since, locale)}.` : '',
        Number.isFinite(entry?.checkedAt) ? `Last checked ${formatAgo(entry.checkedAt, now)}.` : '',
      ].filter(Boolean).join(' '),
      since: Number(entry?.since) || 0,
    }))
    .sort((a, b) => b.since - a.since);
}

export function threadLabel(thread) {
  const names = (thread?.users || []).map((user) => cleanUsername(user?.username)).filter(Boolean).map((name) => `@${name}`);
  const who = names.length ? names.join(', ') : 'Unnamed chat';
  return thread?.isGroup ? `${who} (group)` : who;
}

export function dmTrackingReady(meta) {
  const queries = meta?.queries || {};
  return DM_QUERY_NAMES.every((name) => Boolean(queries[name]));
}

// --- Settings ---

export function retentionFromChoice(choice, customDays) {
  if (choice === 'forever') return { feedDays: null, logDays: DEFAULT_LOG_DAYS };
  if (choice === 'year') return { feedDays: 365, logDays: DEFAULT_LOG_DAYS };
  if (choice === 'custom') {
    const days = toInt(customDays);
    if (days === null || days < CUSTOM_DAYS.min || days > CUSTOM_DAYS.max) return null;
    return { feedDays: days, logDays: Math.min(days, DEFAULT_LOG_DAYS) };
  }
  return null;
}

export function retentionChoice(retention) {
  const feedDays = retention?.feedDays;
  if (feedDays === null || feedDays === undefined) return 'forever';
  if (feedDays === 365) return 'year';
  return 'custom';
}

// Cleans a full or partial set of choices into an `updateSettings` patch.
// Unknown keys and out-of-range values are left out, so the worker keeps its
// current value for them. Wizard-only fields (retentionChoice, customDays)
// become `retention`.
export function buildSettingsPatch(choices = {}) {
  const patch = {};
  if (!choices || typeof choices !== 'object') return patch;
  if (CADENCES.includes(choices.cadence)) patch.cadence = choices.cadence;
  const fixed = toInt(choices.fixedMinutes);
  if (FIXED_MINUTES.includes(fixed)) patch.fixedMinutes = fixed;
  if (choices.track && typeof choices.track === 'object') {
    const track = {};
    for (const key of TRACK_KEYS) if (isBool(choices.track[key])) track[key] = choices.track[key];
    if (Object.keys(track).length) patch.track = track;
  }
  const poll = toInt(choices.dmPollMinutes);
  if (DM_POLL_MINUTES.includes(poll)) patch.dmPollMinutes = poll;
  if (DM_SCOPES.includes(choices.dmScope)) patch.dmScope = choices.dmScope;
  if (Array.isArray(choices.dmChosen)) {
    patch.dmChosen = [...new Set(choices.dmChosen.map(String).filter((id) => /^[A-Za-z0-9_:-]{1,64}$/.test(id)))];
  }
  if (KEEP_MODES.includes(choices.keep)) patch.keep = choices.keep;
  if (isBool(choices.updateCheck)) patch.updateCheck = choices.updateCheck;
  if (isBool(choices.uncapped)) patch.uncapped = choices.uncapped;
  const perHour = toInt(choices.requestsPerHour);
  if (perHour !== null && perHour >= REQUESTS_PER_HOUR.min && perHour <= REQUESTS_PER_HOUR.max) patch.requestsPerHour = perHour;
  if (choices.retentionChoice !== undefined) {
    const retention = retentionFromChoice(choices.retentionChoice, choices.customDays);
    if (retention) patch.retention = retention;
  } else if (choices.retention && typeof choices.retention === 'object') {
    const retention = {};
    const { feedDays, logDays } = choices.retention;
    if (feedDays === null) retention.feedDays = null;
    else if (toInt(feedDays) !== null && toInt(feedDays) >= CUSTOM_DAYS.min && toInt(feedDays) <= CUSTOM_DAYS.max) retention.feedDays = toInt(feedDays);
    if (toInt(logDays) !== null && toInt(logDays) >= CUSTOM_DAYS.min && toInt(logDays) <= CUSTOM_DAYS.max) retention.logDays = toInt(logDays);
    if (Object.keys(retention).length) patch.retention = retention;
  }
  if (choices.alerts && typeof choices.alerts === 'object') {
    const alerts = {};
    for (const key of ALERT_FLAGS) if (isBool(choices.alerts[key])) alerts[key] = choices.alerts[key];
    const hour = toInt(choices.alerts.summaryHour);
    if (hour !== null && hour >= 0 && hour <= 23) alerts.summaryHour = hour;
    if (Object.keys(alerts).length) patch.alerts = alerts;
  }
  if (isBool(choices.runWhenChromeClosed)) patch.runWhenChromeClosed = choices.runWhenChromeClosed;
  if (isBool(choices.desktopMirror)) patch.desktopMirror = choices.desktopMirror;
  return patch;
}

// The patch for one control in Settings, or null when the value is not valid.
export function settingPatch(path, value, settings = {}) {
  let patch;
  if (path === 'retentionChoice') {
    const current = settings?.retention?.feedDays;
    const days = Number.isInteger(current) && current !== 365 ? current : DEFAULT_CUSTOM_DAYS;
    patch = buildSettingsPatch({ retentionChoice: value, customDays: days });
  } else if (path === 'customDays') {
    patch = buildSettingsPatch({ retentionChoice: 'custom', customDays: value });
  } else {
    patch = buildSettingsPatch(setPath({}, path, value));
  }
  return Object.keys(patch).length ? patch : null;
}

export function settingError(path) {
  if (path === 'requestsPerHour') return `Enter a whole number from ${REQUESTS_PER_HOUR.min} to ${REQUESTS_PER_HOUR.max}.`;
  if (path === 'customDays') return `Enter a whole number of days from ${CUSTOM_DAYS.min} to ${CUSTOM_DAYS.max}.`;
  return 'That value can\'t be saved.';
}

// The same merge the worker does, for showing a change before it is saved.
export function mergeSettings(settings, patch) {
  const base = settings || {};
  const next = { ...base, ...patch };
  for (const key of ['track', 'retention', 'alerts']) next[key] = { ...(base[key] || {}), ...(patch?.[key] || {}) };
  return next;
}

// --- Setup wizard ---

// `kind` and `setupDone` pick the host's defaults: in the desktop app, Start
// with Windows is on for a first setup, and there is no desktop mirror.
export function wizardDraft(settings = {}, { kind = 'extension', setupDone = false } = {}) {
  const retention = settings.retention || {};
  const choice = retentionChoice(retention);
  if (hostKind(kind) === 'desktop') {
    const { desktopMirror: _mirror, ...draft } = wizardDraft(settings);
    return { ...draft, runWhenChromeClosed: setupDone ? settings.runWhenChromeClosed === true : true };
  }
  return {
    cadence: CADENCES.includes(settings.cadence) ? settings.cadence : 'adaptive',
    fixedMinutes: FIXED_MINUTES.includes(settings.fixedMinutes) ? settings.fixedMinutes : 30,
    track: { yourLists: true, friendLists: true, dms: true, stories: true, posts: true, ...(settings.track || {}) },
    dmPollMinutes: DM_POLL_MINUTES.includes(settings.dmPollMinutes) ? settings.dmPollMinutes : 5,
    dmScope: DM_SCOPES.includes(settings.dmScope) ? settings.dmScope : 'all',
    dmChosen: Array.isArray(settings.dmChosen) ? [...settings.dmChosen] : [],
    keep: KEEP_MODES.includes(settings.keep) ? settings.keep : 'thumbnail',
    alerts: { notification: true, badge: true, sound: false, dailySummary: false, summaryHour: 20, ...(settings.alerts || {}) },
    retentionChoice: choice,
    customDays: choice === 'custom' && Number.isInteger(retention.feedDays) ? retention.feedDays : DEFAULT_CUSTOM_DAYS,
    runWhenChromeClosed: settings.runWhenChromeClosed === true,
    desktopMirror: settings.desktopMirror === true,
  };
}

const OK = Object.freeze({ ok: true, message: '' });
const fail = (message) => ({ ok: false, message });

export function validateWizardStep(stepId, draft = {}, context = {}) {
  switch (stepId) {
    case 'people': {
      const { peopleCount = 0, limit = 10, uncapped = false } = context;
      if (!uncapped && peopleCount > limit) return fail(`Watch follows up to ${limit} people. Remove some, or lift the limit.`);
      return OK;
    }
    case 'track': {
      const track = draft.track || {};
      if (!TRACK_KEYS.some((key) => track[key] === true)) return fail('Pick at least one thing to watch.');
      if (track.dms && !DM_SCOPES.includes(draft.dmScope)) return fail('Pick which chats to watch.');
      if (track.dms && draft.dmScope === 'chosen' && !(draft.dmChosen || []).length) return fail('Pick at least one chat, or choose another option.');
      return OK;
    }
    case 'keep':
      return KEEP_MODES.includes(draft.keep) ? OK : fail('Pick what to keep.');
    case 'alerts': {
      const alerts = draft.alerts || {};
      if (alerts.dailySummary) {
        const hour = toInt(alerts.summaryHour);
        if (hour === null || hour < 0 || hour > 23) return fail('Pick an hour for the daily summary.');
      }
      return OK;
    }
    case 'retention':
      if (!RETENTION_CHOICES.includes(draft.retentionChoice)) return fail('Pick how long to keep changes.');
      if (!retentionFromChoice(draft.retentionChoice, draft.customDays)) return fail(settingError('customDays'));
      return OK;
    case 'cadence':
      if (!CADENCES.includes(draft.cadence)) return fail('Pick how often to check.');
      if (draft.cadence === 'fixed' && !FIXED_MINUTES.includes(toInt(draft.fixedMinutes))) return fail('Pick an interval.');
      if (!DM_POLL_MINUTES.includes(toInt(draft.dmPollMinutes))) return fail('Pick how often to check DMs.');
      return OK;
    default:
      return OK;
  }
}

// The first step that does not pass, or { ok: true }. `context.kind` and
// `context.platform` pick the host's steps.
export function validateWizard(draft, context = {}) {
  for (const [index, step] of wizardStepsFor(context.kind, context.platform).entries()) {
    const result = validateWizardStep(step.id, draft, context);
    if (!result.ok) return { ok: false, step: index, message: result.message };
  }
  return { ok: true, step: -1, message: '' };
}

// --- Log ---

const ERROR_WORDS = Object.freeze({
  'rate-limited': 'Instagram asked to slow down.',
  'signed-out': 'Signed out of Instagram.',
  challenge: 'Instagram wants you to confirm your account in the app.',
  'account-changed': 'A different account is signed in.',
  budget: 'Hourly request limit reached.',
  'not-found': 'Account not found.',
  'route-unavailable': 'Instagram no longer serves this read.',
  'query-unknown': 'Waiting to learn Instagram\'s current request IDs.',
  timeout: 'Instagram took too long to answer.',
  network: 'Network error.',
  aborted: 'Stopped.',
  'blocked-request': 'Request blocked by Watch safety rules.',
  'instagram-error': 'Instagram returned an error.',
  'invalid-response': 'Instagram returned something unexpected.',
});

export function outcomeText(outcome) {
  if (outcome === 'ok') return 'Done';
  return ERROR_WORDS[outcome] || ERROR_WORDS['invalid-response'];
}

// `people` is snapshot.people (you first, with isOwner); `unavailable` is meta.unavailable.
export function jobName(job, { people = [], unavailable = {} } = {}) {
  const key = String(job || '');
  const split = key.indexOf(':');
  const type = split < 0 ? key : key.slice(0, split);
  const id = split < 0 ? '' : key.slice(split + 1);
  const person = (people || []).find((entry) => entry && entry.id === id);
  const name = person && !person.isOwner && cleanUsername(person.username) ? `@${cleanUsername(person.username)}` : '';
  switch (type) {
    case 'lists':
      if (person?.isOwner) return 'Your follows and followers';
      return name ? `${name}'s follows and followers` : 'Follows and followers';
    case 'dm-inbox': return 'DM inbox';
    case 'dm-thread': return 'One DM chat';
    case 'stories': return 'Stories';
    case 'profile': return name ? `${name}'s post count` : 'Post count';
    case 'classify': return 'Checking a removed account';
    case 'recheck': {
      const username = cleanUsername(unavailable?.[id]?.username);
      return username ? `Rechecking @${username}` : 'Rechecking an unavailable account';
    }
    default: return 'Check';
  }
}

export function summarizeLog(log, context = {}) {
  return newestFirst((Array.isArray(log) ? log : []).filter((entry) => entry?.kind === 'job').map((entry) => ({
    kind: 'job',
    at: entry.at,
    name: jobName(entry.job, context),
    ok: entry.outcome === 'ok',
    outcomeText: outcomeText(entry.outcome),
    duration: formatDuration(entry.ms),
  })));
}

export function requestRows(log) {
  return newestFirst((Array.isArray(log) ? log : []).filter((entry) => entry?.kind === 'request').map((entry) => ({
    kind: 'request',
    at: entry.at,
    name: `${entry.method || 'GET'} ${entry.route || ''}`.trim(),
    ok: entry.outcome === 'ok',
    detail: [
      entry.label || '',
      entry.status === null || entry.status === undefined ? 'no answer' : String(entry.status),
      formatDuration(entry.ms),
      formatBytes(entry.bytes),
      outcomeText(entry.outcome),
    ].filter(Boolean).join(' · '),
  })));
}

export function droppedRows(events) {
  return newestFirst((Array.isArray(events) ? events : []).filter(isDropped).map((event) => ({
    kind: 'dropped',
    at: Number.isFinite(event.droppedAt) ? event.droppedAt : event.at,
    name: `Maybe dropped: ${String(event.text || '').replace(/^Maybe: /, '')}`,
    ok: true,
  })));
}

// One row per check by default; every request when `showRequests` is on.
export function logRows(snapshot = {}, { showRequests = false } = {}) {
  const context = { people: snapshot.people || [], unavailable: snapshot.meta?.unavailable || {} };
  const rows = [...summarizeLog(snapshot.log, context), ...droppedRows(snapshot.events)];
  if (showRequests) rows.push(...requestRows(snapshot.log));
  return newestFirst(rows);
}

export function logExport(snapshot = {}, at = Date.now()) {
  return {
    format: 'insta-toolbox-watch-log',
    version: 1,
    exportedAt: at,
    entries: Array.isArray(snapshot.log) ? snapshot.log : [],
    droppedMaybes: droppedRows(snapshot.events).map(({ at: when, name }) => ({ at: when, text: name })),
  };
}

// --- Files ---

export function exportFileName(kind, at = Date.now()) {
  return `insta-toolbox-watch-${kind}-${dayKey(at)}.json`;
}

export function parseJsonFile(text) {
  try {
    return JSON.parse(String(text));
  } catch {
    throw new Error(TEXT.notJson);
  }
}

export function importSummary(result = {}) {
  const count = (value) => (Number.isFinite(value) ? value : 0);
  const line = `Imported ${plural(count(result.people), 'person', 'people')}, ${plural(count(result.lists), 'list')} and ${plural(count(result.events), 'change')}.`;
  return result.withLists === false ? `${line} That file has no lists, so Watch's first read of each list starts fresh and reports nothing.` : line;
}

export function clearConfirmed(text) {
  return String(text || '').trim().toLowerCase() === 'clear';
}

export const HOURS = Object.freeze(Array.from({ length: 24 }, (_, hour) => hour));

// --- Live Like Me (desktop app only) ---
//
// The app's main process sends `live` (the liveSnapshot command): settings,
// problems and warnings from the planner, status words, counters, summary
// and the newest log entries. These helpers turn it into what the section
// shows; the page never imports the planner, so the extension keeps working.

export const LIVE_TEXT = Object.freeze({
  intro: 'Follows people who follow accounts you choose, likes a few of their recent posts, and later unfollows the ones who did not follow back. It works at a human pace, within your limits, in the app\'s Instagram tab.',
  safety: 'It never types your password and never unfollows anyone you followed yourself. A block from Instagram stops it for a day; a sign-in check pauses it until you choose Resume.',
  dryRunHint: 'Plans and logs every step without clicking anything, with short waits, so you can check who it would follow first.',
  sourcesHint: 'Accounts whose followers fit your audience. Live Like Me follows some of their followers, a few from one source, then the next.',
  dontUnfollowHint: 'Live Like Me never unfollows these accounts, and never follows them either.',
  engageSoon: 'Feed likes and story views are not in this version.',
  filtersAlways: 'Always skipped: anyone Live Like Me followed or unfollowed before, anyone you already follow, and anyone on your Don\'t unfollow list.',
  activeHoursHint: 'Actions are spread across this window, starting at a slightly different minute each day.',
  unfollowHint: 'Only people Live Like Me followed, who have not followed you back. Never anyone you followed yourself.',
  logEmpty: 'Nothing logged yet. Every follow, like, unfollow, rest and stop is listed here.',
  logNoMatch: 'Nothing in the log matches your search.',
  notAvailable: 'Live Like Me is not running in this app. Restart Insta Toolbox.',
});

export const LIVE_LIMIT_FIELDS = Object.freeze([
  Object.freeze({ key: 'actionsPerHour', label: 'Follows and unfollows per hour', min: 1, max: 100 }),
  Object.freeze({ key: 'actionsPerDay', label: 'Follows and unfollows per 24 hours', min: 1, max: 1_000 }),
  Object.freeze({ key: 'likesPerDay', label: 'Likes per 24 hours', min: 0, max: 1_000 }),
]);

export const LIVE_FILTER_PAIRS = Object.freeze([
  Object.freeze({ label: 'Followers', min: 'followersMin', max: 'followersMax', step: 1 }),
  Object.freeze({ label: 'Following', min: 'followingMin', max: 'followingMax', step: 1 }),
  Object.freeze({ label: 'Followers ÷ following', min: 'ratioMin', max: 'ratioMax', step: 0.1 }),
]);

export const LIVE_LIKES_PER_USER = Object.freeze([0, 1, 2, 3]);
export const LIVE_START_HOURS = Object.freeze(Array.from({ length: 24 }, (_, hour) => hour));
export const LIVE_END_HOURS = Object.freeze(Array.from({ length: 24 }, (_, hour) => hour + 1));

// Every setting the section can change, with its type and range.
const LIVE_PATHS = Object.freeze({
  follow: { type: 'bool' },
  dryRun: { type: 'bool' },
  likesPerUser: { type: 'int', min: 0, max: 3 },
  'unfollow.enabled': { type: 'bool' },
  'unfollow.afterDays': { type: 'int', min: 1, max: 90 },
  'filters.skipPrivate': { type: 'bool' },
  'filters.followersMin': { type: 'int', min: 0, max: 1_000_000_000 },
  'filters.followersMax': { type: 'int', min: 0, max: 1_000_000_000 },
  'filters.followingMin': { type: 'int', min: 0, max: 1_000_000_000 },
  'filters.followingMax': { type: 'int', min: 0, max: 1_000_000_000 },
  'filters.ratioMin': { type: 'number', min: 0, max: 1_000 },
  'filters.ratioMax': { type: 'number', min: 0, max: 1_000 },
  'limits.actionsPerHour': { type: 'int', min: 1, max: 100 },
  'limits.actionsPerDay': { type: 'int', min: 1, max: 1_000 },
  'limits.likesPerDay': { type: 'int', min: 0, max: 1_000 },
  'activeHours.start': { type: 'int', min: 0, max: 23 },
  'activeHours.end': { type: 'int', min: 1, max: 24 },
  sources: { type: 'names', max: 50 },
  dontUnfollow: { type: 'names', max: 2_000 },
});

export function cleanLiveName(value) {
  const name = String(value ?? '').trim().replace(/^@+/, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(name) ? name : '';
}

// Usernames typed into a tag field: "@one, two three". Bad names come back
// separately so the page can say which were not added.
export function parseUsernames(text) {
  const parts = String(text ?? '').split(/[\s,;]+/).map((part) => part.trim()).filter(Boolean);
  const names = [];
  const invalid = [];
  for (const part of parts) {
    const name = cleanLiveName(part);
    if (!name) invalid.push(part);
    else if (!names.includes(name)) names.push(name);
  }
  return { names, invalid };
}

// The patch for one Live Like Me control, or null when the value can't be saved.
export function liveSettingPatch(path, value) {
  const spec = LIVE_PATHS[path];
  if (!spec) return null;
  let clean;
  if (spec.type === 'bool') {
    if (!isBool(value)) return null;
    clean = value;
  } else if (spec.type === 'int') {
    clean = toInt(value);
    if (clean === null || clean < spec.min || clean > spec.max) return null;
  } else if (spec.type === 'number') {
    if (value === null || value === undefined || value === '' || isBool(value)) return null;
    clean = Number(value);
    if (!Number.isFinite(clean) || clean < spec.min || clean > spec.max) return null;
    clean = Math.round(clean * 100) / 100;
  } else {
    if (!Array.isArray(value)) return null;
    clean = [...new Set(value.map(cleanLiveName).filter(Boolean))].slice(0, spec.max);
  }
  return setPath({}, path, clean);
}

export function liveSettingError(path) {
  const spec = LIVE_PATHS[path];
  if (spec?.type === 'int') return `Enter a whole number from ${spec.min.toLocaleString('en-US')} to ${spec.max.toLocaleString('en-US')}.`;
  if (spec?.type === 'number') return `Enter a number from ${spec.min} to ${spec.max.toLocaleString('en-US')}.`;
  return 'That value can\'t be saved.';
}

// The same merge the app does, for showing a change before it is saved.
export function mergeLiveSettings(settings, patch) {
  const base = settings || {};
  const next = { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    next[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...(base[key] || {}), ...value } : value;
  }
  return next;
}

export function liveStatusState(live) {
  if (!live?.available) return 'needs-you';
  if (live.state === 'running') return 'running';
  if (live.state === 'paused') return 'paused';
  return live.blockedUntil ? 'needs-you' : 'stopped';
}

// Start or Stop as the main button; Resume (main) and Stop when paused.
export function liveControls(live) {
  if (!live?.available) {
    return { primary: { label: 'Start', command: 'Start', disabled: true }, secondary: null };
  }
  const blocked = (live.problems || []).length > 0;
  if (live.state === 'running') return { primary: { label: 'Stop', command: 'Stop', disabled: false }, secondary: null };
  if (live.state === 'paused') {
    return { primary: { label: 'Resume', command: 'Resume', disabled: blocked }, secondary: { label: 'Stop', command: 'Stop', disabled: false } };
  }
  return {
    primary: { label: live.settings?.dryRun ? 'Start dry run' : 'Start', command: 'Start', disabled: blocked || Boolean(live.blockedUntil) },
    secondary: null,
  };
}

export function liveStatusLine(live) {
  if (!live?.available) return LIVE_TEXT.notAvailable;
  return String(live.statusText || 'Not running.');
}

// Today's counters against their limits.
export function liveMeters(live) {
  const counters = live?.counters || {};
  const rows = [
    ['hour', 'Follows and unfollows this hour'],
    ['day', 'Follows and unfollows today'],
    ['likes', 'Likes today'],
  ];
  return rows.map(([key, label]) => {
    const used = Number(counters[key]?.used) || 0;
    const limit = Number(counters[key]?.limit) || 0;
    const ratio = limit > 0 ? Math.min(1, used / limit) : (used > 0 ? 1 : 0);
    return { key, label, used, limit, ratio, full: limit > 0 && used >= limit, text: `${used} of ${limit}` };
  });
}

export function liveSummaryText(live) {
  const today = live?.summary?.today || {};
  const total = live?.summary?.total || {};
  const part = (values) => [
    plural(Number(values.follows) || 0, 'follow'),
    plural(Number(values.likes) || 0, 'like'),
    plural(Number(values.unfollows) || 0, 'unfollow'),
  ].join(', ');
  return `Last 24 hours: ${part(today)}. In total: ${part(total)}.`;
}

// "Next step in 42 s" while the routine runs; empty otherwise.
export function liveCountdown(next, now = Date.now(), locale = undefined) {
  if (!next || !Number.isFinite(next.at)) return '';
  const ms = next.at - now;
  if (ms <= 1_000) return 'Next step any moment now.';
  if (ms < MINUTE) return `Next step in ${Math.ceil(ms / 1_000)} s.`;
  if (ms < 90 * MINUTE) {
    const minutes = Math.floor(ms / MINUTE);
    const seconds = Math.floor((ms % MINUTE) / 1_000);
    return `Next step in ${minutes} min${minutes < 10 && seconds ? ` ${seconds} s` : ''}.`;
  }
  return `Next step at ${formatTime(next.at, locale)}${dayKey(next.at) === dayKey(now) ? '' : ' tomorrow'}.`;
}

export function liveBlockedText(live, locale = undefined) {
  if (!live?.blockedUntil) return '';
  return `Instagram blocked actions. You can start again after ${formatTime(live.blockedUntil, locale)} tomorrow.`;
}

// The limit's default, whether it is in use, and the warning above the
// recommended value.
export function liveLimitInfo(live, key) {
  const value = live?.settings?.limits?.[key];
  const defaultValue = live?.defaults?.limits?.[key];
  const recommended = live?.recommended?.[key];
  const warning = (live?.warnings || []).find((entry) => entry.key === key)?.text || '';
  const hint = [
    Number.isFinite(defaultValue) ? `Default ${defaultValue}.` : '',
    Number.isFinite(recommended) ? `Above ${recommended}, Instagram is more likely to block actions.` : '',
  ].filter(Boolean).join(' ');
  return { value, defaultValue, isDefault: value === defaultValue, recommended, warning, hint };
}

const PROBLEM_BLOCKS = Object.freeze([
  ['limits', /hourly limit/i],
  ['activeHours', /active hours/i],
  ['filters', /^(followers|following|ratio):/i],
  ['sources', /source/i],
  ['account', /account/i],
]);

// Problems for one block of the section ('limits', 'activeHours', 'filters',
// 'sources', 'account'); all of them without a block.
export function liveProblems(live, block = null) {
  const problems = Array.isArray(live?.problems) ? live.problems.map(String) : [];
  if (!block) return problems;
  return problems.filter((text) => PROBLEM_BLOCKS.find(([, pattern]) => pattern.test(text))?.[0] === block);
}

export function liveWarning(live, key) {
  return (live?.warnings || []).find((entry) => entry.key === key)?.text || '';
}

const SOURCE_STATE_TEXT = Object.freeze({
  missing: 'Not found on Instagram. Tried again tomorrow.',
  'used-up': 'Every follower was checked. Tried again tomorrow.',
  unreadable: 'Instagram did not serve its followers. Tried again tomorrow.',
});

export function liveSourceRows(live) {
  const info = new Map((live?.sources || []).map((entry) => [entry.username, entry]));
  return (live?.settings?.sources || []).map((username) => ({
    username,
    note: SOURCE_STATE_TEXT[info.get(username)?.state] || '',
  }));
}

const OUTCOME_WORDS = Object.freeze({
  done: 'Done',
  failed: 'Did not go through',
  blocked: 'Blocked by Instagram',
  challenge: 'Needs you',
  'signed-out': 'Signed out',
  skipped: 'Skipped',
  rest: '',
});

const ACTION_WORDS = Object.freeze({
  follow: { done: 'Followed', dry: 'Dry run: would follow', other: 'Follow' },
  unfollow: { done: 'Unfollowed', dry: 'Dry run: would unfollow', other: 'Unfollow' },
  like: { done: 'Liked a post from', dry: 'Dry run: would like a post from', other: 'Like a post from' },
});

// One log entry in plain words.
export function liveLogText(entry = {}, locale = undefined) {
  const name = cleanLiveName(entry.username);
  const who = name ? ` @${name}` : '';
  const reason = String(entry.reason || '').trim();
  const words = ACTION_WORDS[entry.kind];
  if (words) {
    if (entry.outcome === 'done') return `${entry.dryRun ? words.dry : words.done}${who}`;
    // The outcome has its own column; the text says why.
    return reason ? `${words.other}${who}: ${reason}` : `${words.other}${who}`;
  }
  switch (entry.kind) {
    case 'rest': return Number.isFinite(entry.until) ? `Resting until ${formatTime(entry.until, locale)}: ${reason}` : `Resting: ${reason}`;
    case 'break': return reason || 'Short break.';
    case 'start': return entry.dryRun ? 'Started a dry run' : 'Started';
    case 'resume': return 'Resumed';
    case 'stop': return reason ? `Stopped: ${reason}` : 'Stopped';
    case 'read': return entry.outcome === 'failed' ? `Reading from Instagram did not go through: ${reason}` : reason;
    default: return reason || 'Note';
  }
}

export function liveLogRows(log = [], query = '', locale = undefined) {
  const needle = String(query || '').trim().toLowerCase().replace(/^@/, '');
  const rows = [];
  for (const [index, entry] of (Array.isArray(log) ? log : []).entries()) {
    if (!entry || !Number.isFinite(entry.at)) continue;
    const text = liveLogText(entry, locale);
    if (needle && !`${text} ${entry.username || ''}`.toLowerCase().includes(needle)) continue;
    const isAction = Boolean(ACTION_WORDS[entry.kind]);
    let outcome = '';
    if (isAction) outcome = entry.outcome === 'done' ? (entry.dryRun ? 'Planned' : 'Done') : (OUTCOME_WORDS[entry.outcome] || '');
    rows.push({
      key: `${entry.at}:${index}`,
      at: entry.at,
      text,
      outcome,
      failed: ['failed', 'blocked', 'challenge', 'signed-out'].includes(entry.outcome),
      dryRun: entry.dryRun === true,
    });
  }
  return rows;
}

export function liveLogFileName(at = Date.now()) {
  return `insta-toolbox-live-log-${dayKey(at)}.json`;
}

export function liveHourLabel(hour, locale = undefined) {
  if (hour === 24) return 'Midnight (end of day)';
  return hourLabel(hour, locale);
}

// --- DM Unsend (desktop app only) ---
//
// The app's main process does the work (desktop/dm-unsend.mjs). These helpers
// turn its snapshot into words, and the choices into one request.

export const UNSEND_MAX_CHATS = 50;
export const UNSEND_MAX_COUNT = 5_000;
export const UNSEND_WHAT_OPTIONS = Object.freeze([
  { value: 'all', label: 'All my messages' },
  { value: 'newest', label: 'My newest messages' },
  { value: 'oldest', label: 'My oldest messages' },
  { value: 'reactions', label: 'Only my reactions' },
]);
export const UNSEND_TEXT = Object.freeze({
  intro: 'Unsends your own messages, so they disappear for everyone in the chat. Pick chats, choose what to remove, and the app does the rest in its Instagram tab.',
  noChats: 'Your chats show here after Watch reads your inbox. You can also open a chat in the Instagram tab and add it.',
  noMatch: 'No chat matches your search.',
  facts: 'This can\'t be undone, and opening a chat marks it as read.',
  notAvailable: 'DM Unsend is not running in this app. Restart Insta Toolbox.',
  working: 'DM Unsend is working here. Clicking in this page stops the current chat.',
});

// Chats to pick from: ones added by hand first, then the most recent.
export function unsendChats(threads, added = [], query = '') {
  const rows = new Map();
  for (const chat of Array.isArray(added) ? added : []) rows.set(String(chat.fbid), { fbid: String(chat.fbid), label: String(chat.label || ''), lastAt: 0 });
  const known = [...(Array.isArray(threads) ? threads : [])].sort((a, b) => (Number(b.lastAt) || 0) - (Number(a.lastAt) || 0));
  for (const thread of known) {
    const fbid = String(thread.fbid);
    rows.set(fbid, { fbid, label: threadLabel(thread), lastAt: Number(thread.lastAt) || 0 });
  }
  const words = normalizeQuery(query);
  return [...rows.values()].filter((row) => !words || row.label.toLowerCase().includes(words));
}

// The request, or { error } in words for the form.
export function unsendRequest({ chats = [], what = 'all', count = '', reactions = false } = {}) {
  if (!chats.length) return { error: 'Choose at least one chat.' };
  if (chats.length > UNSEND_MAX_CHATS) return { error: `Choose up to ${UNSEND_MAX_CHATS} chats at a time.` };
  const counted = what === 'newest' || what === 'oldest';
  const number = toInt(count);
  if (counted && !(number >= 1 && number <= UNSEND_MAX_COUNT)) {
    return { error: `Enter how many messages, from 1 to ${UNSEND_MAX_COUNT.toLocaleString('en-US')}.` };
  }
  return { request: {
    chats: chats.map(({ fbid, label }) => ({ fbid, label })),
    what,
    count: counted ? number : null,
    reactions: what === 'reactions' || reactions === true,
  } };
}

// What the confirmation says, exactly.
export function unsendConfirmation(request) {
  const many = request.chats.length;
  const where = many === 1 ? `in ${request.chats[0].label}` : `in ${request.count ? 'each of ' : ''}${many} chats`;
  const amount = { all: 'all your messages', reactions: 'your reactions' }[request.what]
    || `your ${request.what} ${request.count === 1 ? 'message' : `${request.count.toLocaleString('en-US')} messages`}`;
  const only = request.what === 'reactions';
  const names = request.chats.slice(0, 6).map((chat) => chat.label).join(', ');
  return {
    title: only ? `Remove your reactions ${where}?` : `Unsend ${amount} ${where}?`,
    chats: many === 1 ? '' : `${names}${many > 6 ? ` and ${many - 6} more` : ''}.`,
    text: `${!only && request.reactions ? 'Your reactions there are removed too. ' : ''}${UNSEND_TEXT.facts}`,
    action: only ? 'Remove reactions' : 'Unsend',
  };
}

export function unsendStatus(unsend) {
  if (!unsend?.available) return { state: 'needs-you', line: UNSEND_TEXT.notAvailable, detail: '' };
  const { run } = unsend;
  if (!run) return { state: 'stopped', line: '', detail: '' };
  if (unsend.running) {
    const index = run.chats.findIndex((chat) => chat.state === 'running');
    const chat = run.chats[index];
    const place = run.chats.length > 1 && chat ? ` (${index + 1} of ${run.chats.length})` : '';
    return { state: 'running', line: chat ? `Working on ${chat.label}${place}` : 'Getting ready.', detail: unsend.stopping ? 'Stopping after the current message.' : run.message || '' };
  }
  const title = { done: 'Finished.', stopped: 'Stopped.', problem: 'Stopped early.' }[run.state] || '';
  return { state: run.state === 'problem' ? 'needs-you' : 'stopped', line: `${title} ${run.summary || ''}`.trim(), detail: run.problem || '' };
}

export function unsendChatText(chat, run) {
  const parts = [];
  if (run.what !== 'reactions') parts.push(`${chat.removed.toLocaleString('en-US')} unsent`);
  if (run.reactions) parts.push(plural(chat.reactions, 'reaction'));
  const counts = parts.join(', ');
  switch (chat.state) {
    case 'waiting': return 'Waiting';
    case 'skipped': return 'Not started';
    case 'stopped': return `Stopped, ${counts}`;
    case 'problem': return `${counts}. ${chat.note}`;
    default: return counts;
  }
}

// --- Mutual Checker (desktop app only) ---

export const MUTUAL_PAGE = 300;
export const MUTUAL_TEXT = Object.freeze({
  intro: 'See who doesn\'t follow back. Your own account is ready at once; for someone else, type their username.',
  ownWaiting: 'Your own lists show here after Watch has read them once.',
  notAvailable: 'The Mutual Checker is not running in this app. Restart Insta Toolbox.',
  empty: { notFollowingBack: 'Everyone they follow follows them back.', notFollowedBack: 'They follow everyone who follows them.', mutual: 'No mutual follows.' },
  emptyOwn: { notFollowingBack: 'Everyone you follow follows you back.', notFollowedBack: 'You follow everyone who follows you.', mutual: 'No mutual follows.' },
  noMatch: 'No account matches your search.',
});
export const MUTUAL_VIEWS = Object.freeze(['notFollowingBack', 'notFollowedBack', 'mutual']);

export function mutualViewLabel(view, own = false) {
  if (view === 'mutual') return 'Mutual';
  if (view === 'notFollowingBack') return own ? 'Don\'t follow you back' : 'Don\'t follow back';
  return own ? 'You don\'t follow back' : 'Not followed back';
}

export function mutualRows(rows, query = '') {
  const words = normalizeQuery(query);
  return (Array.isArray(rows) ? rows : []).filter((row) => cleanUsername(row?.username) && (!words || row.username.toLowerCase().includes(words)));
}

// "Reading followers: 325 of 1,406." while a check runs.
export function mutualProgress(check, now = Date.now()) {
  if (!check) return { text: '', ratio: 0 };
  if (check.waitingUntil > now) return { text: `Waiting for the hourly request limit. Carries on in ${formatDuration(check.waitingUntil - now)}.`, ratio: ratioOf(check) };
  if (!check.list) return { text: `Opening @${check.username}.`, ratio: 0 };
  const found = check.found[check.list];
  const total = check.total[check.list];
  const amount = total ? `${found.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}` : found.toLocaleString('en-US');
  return { text: `Reading ${check.list}: ${amount}.${check.pass > 1 ? ' Reading again for accounts Instagram left out.' : ''}`, ratio: ratioOf(check) };
}

function ratioOf(check) {
  const total = (check.total.followers || 0) + (check.total.following || 0);
  return total ? Math.min(1, (check.found.followers + check.found.following) / total) : 0;
}

export function mutualCsv(lists, own = false) {
  const lines = ['relation,username,profile'];
  for (const view of MUTUAL_VIEWS) {
    for (const row of mutualRows(lists[view])) {
      lines.push(`"${mutualViewLabel(view, own)}",${cleanUsername(row.username)},${profileUrl(row.username)}`);
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function mutualFileName(username, at = Date.now()) {
  return `insta-toolbox-mutual-${cleanUsername(username) || 'account'}-${dayKey(at)}.csv`;
}
