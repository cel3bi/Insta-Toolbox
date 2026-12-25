import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  ALERT_OPTIONS,
  KEEP_OPTIONS,
  TEXT,
  WIZARD_STEPS,
  alertOptionsFor,
  backgroundSetting,
  buildSettingsPatch,
  hostKind,
  hostText,
  keepOptionsFor,
  loginItemTitle,
  updateBanner,
  updateSetting,
  wizardStepsFor,
  clearConfirmed,
  dmTrackingReady,
  droppedRows,
  eventPeople,
  feedEvents,
  filterEvents,
  followBack,
  groupByDay,
  importSummary,
  jobName,
  keptEvents,
  logExport,
  logRows,
  mergeSettings,
  personSummary,
  profileUrl,
  requestRows,
  retentionChoice,
  searchDirectory,
  sectionFromHash,
  settingPatch,
  summarizeLog,
  uncapMessage,
  validateWizard,
  validateWizardStep,
  wizardDraft,
} from '../browser-extension/dashboard-model.js';
import {
  DESKTOP_SECTIONS, LIVE_LIMIT_FIELDS, LIVE_TEXT, SECTIONS, liveBlockedText, liveControls, liveCountdown, liveLimitInfo,
  liveLogFileName, liveLogRows, liveLogText, liveMeters, liveProblems, liveSettingError, liveSettingPatch, liveSourceRows,
  liveStatusLine, liveStatusState, liveSummaryText, liveWarning, mergeLiveSettings, parseUsernames,
} from '../browser-extension/dashboard-model.js';
import {
  MUTUAL_VIEWS, UNSEND_MAX_CHATS, mutualCsv, mutualFileName, mutualProgress, mutualRows, mutualViewLabel, unsendChatText, unsendChats,
  unsendConfirmation, unsendRequest, unsendStatus,
} from '../browser-extension/dashboard-model.js';

const MINUTE = 60_000;
// Local dates, so the tests pass in any time zone. Day 0 is 30 November.
const NOW = new Date(2026, 11, 1, 15, 0).getTime();
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

const owner = { id: '100', username: 'me', isOwner: true };
const alex = { id: '200', username: 'alex', isOwner: false };

const follow = (id, when, extra = {}) => ({
  id, at: when, type: 'follow', change: 'added', status: 'confirmed', seen: false,
  subject: owner, list: 'followers', account: { id: '900', username: 'sam' }, text: '@sam followed you', ...extra,
});

const EVENTS = [
  follow('e1', at(-1, 9)),
  follow('e2', at(0, 23, 50), { subject: alex, list: 'following', text: '@alex followed @sam' }),
  follow('e3', at(1, 8), { change: 'removed', status: 'maybe', text: 'Maybe: @sam unfollowed you' }),
  follow('e4', at(1, 9), { change: 'removed', status: 'dropped', droppedAt: at(1, 9, 30), text: '@sam unfollowed you' }),
  { id: 'e5', at: at(1, 10), type: 'dm', change: 'unsent', status: 'confirmed', seen: true, thread: { fbid: '1', isGroup: false },
    account: { id: '900', username: 'sam' }, fromYou: false, message: { id: 'm1', ts: at(1, 9), contentType: 'text', text: 'see you at 8' }, text: '@sam unsent a message' },
  { id: 'e6', at: at(1, 11), type: 'story', change: 'deleted', status: 'confirmed', seen: true,
    account: { id: '200', username: 'alex' }, story: { mediaId: '1', takenAt: at(1, 7) }, text: '@alex deleted a story' },
  { id: 'e7', at: at(1, 12), type: 'post', change: 'fewer-posts', status: 'confirmed', seen: false,
    account: { id: '200', username: 'alex' }, posts: { before: 10, after: 9 }, text: '@alex has fewer posts (10 to 9): deleted or archived' },
  { id: 'e8', at: at(1, 13), type: 'account', change: 'came-back', status: 'confirmed', seen: false,
    account: { id: '901', username: 'kim' }, since: at(-10, 9), text: '@kim is back (account available again)' },
];

test('the hash picks the section, and setup comes first until it is done', () => {
  assert.equal(sectionFromHash('#people', true), 'people');
  assert.equal(sectionFromHash('#LOG', false), 'log');
  assert.equal(sectionFromHash('', false), 'setup');
  assert.equal(sectionFromHash('', true), 'feed');
  assert.equal(sectionFromHash('#nowhere', true), 'feed');
  assert.equal(sectionFromHash('#setup', true), 'setup');
});

test('events group by day, newest day and newest event first', () => {
  const groups = groupByDay(filterEvents(EVENTS), { now: NOW, locale: 'en-US' });
  assert.deepEqual(groups.map((group) => group.label), ['Today', 'Yesterday', 'Sunday, November 29']);
  assert.deepEqual(groups[0].events.map((event) => event.id), ['e8', 'e7', 'e6', 'e5', 'e3']);
  assert.deepEqual(groups[1].events.map((event) => event.id), ['e2']);
  // Another year names the year.
  const old = groupByDay([follow('x', new Date(2025, 5, 3, 12).getTime())], { now: NOW, locale: 'en-US' });
  assert.equal(old[0].label, 'Tuesday, June 3, 2025');
});

test('equal times keep the later-saved event first', () => {
  const same = [follow('first', at(1, 9)), follow('second', at(1, 9))];
  assert.deepEqual(filterEvents(same).map((event) => event.id), ['second', 'first']);
});

test('feed filters', () => {
  const ids = (filter) => filterEvents(EVENTS, filter).map((event) => event.id);
  assert.deepEqual(ids('all'), ['e8', 'e7', 'e6', 'e5', 'e3', 'e2', 'e1']);
  assert.deepEqual(ids('you'), ['e3', 'e1']);
  assert.deepEqual(ids('friends'), ['e2']);
  assert.deepEqual(ids('dms'), ['e5']);
  assert.deepEqual(ids('deletions'), ['e7', 'e6', 'e5']);
});

test('the feed search matches usernames and words, inside the chosen filter', () => {
  const ids = (filter, query) => filterEvents(EVENTS, filter, query).map((event) => event.id);
  assert.deepEqual(ids('all', '@ALEX'), ['e7', 'e6', 'e2']);
  assert.deepEqual(ids('friends', 'alex'), ['e2']);
  assert.deepEqual(ids('all', 'see you at 8'), ['e5'], 'kept message text counts');
  assert.deepEqual(ids('you', 'kim'), []);
  assert.deepEqual(ids('all', '   '), ids('all'));
});

test('follow-back lists come from your own lists, and wait for both to be read', () => {
  const directory = [
    { id: '1', username: 'both', followers: true, following: true },
    { id: '2', username: 'fan', followers: true },
    { id: '3', username: 'idol', following: true },
    { id: '4', username: 'not valid!', following: true },
  ];
  const me = { ...owner, counts: { followers: 2, following: 3 }, status: {} };
  const result = followBack([me, { ...alex, counts: {} }], directory);
  assert.deepEqual(result.notFollowingBack.map((entry) => entry.username), ['idol']);
  assert.deepEqual(result.notFollowedBack.map((entry) => entry.username), ['fan']);
  assert.equal(result.mutualText, '1 mutual follow.');
  assert.equal(result.mutualRows.length, 1);
  assert.equal(result.hiddenText, '');
  assert.equal(followBack([{ ...me, counts: { followers: 2, following: null } }], directory), null, 'one list is not enough');
  assert.equal(followBack([alex], directory), null);
  const hidden = followBack([{ ...me, status: { followers: { hidden: 2 } } }], directory, { locale: 'en-US' });
  assert.match(hidden.hiddenText, /^Instagram hides 2 accounts from your lists/);
});

test('dropped maybes never reach the feed or Kept, only the log', () => {
  assert.equal(feedEvents(EVENTS).some((event) => event.id === 'e4'), false);
  for (const filter of ['all', 'you', 'friends', 'dms', 'deletions']) {
    assert.equal(filterEvents(EVENTS, filter).some((event) => event.status === 'dropped'), false, filter);
  }
  const droppedDm = { ...EVENTS[4], id: 'e9', status: 'dropped' };
  assert.equal(keptEvents([...EVENTS, droppedDm]).some((event) => event.id === 'e9'), false);
  const rows = droppedRows(EVENTS);
  assert.deepEqual(rows, [{ kind: 'dropped', at: at(1, 9, 30), name: 'Maybe dropped: @sam unfollowed you', ok: true }]);
});

test('Kept lists unsent DMs, deleted stories and fewer posts, with search over text and usernames', () => {
  assert.deepEqual(keptEvents(EVENTS).map((event) => event.id), ['e7', 'e6', 'e5']);
  assert.deepEqual(keptEvents(EVENTS, 'AT 8').map((event) => event.id), ['e5']);
  assert.deepEqual(keptEvents(EVENTS, '@alex').map((event) => event.id), ['e7', 'e6']);
  assert.deepEqual(keptEvents(EVENTS, 'nobody'), []);
});

test('profile links only for clean usernames, never the old name of a rename', () => {
  assert.equal(profileUrl('@alex.b_1'), 'https://www.instagram.com/alex.b_1/');
  assert.equal(profileUrl('a/../b'), null);
  assert.equal(profileUrl('<img src=x>'), null);
  assert.deepEqual(eventPeople(EVENTS[1]), ['alex', 'sam']);
  assert.deepEqual(eventPeople(EVENTS[0]), ['sam']);
  const renamed = follow('r', at(1, 9), { change: 'renamed', account: { id: '900', username: 'sam2', previousUsername: 'sam' } });
  assert.deepEqual(eventPeople(renamed), ['sam2']);
});

test('the settings patch keeps valid choices and maps retention', () => {
  const draft = wizardDraft({});
  assert.deepEqual(buildSettingsPatch(draft), {
    cadence: 'adaptive',
    fixedMinutes: 30,
    track: { yourLists: true, friendLists: true, dms: true, stories: true, posts: true },
    dmPollMinutes: 5,
    dmScope: 'all',
    dmChosen: [],
    keep: 'thumbnail',
    retention: { feedDays: null, logDays: 30 },
    alerts: { notification: true, badge: true, sound: false, dailySummary: false, summaryHour: 20 },
    runWhenChromeClosed: false,
    desktopMirror: false,
  });
  assert.deepEqual(buildSettingsPatch({ retentionChoice: 'year' }).retention, { feedDays: 365, logDays: 30 });
  assert.deepEqual(buildSettingsPatch({ retentionChoice: 'custom', customDays: '7' }).retention, { feedDays: 7, logDays: 7 });
  assert.deepEqual(buildSettingsPatch({ retentionChoice: 'custom', customDays: '400' }).retention, { feedDays: 400, logDays: 30 });
  assert.equal(buildSettingsPatch({ retentionChoice: 'custom', customDays: '0' }).retention, undefined);
});

test('the settings patch drops values the worker would refuse', () => {
  assert.deepEqual(buildSettingsPatch({
    cadence: 'sometimes', fixedMinutes: 45, dmPollMinutes: 3, dmScope: 'groups', keep: 'everything',
    requestsPerHour: 20, track: { dms: 'yes', stories: false, extra: true }, alerts: { summaryHour: 24, sound: true },
    dmChosen: ['123', 'bad id', '123'], uncapped: 'true', extra: 1,
  }), { track: { stories: false }, alerts: { sound: true }, dmChosen: ['123'] });
  assert.deepEqual(buildSettingsPatch({ requestsPerHour: '1000' }), { requestsPerHour: 1000 });
  assert.deepEqual(buildSettingsPatch({ requestsPerHour: 1001 }), {});
  assert.deepEqual(buildSettingsPatch({ requestsPerHour: '' }), {});
});

test('one Settings control becomes one small patch', () => {
  assert.deepEqual(settingPatch('alerts.sound', true), { alerts: { sound: true } });
  assert.deepEqual(settingPatch('track.dms', false), { track: { dms: false } });
  assert.deepEqual(settingPatch('requestsPerHour', '120'), { requestsPerHour: 120 });
  assert.equal(settingPatch('requestsPerHour', '5000'), null);
  assert.deepEqual(settingPatch('retentionChoice', 'forever'), { retention: { feedDays: null, logDays: 30 } });
  assert.deepEqual(settingPatch('retentionChoice', 'custom', { retention: { feedDays: null } }), { retention: { feedDays: 90, logDays: 30 } });
  assert.deepEqual(settingPatch('retentionChoice', 'custom', { retention: { feedDays: 14 } }), { retention: { feedDays: 14, logDays: 14 } });
  assert.deepEqual(settingPatch('customDays', '60'), { retention: { feedDays: 60, logDays: 30 } });
  assert.equal(settingPatch('customDays', 'ten'), null);
  assert.equal(retentionChoice({ feedDays: null, logDays: 30 }), 'forever');
  assert.equal(retentionChoice({ feedDays: 365 }), 'year');
  assert.equal(retentionChoice({ feedDays: 60 }), 'custom');
  const merged = mergeSettings({ keep: 'text', alerts: { sound: false, badge: true } }, { alerts: { sound: true } });
  assert.deepEqual(merged.alerts, { sound: true, badge: true });
  assert.equal(merged.keep, 'text');
});

test('the wizard starts from the saved settings with recommended defaults', () => {
  const draft = wizardDraft({ keep: 'record', retention: { feedDays: 45, logDays: 30 }, cadence: 'fixed', fixedMinutes: 60 });
  assert.equal(draft.keep, 'record');
  assert.equal(draft.retentionChoice, 'custom');
  assert.equal(draft.customDays, 45);
  assert.equal(draft.cadence, 'fixed');
  assert.equal(draft.track.dms, true);
  assert.equal(wizardDraft({}).keep, 'thumbnail');
  assert.equal(WIZARD_STEPS.length, 10);
});

test('wizard validation', () => {
  const good = wizardDraft({});
  assert.equal(validateWizard(good).ok, true);
  for (const step of WIZARD_STEPS) assert.equal(validateWizardStep(step.id, good).ok, true, step.id);

  const nothing = { ...good, track: { yourLists: false, friendLists: false, dms: false, stories: false, posts: false } };
  assert.deepEqual(validateWizardStep('track', nothing), { ok: false, message: 'Pick at least one thing to watch.' });
  const chosenNone = { ...good, dmScope: 'chosen', dmChosen: [] };
  assert.equal(validateWizardStep('track', chosenNone).ok, false);
  assert.equal(validateWizardStep('track', { ...chosenNone, dmChosen: ['42'] }).ok, true);
  assert.equal(validateWizardStep('track', { ...chosenNone, track: { ...good.track, dms: false } }).ok, true);

  assert.equal(validateWizardStep('keep', { ...good, keep: 'all' }).ok, false);
  assert.equal(validateWizardStep('alerts', { ...good, alerts: { dailySummary: true, summaryHour: 30 } }).ok, false);
  assert.equal(validateWizardStep('alerts', { ...good, alerts: { dailySummary: false, summaryHour: 30 } }).ok, true);
  assert.match(validateWizardStep('retention', { ...good, retentionChoice: 'custom', customDays: '' }).message, /1 to 3650/);
  assert.equal(validateWizardStep('retention', { ...good, retentionChoice: 'custom', customDays: '30' }).ok, true);
  assert.equal(validateWizardStep('cadence', { ...good, cadence: 'fixed', fixedMinutes: 45 }).ok, false);
  assert.equal(validateWizardStep('cadence', { ...good, cadence: 'fixed', fixedMinutes: 360 }).ok, true);
  assert.equal(validateWizardStep('cadence', { ...good, dmPollMinutes: 1 }).ok, false);
  assert.equal(validateWizardStep('people', good, { peopleCount: 11, limit: 10, uncapped: false }).ok, false);
  assert.equal(validateWizardStep('people', good, { peopleCount: 11, limit: 10, uncapped: true }).ok, true);

  const result = validateWizard({ ...nothing, keep: 'all' });
  assert.deepEqual(result, { ok: false, step: 2, message: 'Pick at least one thing to watch.' });
});

const LOG = [
  { kind: 'request', at: at(1, 9, 0), method: 'GET', route: '/api/v1/friendships/100/followers/', label: 'you followers', status: 200, ms: 340, bytes: 12_800, outcome: 'ok' },
  { kind: 'job', at: at(1, 9, 0), job: 'lists:100', outcome: 'ok', ms: 4200 },
  { kind: 'job', at: at(1, 9, 5), job: 'lists:200', outcome: 'rate-limited', ms: 900 },
  { kind: 'request', at: at(1, 9, 5), method: 'GET', route: '/api/v1/friendships/200/following/', label: '@alex following', status: 429, ms: 120, bytes: 80, outcome: 'rate-limited' },
  { kind: 'job', at: at(1, 9, 10), job: 'dm-thread:555', outcome: 'ok', ms: 300 },
  { kind: 'job', at: at(1, 9, 11), job: 'recheck:901', outcome: 'not-found', ms: 300 },
  { kind: 'job', at: at(1, 9, 12), job: 'profile:200', outcome: 'ok', ms: 300 },
];

test('the log has one plain row per job, newest first', () => {
  const context = { people: [owner, alex], unavailable: { 901: { username: 'kim' } } };
  const rows = summarizeLog(LOG, context);
  assert.deepEqual(rows.map((row) => row.name), [
    '@alex\'s post count', 'Rechecking @kim', 'One DM chat', '@alex\'s follows and followers', 'Your follows and followers',
  ]);
  assert.deepEqual(rows.map((row) => row.outcomeText), ['Done', 'Account not found.', 'Done', 'Instagram asked to slow down.', 'Done']);
  assert.equal(rows[3].ok, false);
  assert.equal(rows[4].duration, '4.2 s');
  assert.equal(jobName('lists:777', context), 'Follows and followers');
  assert.equal(jobName('stories'), 'Stories');
  assert.equal(jobName('classify:removed-1'), 'Checking a removed account');
  assert.equal(jobName('dm-inbox'), 'DM inbox');
});

test('requests show only when asked for, and dropped maybes always show', () => {
  const snapshot = { log: LOG, events: EVENTS, people: [owner, alex], meta: { unavailable: {} } };
  const quiet = logRows(snapshot);
  assert.equal(quiet.some((row) => row.kind === 'request'), false);
  assert.equal(quiet.filter((row) => row.kind === 'dropped').length, 1);
  assert.equal(quiet.length, 6);
  const loud = logRows(snapshot, { showRequests: true });
  assert.equal(loud.filter((row) => row.kind === 'request').length, 2);
  const [limited] = requestRows(LOG);
  assert.equal(limited.name, 'GET /api/v1/friendships/200/following/');
  assert.equal(limited.detail, '@alex following · 429 · 120 ms · 80 B · Instagram asked to slow down.');
  assert.equal(requestRows([{ kind: 'request', at: 1, method: 'GET', route: '/', status: null, ms: 5, bytes: 0, outcome: 'network' }])[0].detail,
    'no answer · 5 ms · 0 B · Network error.');
  const exported = logExport(snapshot, NOW);
  assert.equal(exported.entries.length, LOG.length);
  assert.deepEqual(exported.droppedMaybes, [{ at: at(1, 9, 30), text: 'Maybe dropped: @sam unfollowed you' }]);
});

test('people cards say when someone was read and whether a read was partial', () => {
  const summary = personSummary({
    ...alex,
    counts: { followers: 1204, following: null },
    status: {
      followers: { at: NOW - 5 * MINUTE, whole: true, reason: 'clean-pass', count: 1204 },
      following: { at: NOW - 90 * MINUTE, whole: false, reason: 'withheld', count: 310 },
      error: { list: 'following', kind: 'network', text: 'Network error.', at: NOW },
    },
  }, { now: NOW, locale: 'en-US' });
  assert.equal(summary.countsText, '1,204 followers · at least 310 following');
  assert.equal(summary.readText, 'Read 5 min ago.');
  assert.equal(summary.errorText, 'Following: Network error. Will retry.');
  assert.equal(summary.partialNote, 'Following was a partial read (Instagram held some accounts back), so nobody is marked as removed from it.');
  assert.equal(personSummary({ ...alex, counts: {}, status: null }).countsText, 'Waiting for the first read.');
  const failedFirst = personSummary({ ...alex, counts: {}, status: { error: { list: 'followers', text: 'Instagram asked to slow down.' } } });
  assert.equal(failedFirst.countsText, '', 'an error replaces "waiting" instead of contradicting it');
  assert.equal(failedFirst.errorText, 'Followers: Instagram asked to slow down. Will retry.');
});

test('picking people searches the directory and skips anyone watched', () => {
  const directory = [
    { id: '1', username: 'zoe_alex', followers: true },
    { id: '2', username: 'alex', following: true },
    { id: '3', username: 'bob' },
    { id: '4', username: 'not valid!' },
  ];
  assert.deepEqual(searchDirectory(directory, '@ALEX').map((entry) => entry.id), ['2', '1']);
  assert.deepEqual(searchDirectory(directory, 'alex', { exclude: ['2'] }).map((entry) => entry.id), ['1']);
  assert.deepEqual(searchDirectory(directory, '').map((entry) => entry.id), ['2', '3', '1']);
  assert.equal(searchDirectory(directory, '', { limit: 1 }).length, 1);
});

test('small words', () => {
  assert.equal(uncapMessage(20, 1.5), 'With 20 people, each friend would be read about every 1.5 hours. More people means more requests to Instagram, which raises the chance it asks Watch to slow down.');
  assert.match(uncapMessage(20, null), /^More people means/);
  assert.equal(importSummary({ people: 1, lists: 4, events: 0 }), 'Imported 1 person, 4 lists and 0 changes.');
  assert.equal(clearConfirmed(' Clear '), true);
  assert.equal(clearConfirmed('clear all'), false);
  assert.equal(dmTrackingReady({ queries: { PolarisDirectInboxQuery: {} } }), false);
  assert.equal(dmTrackingReady({ queries: { PolarisDirectInboxQuery: {}, IGDThreadDetailQuery: {} } }), true);
});

// --- The desktop app's Watch window (the same page, host kind 'desktop') ---

const CHROME_WORDS = /chrome|browser|extension|toolbar/i;

test('the desktop app gets its own setup steps, worded for the app', () => {
  assert.equal(wizardStepsFor('extension', 'win32'), WIZARD_STEPS, 'the extension keeps its ten steps');
  assert.equal(wizardStepsFor(undefined), WIZARD_STEPS);
  const windows = wizardStepsFor('desktop', 'win32');
  assert.deepEqual(windows.map((step) => step.id), ['account', 'people', 'track', 'keep', 'alerts', 'retention', 'cadence', 'background', 'import']);
  assert.equal(windows.find((step) => step.id === 'background').title, 'Start with Windows');
  assert.equal(wizardStepsFor('desktop', 'darwin').find((step) => step.id === 'background').title, 'Open at login');
  assert.match(windows[0].intro, /the app's Instagram tab/);
  for (const step of windows) {
    assert.doesNotMatch(`${step.title} ${step.intro}`, CHROME_WORDS, step.id);
  }
  assert.equal(hostKind('desktop'), 'desktop');
  assert.equal(hostKind('anything else'), 'extension');
  assert.equal(loginItemTitle('win32'), 'Start with Windows');
  assert.equal(loginItemTitle('darwin'), 'Open at login');
});

test('a long list read in steps shows its progress, not "waiting"', () => {
  const first = personSummary({ status: { reading: { list: 'following', pass: 3, seen: 1163, at: 1 } } }, { now: 2, locale: 'en-US' });
  assert.equal(first.countsText, 'Reading following in steps to spare requests: pass 3, 1,163 accounts so far.');
  const later = personSummary({ counts: { followers: 1403 }, status: { followers: { at: 1, whole: true, count: 1403 }, reading: { list: 'following', pass: 2, seen: 10, at: 1 } } }, { now: 2, locale: 'en-US' });
  assert.equal(later.countsText, '1,403 followers');
  assert.match(later.progressText, /^Reading following in steps/);
  assert.equal(personSummary({ status: {} }).countsText, 'Waiting for the first read.');
});

test('a person whose lists Instagram does not show says so instead of counting zero', () => {
  const both = personSummary({ status: { followers: { at: 1, whole: false, reason: 'not-shown', count: 0 }, following: { at: 1, whole: false, reason: 'not-shown', count: 0 } } }, { now: 2 });
  assert.equal(both.countsText, '');
  assert.match(both.partialNote, /^Instagram doesn't show you their followers or following .*can't track them\.$/);
  const one = personSummary({ counts: { following: 12 }, status: { followers: { at: 1, whole: false, reason: 'not-shown', count: 0 }, following: { at: 1, whole: true, count: 12 } } }, { now: 2 });
  assert.equal(one.countsText, '12 following');
  assert.match(one.partialNote, /their followers .*can't track it\.$/);
  assert.doesNotMatch(one.partialNote, /partial read/);
});

test('desktop words never mention Chrome, and sign-in happens in the app\'s Instagram tab', () => {
  assert.equal(hostText('extension'), TEXT);
  for (const platform of ['win32', 'darwin']) {
    const words = hostText('desktop', platform);
    for (const [key, value] of Object.entries(words)) assert.doesNotMatch(value, CHROME_WORDS, `${platform} ${key}`);
    assert.equal(words.noOwner, 'Sign in to Instagram in the app\'s Instagram tab. Instagram may treat this as a new device and email you or ask for a code once.');
    assert.equal('desktopNeedsApp' in words, false, 'the mirror does not exist in the app');
    const background = backgroundSetting('desktop', platform);
    const update = updateSetting('desktop', platform);
    for (const value of [background.title, background.label, background.hint, update.label, update.hint]) {
      assert.doesNotMatch(value, CHROME_WORDS, value);
    }
    for (const option of [...alertOptionsFor('desktop', platform), ...keepOptionsFor('desktop')]) {
      assert.doesNotMatch(`${option.label} ${option.hint || ''}`, CHROME_WORDS, option.label);
    }
  }
  assert.deepEqual(backgroundSetting('desktop', 'win32'), {
    title: 'Start with Windows',
    label: 'Start with Windows (in the tray)',
    hint: 'Insta Toolbox starts in the tray when you sign in, so Watch keeps checking. Closing the window keeps it running in the tray.',
  });
  assert.equal(backgroundSetting('desktop', 'darwin').label, 'Open at login (in the menu bar)');
  assert.deepEqual(backgroundSetting('extension'), { title: 'After Chrome closes', label: 'Keep checking after Chrome closes', hint: TEXT.backgroundHint });
  assert.equal(updateSetting('desktop', 'win32').label, 'Install updates automatically');
  assert.equal(updateSetting('desktop', 'darwin').label, 'Check for updates', 'unsigned macOS builds cannot install themselves');
  assert.equal(updateSetting('extension').label, 'Check for a new version once a day');
  // The app has no toolbar badge.
  assert.deepEqual(alertOptionsFor('desktop', 'win32').map((option) => option.key), ['notification', 'sound', 'dailySummary']);
  assert.equal(alertOptionsFor('desktop', 'win32')[0].label, 'Windows notification');
  assert.equal(alertOptionsFor('desktop', 'darwin')[0].label, 'Notification');
  assert.equal(alertOptionsFor('extension'), ALERT_OPTIONS);
  assert.equal(keepOptionsFor('extension'), KEEP_OPTIONS);
  assert.match(keepOptionsFor('desktop').find((option) => option.value === 'media').hint, /photos/);
});

test('the desktop wizard starts with Start with Windows on and has no desktop mirror', () => {
  const first = wizardDraft({}, { kind: 'desktop', setupDone: false });
  assert.equal(first.runWhenChromeClosed, true, 'on by default in setup');
  assert.equal('desktopMirror' in first, false);
  const patch = buildSettingsPatch(first);
  assert.equal(patch.runWhenChromeClosed, true);
  assert.equal('desktopMirror' in patch, false);
  const { runWhenChromeClosed: _desktop, ...rest } = first;
  const { runWhenChromeClosed: _extension, desktopMirror: _mirror, ...extension } = wizardDraft({});
  assert.deepEqual(rest, extension, 'every other choice matches the extension');
  // Running setup again shows the app's real choice.
  assert.equal(wizardDraft({ runWhenChromeClosed: false }, { kind: 'desktop', setupDone: true }).runWhenChromeClosed, false);
  assert.equal(wizardDraft({ runWhenChromeClosed: true }, { kind: 'desktop', setupDone: true }).runWhenChromeClosed, true);
  assert.equal(wizardDraft({}, { kind: 'extension', setupDone: false }).runWhenChromeClosed, false, 'the extension asks Chrome first');

  const context = { kind: 'desktop', platform: 'win32' };
  assert.equal(validateWizard(first, context).ok, true);
  const nothing = { ...first, track: { yourLists: false, friendLists: false, dms: false, stories: false, posts: false } };
  assert.deepEqual(validateWizard(nothing, context), { ok: false, step: 2, message: 'Pick at least one thing to watch.' });
});

test('the update banner: steps in the extension, restart or a GitHub link in the app', () => {
  const link = 'https://github.com/cel3bi/Insta-Toolbox/releases/latest';
  assert.deepEqual(updateBanner(null), { show: false });
  assert.deepEqual(updateBanner({ version: '5.0.0', latest: '5.0.1', available: false }), { show: false });
  assert.deepEqual(updateBanner({ version: '5.0.0', latest: '5.0.1', available: true, download: link }), {
    show: true, mode: 'steps', title: 'Insta Toolbox 5.0.1 is available (you have 5.0.0).', href: link,
  });
  assert.equal(updateBanner({ version: '5.0.0', latest: '5.0.1', available: true, download: 'https://evil.example/x.zip' }).href, null);

  const ready = { version: '5.0.0', latest: '5.0.1', available: true, ready: true, download: null };
  assert.deepEqual(updateBanner(ready, 'desktop'), { show: true, mode: 'restart', title: 'Insta Toolbox 5.0.1 is ready — it installs when you restart.' });
  assert.deepEqual(updateBanner({ ...ready, ready: false }, 'desktop'), { show: false }, 'still downloading in the background');
  assert.deepEqual(updateBanner({ ...ready, ready: false, download: link }, 'desktop'), {
    show: true, mode: 'link', title: 'Insta Toolbox 5.0.1 is available (you have 5.0.0).', href: link,
  });
  assert.deepEqual(updateBanner({ ...ready, ready: false, download: 'https://evil.example/' }, 'desktop'), { show: false });
  assert.deepEqual(updateBanner({ ...ready, latest: '<b>' }, 'desktop'), { show: false });
  assert.deepEqual(updateBanner({ version: '5.0.0', latest: '', available: false, ready: false, download: null }, 'desktop'), { show: false });
});

test('the page picks its host from the desktop preload and keeps the extension path', async () => {
  const page = await readFile(new URL('../browser-extension/dashboard.js', import.meta.url), 'utf8');
  assert.match(page, /globalThis\.instaToolboxDesktop\?\.kind === 'desktop' \? globalThis\.instaToolboxDesktop : null/);
  assert.match(page, /const chromeApi = desktopApi \?\? globalThis\.chrome;/);
  assert.doesNotMatch(page, /M\.WIZARD_STEPS/, 'the wizard follows the host\'s steps');
  assert.match(page, /open\.addEventListener\('click', \(\) => go\('instagram'\)\)/, 'setup opens the app\'s Instagram tab');
  assert.match(page, /send\('installUpdate'\)/);
  const html = await readFile(new URL('../browser-extension/dashboard.html', import.meta.url), 'utf8');
  assert.match(html, /id="update-restart"[^>]*hidden>Restart now</);
  assert.equal((html.match(/aria-live=/g) || []).length, 1, 'still one live region');
});

// --- Live Like Me (desktop app only) ---

// A liveSnapshot as the app sends it.
function liveSnapshot(overrides = {}) {
  const settings = {
    sources: ['src_one', 'src_two'], follow: true, likesPerUser: 2, unfollow: { enabled: true, afterDays: 5 },
    engage: { feedLikes: false, storyViews: false },
    filters: { skipPrivate: true, followersMin: 30, followersMax: 5_000, followingMin: 10, followingMax: 7_500, ratioMin: 0.2, ratioMax: 4 },
    limits: { actionsPerHour: 20, actionsPerDay: 150, likesPerDay: 100, storyViewsPerDay: 300 },
    activeHours: { start: 9, end: 22 }, dontUnfollow: [], dryRun: false,
  };
  return {
    available: true,
    account: { id: '100', username: 'me' },
    settings,
    defaults: structuredClone(settings),
    recommended: { actionsPerHour: 30, actionsPerDay: 200, likesPerDay: 200, likesPerUser: 3, storyViewsPerDay: 500 },
    problems: [],
    warnings: [{ key: 'sources', text: 'Five or more sources spreads follows more naturally.' }],
    notes: [],
    state: 'stopped',
    running: false,
    statusText: 'Not running.',
    blockedUntil: 0,
    next: null,
    counters: { hour: { used: 3, limit: 20 }, day: { used: 150, limit: 150 }, likes: { used: 0, limit: 0 } },
    summary: { today: { follows: 1, unfollows: 2, likes: 0 }, total: { follows: 40, unfollows: 12, likes: 77 } },
    log: [],
    logTotal: 0,
    sources: [{ username: 'src_one', state: 'reading' }, { username: 'src_two', state: 'missing' }],
    ...overrides,
  };
}

test('Live Like Me is a desktop-only section', () => {
  assert.ok(SECTIONS.includes('live'));
  assert.deepEqual(DESKTOP_SECTIONS, ['live', 'unsend', 'mutual', 'instagram']);
  assert.equal(sectionFromHash('#live', true, 'desktop'), 'live');
  assert.equal(sectionFromHash('#live', true), 'feed', 'the extension has no Live Like Me section');
  assert.equal(sectionFromHash('#live', false, 'extension'), 'setup');
});

test('Live Like Me: the main button, status line and problems', () => {
  assert.deepEqual(liveControls(liveSnapshot()), { primary: { label: 'Start', command: 'Start', disabled: false }, secondary: null });
  const dry = liveSnapshot();
  dry.settings.dryRun = true;
  assert.equal(liveControls(dry).primary.label, 'Start dry run');
  assert.deepEqual(liveControls(liveSnapshot({ state: 'running', running: true })).primary, { label: 'Stop', command: 'Stop', disabled: false });
  assert.deepEqual(liveControls(liveSnapshot({ state: 'paused' })), {
    primary: { label: 'Resume', command: 'Resume', disabled: false }, secondary: { label: 'Stop', command: 'Stop', disabled: false },
  });
  const problems = ['The hourly limit (5) is too low for 150 a day. Raise it to at least 10.', 'Active hours must end after they start.',
    'Followers: the minimum is above the maximum.', 'Add at least one source account to follow from (five or more works best).',
    'Watch has not confirmed your Instagram account yet. Sign in in the app\'s Instagram tab and finish setting up Watch.'];
  const blocked = liveSnapshot({ problems });
  assert.equal(liveControls(blocked).primary.disabled, true, 'problems block Start');
  assert.deepEqual(liveProblems(blocked, 'limits'), [problems[0]]);
  assert.deepEqual(liveProblems(blocked, 'activeHours'), [problems[1]]);
  assert.deepEqual(liveProblems(blocked, 'filters'), [problems[2]]);
  assert.deepEqual(liveProblems(blocked, 'sources'), [problems[3]]);
  assert.deepEqual(liveProblems(blocked, 'account'), [problems[4]]);
  assert.equal(liveProblems(blocked).length, 5);
  const until = new Date(2026, 11, 2, 15, 40).getTime();
  const stopped = liveSnapshot({ blockedUntil: until, statusText: 'Instagram blocked actions. Live Like Me stopped; try again tomorrow.' });
  assert.equal(liveControls(stopped).primary.disabled, true);
  assert.equal(liveStatusState(stopped), 'needs-you');
  assert.equal(liveBlockedText(stopped, 'en-US'), 'Instagram blocked actions. You can start again after 3:40 PM tomorrow.');
  assert.equal(liveStatusLine(stopped), 'Instagram blocked actions. Live Like Me stopped; try again tomorrow.');
  assert.equal(liveStatusState(liveSnapshot({ state: 'running' })), 'running');
  assert.equal(liveStatusState(liveSnapshot({ state: 'paused' })), 'paused');
  assert.equal(liveStatusLine(null), 'Live Like Me is not running in this app. Restart Insta Toolbox.');
  assert.equal(liveControls({ available: false }).primary.disabled, true);
});

test('Live Like Me: counters against limits, countdown and summary', () => {
  assert.deepEqual(liveMeters(liveSnapshot()), [
    { key: 'hour', label: 'Follows and unfollows this hour', used: 3, limit: 20, ratio: 0.15, full: false, text: '3 of 20' },
    { key: 'day', label: 'Follows and unfollows today', used: 150, limit: 150, ratio: 1, full: true, text: '150 of 150' },
    { key: 'likes', label: 'Likes today', used: 0, limit: 0, ratio: 0, full: false, text: '0 of 0' },
  ]);
  const now = new Date(2026, 11, 2, 12, 0).getTime();
  assert.equal(liveCountdown(null, now), '');
  assert.equal(liveCountdown({ at: now + 500 }, now), 'Next step any moment now.');
  assert.equal(liveCountdown({ at: now + 41_200 }, now), 'Next step in 42 s.');
  assert.equal(liveCountdown({ at: now + 3 * MINUTE + 5_000 }, now), 'Next step in 3 min 5 s.');
  assert.equal(liveCountdown({ at: now + 45 * MINUTE }, now), 'Next step in 45 min.');
  assert.equal(liveCountdown({ at: new Date(2026, 11, 2, 15, 40).getTime() }, now, 'en-US'), 'Next step at 3:40 PM.');
  assert.equal(liveCountdown({ at: new Date(2026, 11, 3, 9, 5).getTime() }, now, 'en-US'), 'Next step at 9:05 AM tomorrow.');
  assert.equal(liveSummaryText(liveSnapshot()), 'Last 24 hours: 1 follow, 0 likes, 2 unfollows. In total: 40 follows, 77 likes, 12 unfollows.');
});

test('Live Like Me: limits show their default and the warning above the recommended value', () => {
  const live = liveSnapshot();
  assert.deepEqual(liveLimitInfo(live, 'actionsPerHour'), {
    value: 20, defaultValue: 20, isDefault: true, recommended: 30, warning: '',
    hint: 'Default 20. Above 30, Instagram is more likely to block actions.',
  });
  live.settings.limits.actionsPerHour = 40;
  live.warnings.push({ key: 'actionsPerHour', text: 'Above 30 makes it more likely Instagram blocks actions.' });
  const info = liveLimitInfo(live, 'actionsPerHour');
  assert.equal(info.isDefault, false);
  assert.equal(info.warning, 'Above 30 makes it more likely Instagram blocks actions.');
  assert.equal(liveWarning(live, 'sources'), 'Five or more sources spreads follows more naturally.');
  assert.deepEqual(LIVE_LIMIT_FIELDS.map((field) => field.key), ['actionsPerHour', 'actionsPerDay', 'likesPerDay']);
  assert.deepEqual(liveSourceRows(live), [
    { username: 'src_one', note: '' },
    { username: 'src_two', note: 'Not found on Instagram. Tried again tomorrow.' },
  ]);
});

test('Live Like Me: one control, one checked patch', () => {
  assert.deepEqual(liveSettingPatch('limits.actionsPerHour', '25'), { limits: { actionsPerHour: 25 } });
  assert.equal(liveSettingPatch('limits.actionsPerHour', '0'), null);
  assert.equal(liveSettingPatch('limits.actionsPerHour', '2.5'), null);
  assert.equal(liveSettingPatch('limits.actionsPerHour', ''), null);
  assert.equal(liveSettingPatch('limits.storyViewsPerDay', 10), null, 'Engage limits are not editable yet');
  assert.deepEqual(liveSettingPatch('filters.ratioMin', '0.25'), { filters: { ratioMin: 0.25 } });
  assert.equal(liveSettingPatch('filters.ratioMin', 'x'), null);
  assert.deepEqual(liveSettingPatch('dryRun', true), { dryRun: true });
  assert.equal(liveSettingPatch('dryRun', 'yes'), null);
  assert.deepEqual(liveSettingPatch('likesPerUser', 3), { likesPerUser: 3 });
  assert.equal(liveSettingPatch('likesPerUser', 4), null);
  assert.deepEqual(liveSettingPatch('activeHours.end', 24), { activeHours: { end: 24 } });
  assert.equal(liveSettingPatch('engage.feedLikes', true), null);
  assert.deepEqual(liveSettingPatch('sources', ['@One', 'one', 'bad name']), { sources: ['one'] });
  assert.equal(liveSettingError('limits.actionsPerDay'), 'Enter a whole number from 1 to 1,000.');
  assert.deepEqual(parseUsernames('@One, two;  three bad!name two'), { names: ['one', 'two', 'three'], invalid: ['bad!name'] });
  const merged = mergeLiveSettings(liveSnapshot().settings, { limits: { actionsPerHour: 25 }, sources: ['x'] });
  assert.equal(merged.limits.actionsPerHour, 25);
  assert.equal(merged.limits.actionsPerDay, 150);
  assert.deepEqual(merged.sources, ['x']);
});

test('Live Like Me: the log in plain words, searchable', () => {
  const at = new Date(2026, 11, 2, 12, 0).getTime();
  const log = [
    { at: at + 6, kind: 'rest', outcome: 'rest', reason: 'Hourly follow and unfollow limit reached.', until: new Date(2026, 11, 2, 15, 40).getTime() },
    { at: at + 5, kind: 'follow', username: 'sam', outcome: 'blocked', reason: 'Instagram said "try again later".' },
    { at: at + 4, kind: 'like', username: 'sam', outcome: 'done' },
    { at: at + 3, kind: 'follow', username: 'kim', outcome: 'done', dryRun: true },
    { at: at + 2, kind: 'unfollow', username: 'old', outcome: 'skipped', reason: 'You no longer follow this account.' },
    { at: at + 1, kind: 'stop', outcome: 'done', reason: 'Stopped by you.' },
    { at: at, kind: 'start', outcome: 'done' },
  ];
  const rows = liveLogRows(log, '', 'en-US');
  assert.deepEqual(rows.map((row) => row.text), [
    'Resting until 3:40 PM: Hourly follow and unfollow limit reached.',
    'Follow @sam: Instagram said "try again later".',
    'Liked a post from @sam',
    'Dry run: would follow @kim',
    'Unfollow @old: You no longer follow this account.',
    'Stopped: Stopped by you.',
    'Started',
  ]);
  assert.deepEqual(rows.map((row) => row.outcome), ['', 'Blocked by Instagram', 'Done', 'Planned', 'Skipped', '', '']);
  assert.deepEqual(rows.map((row) => row.failed), [false, true, false, false, false, false, false]);
  assert.deepEqual(liveLogRows(log, '@sam').map((row) => row.at), [at + 5, at + 4]);
  assert.deepEqual(liveLogRows(log, 'dry run').map((row) => row.at), [at + 3]);
  assert.equal(liveLogText({ kind: 'read', outcome: 'failed', reason: 'Network error.' }), 'Reading from Instagram did not go through: Network error.');
  assert.equal(liveLogFileName(at), 'insta-toolbox-live-log-2026-12-02.json');
  assert.ok(LIVE_TEXT.intro.length > 40);
});

test('the Live Like Me section is in the page, hidden until the app shows it, with no second live region', async () => {
  const html = await readFile(new URL('../browser-extension/dashboard.html', import.meta.url), 'utf8');
  assert.match(html, /id="tab-live" data-section="live" aria-controls="panel-live"[^>]*hidden>Live Like Me</);
  assert.match(html, /<section class="panel" id="panel-live" role="tabpanel" aria-labelledby="tab-live" hidden>/);
  assert.equal((html.match(/aria-live=/g) || []).length, 1);
  const page = await readFile(new URL('../browser-extension/dashboard.js', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /extension\/live|planner\.js/, 'the page never imports the planner, so the extension keeps working');
  assert.match(page, /setAttribute\('role', 'switch'\)/, 'Dry run is a switch');
});

test('DM Unsend: chats to pick, most recent first, with hand-added ones on top', () => {
  const threads = [
    { fbid: '11111', users: [{ username: 'old_pal' }], lastAt: 1_000 },
    { fbid: '22222', users: [{ username: 'new_pal' }, { username: 'kim' }], isGroup: true, lastAt: 9_000 },
  ];
  assert.deepEqual(unsendChats(threads).map((chat) => chat.label), ['@new_pal, @kim (group)', '@old_pal']);
  assert.deepEqual(unsendChats(threads, [{ fbid: '33333', label: 'Trip' }]).map((chat) => chat.fbid), ['33333', '22222', '11111']);
  assert.deepEqual(unsendChats(threads, [{ fbid: '11111', label: 'Chat 11111' }]).map((chat) => chat.label), ['@old_pal', '@new_pal, @kim (group)'], 'a known chat keeps its name');
  assert.deepEqual(unsendChats(threads, [], '@KIM').map((chat) => chat.fbid), ['22222']);
  assert.deepEqual(unsendChats(undefined), []);
});

test('DM Unsend: the request and what the confirmation says', () => {
  const pal = { fbid: '11111', label: '@pal', lastAt: 5 };
  assert.match(unsendRequest({ chats: [] }).error, /at least one chat/);
  assert.match(unsendRequest({ chats: [pal], what: 'newest', count: '' }).error, /from 1 to 5,000/);
  assert.match(unsendRequest({ chats: Array.from({ length: UNSEND_MAX_CHATS + 1 }, () => pal) }).error, /up to 50/);
  const all = unsendRequest({ chats: [pal], what: 'all', count: '10' }).request;
  assert.deepEqual(all, { chats: [{ fbid: '11111', label: '@pal' }], what: 'all', count: null, reactions: false });
  assert.deepEqual(unsendConfirmation(all), {
    title: 'Unsend all your messages in @pal?', chats: '', text: 'This can\'t be undone, and opening a chat marks it as read.', action: 'Unsend',
  });
  const newest = unsendRequest({ chats: [pal, { fbid: '22222', label: '@kim' }], what: 'newest', count: '10', reactions: true }).request;
  const words = unsendConfirmation(newest);
  assert.equal(words.title, 'Unsend your newest 10 messages in each of 2 chats?');
  assert.equal(words.chats, '@pal, @kim.');
  assert.match(words.text, /^Your reactions there are removed too\. This can't be undone/);
  assert.equal(unsendConfirmation(unsendRequest({ chats: [pal], what: 'oldest', count: 1 }).request).title, 'Unsend your oldest message in @pal?');
  const reactions = unsendConfirmation(unsendRequest({ chats: [pal], what: 'reactions' }).request);
  assert.deepEqual([reactions.title, reactions.action], ['Remove your reactions in @pal?', 'Remove reactions']);
});

test('DM Unsend: progress in words', () => {
  assert.equal(unsendStatus({ available: false }).state, 'needs-you');
  assert.equal(unsendStatus({ available: true, run: null }).line, '');
  const chat = (state, extra = {}) => ({ fbid: '1', label: '@pal', state, removed: 3, reactions: 0, note: '', ...extra });
  const run = { state: 'running', what: 'all', reactions: false, message: '3 unsent.', problem: '', summary: '3 messages unsent.', chats: [chat('done'), chat('running', { label: '@kim' })] };
  assert.deepEqual(unsendStatus({ available: true, running: true, run }), { state: 'running', line: 'Working on @kim (2 of 2)', detail: '3 unsent.' });
  assert.equal(unsendStatus({ available: true, running: true, stopping: true, run }).detail, 'Stopping after the current message.');
  assert.equal(unsendStatus({ available: true, running: false, run: { ...run, state: 'done' } }).line, 'Finished. 3 messages unsent.');
  assert.deepEqual(unsendStatus({ available: true, running: false, run: { ...run, state: 'problem', problem: 'Instagram blocked this for now.' } }),
    { state: 'needs-you', line: 'Stopped early. 3 messages unsent.', detail: 'Instagram blocked this for now.' });
  assert.equal(unsendChatText(chat('done'), run), '3 unsent');
  assert.equal(unsendChatText(chat('waiting'), run), 'Waiting');
  assert.equal(unsendChatText(chat('problem', { note: 'The chat did not finish loading.' }), run), '3 unsent. The chat did not finish loading.');
  assert.equal(unsendChatText(chat('done', { reactions: 1 }), { ...run, reactions: true }), '3 unsent, 1 reaction');
  assert.equal(unsendChatText(chat('done', { reactions: 2 }), { ...run, what: 'reactions', reactions: true }), '2 reactions');
});

test('Mutual Checker: labels, search, progress and the CSV', () => {
  assert.deepEqual(MUTUAL_VIEWS.map((view) => mutualViewLabel(view, true)), ['Don\'t follow you back', 'You don\'t follow back', 'Mutual']);
  assert.deepEqual(MUTUAL_VIEWS.map((view) => mutualViewLabel(view)), ['Don\'t follow back', 'Not followed back', 'Mutual']);
  const lists = { notFollowingBack: [{ id: '1', username: 'idol' }], notFollowedBack: [{ id: '2', username: 'fan.one' }, { id: '4', username: 'bad name,"=1' }], mutual: [{ id: '3', username: 'pal' }] };
  assert.deepEqual(mutualRows(lists.notFollowedBack, '@FAN').map((row) => row.id), ['2']);
  assert.equal(mutualCsv(lists), 'relation,username,profile\r\n"Don\'t follow back",idol,https://www.instagram.com/idol/\r\n"Not followed back",fan.one,https://www.instagram.com/fan.one/\r\n"Mutual",pal,https://www.instagram.com/pal/\r\n');
  assert.equal(mutualFileName('@some.one', new Date(2026, 11, 25, 9).getTime()), 'insta-toolbox-mutual-some.one-2026-12-25.csv');
  const check = { username: 'pal', list: '', pass: 1, waitingUntil: 0, found: { followers: 0, following: 0 }, total: { followers: null, following: null } };
  assert.equal(mutualProgress(null).text, '');
  assert.equal(mutualProgress(check).text, 'Opening @pal.');
  const reading = { ...check, list: 'followers', found: { followers: 325, following: 0 }, total: { followers: 1_406, following: 219 } };
  assert.deepEqual(mutualProgress(reading), { text: 'Reading followers: 325 of 1,406.', ratio: 0.2 });
  assert.match(mutualProgress({ ...reading, pass: 2 }).text, /Reading again for accounts Instagram left out/);
  assert.match(mutualProgress({ ...reading, waitingUntil: 600_000 }, 0).text, /Carries on in 10 min/);
});

test('DM Unsend and the Mutual Checker are in the page, hidden outside the app', async () => {
  const html = await readFile(new URL('../browser-extension/dashboard.html', import.meta.url), 'utf8');
  for (const [name, label] of [['unsend', 'DM Unsend'], ['mutual', 'Mutual Checker']]) {
    assert.match(html, new RegExp(`id="tab-${name}" data-section="${name}" aria-controls="panel-${name}"[^>]*hidden>${label}<`));
    assert.match(html, new RegExp(`<section class="panel" id="panel-${name}" role="tabpanel" aria-labelledby="tab-${name}" hidden>`));
    assert.equal(sectionFromHash(`#${name}`, true, 'desktop'), name);
    assert.equal(sectionFromHash(`#${name}`, true), 'feed');
  }
  const page = await readFile(new URL('../browser-extension/dashboard.js', import.meta.url), 'utf8');
  assert.match(page, /send\('unsendStart', \{ \.\.\.unsendForm\.request, confirm: 'unsend' \}\)/, 'only the confirmation starts a run');
  assert.equal((page.match(/'unsendStart'/g) || []).length, 1);
});
