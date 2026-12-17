import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  OPEN_SCHEME, openUrl, openingNotification, sectionFromArgv, sectionFromOpenUrl, toastXml,
} from '../desktop/notifications.mjs';

test('open addresses name a Watch section and nothing else', () => {
  assert.equal(OPEN_SCHEME, 'insta-toolbox-open');
  assert.equal(openUrl('feed'), 'insta-toolbox-open://watch/feed');
  assert.equal(openUrl('live'), 'insta-toolbox-open://watch/live');
  assert.equal(openUrl('javascript:alert(1)'), 'insta-toolbox-open://watch/feed');
  assert.equal(sectionFromOpenUrl('insta-toolbox-open://watch/live'), 'live');
  assert.equal(sectionFromOpenUrl('insta-toolbox-open://watch/live/'), 'live');
  assert.equal(sectionFromOpenUrl('insta-toolbox-open://watch/elsewhere'), 'feed');
  assert.equal(sectionFromOpenUrl('insta-toolbox-open://other/feed'), null);
  assert.equal(sectionFromOpenUrl('https://www.instagram.com/'), null);
  assert.equal(sectionFromOpenUrl('not a url'), null);
  assert.equal(sectionFromArgv(['C:\\app\\Insta Toolbox.exe', '--flag', 'insta-toolbox-open://watch/feed']), 'feed');
  assert.equal(sectionFromArgv(['C:\\app\\Insta Toolbox.exe', '--watch-background']), null);
  assert.equal(sectionFromArgv(undefined), null);
});

test('a Windows toast opens its section through the registered address, with its text escaped', () => {
  const xml = toastXml({ title: 'Insta Toolbox Watch', body: '@a & @b <unfollowed> "you"', section: 'feed', silent: true });
  assert.match(xml, /^<toast launch="insta-toolbox-open:\/\/watch\/feed" activationType="protocol">/);
  assert.match(xml, /<text>@a &amp; @b &lt;unfollowed&gt; &quot;you&quot;<\/text>/);
  assert.match(xml, /<audio silent="true"\/><\/toast>$/);
  assert.doesNotMatch(toastXml({ title: 't', body: 'b' }), /audio/);
});

test('notifications are kept until clicked or closed, and only Windows gets the toast template', () => {
  const made = [];
  class FakeNotification {
    static isSupported() { return true; }
    constructor(options) { this.options = options; this.handlers = {}; this.shown = 0; made.push(this); }
    on(event, handler) { (this.handlers[event] ||= []).push(handler); }
    show() { this.shown += 1; }
    fire(event) { for (const handler of this.handlers[event] || []) handler(); }
  }
  const kept = new Set();
  const Windows = openingNotification(FakeNotification, { section: 'live', platform: 'win32', kept });
  assert.equal(Windows.isSupported(), true);
  const clicks = [];
  const note = new Windows({ title: 'Live Like Me paused', body: 'Instagram asked you to confirm your account.' });
  note.on('click', () => clicks.push('clicked'));
  note.show();
  assert.equal(made[0].shown, 1);
  assert.match(made[0].options.toastXml, /insta-toolbox-open:\/\/watch\/live/);
  assert.equal(made[0].options.title, 'Live Like Me paused');
  assert.equal(kept.size, 1, 'kept so its click still arrives');
  made[0].fire('click');
  assert.deepEqual(clicks, ['clicked']);
  assert.equal(kept.size, 0);
  const second = new Windows({ title: 'x', body: 'y' });
  second.show();
  made[1].fire('close');
  assert.equal(kept.size, 0);

  const Mac = openingNotification(FakeNotification, { section: 'feed', platform: 'darwin', kept });
  new Mac({ title: 'a', body: 'b' }).show();
  assert.equal('toastXml' in made[2].options, false, 'macOS uses its own notification click');
  assert.equal(openingNotification(null), null);
});

test('the app registers the address and routes it from a second launch, a cold start and macOS', async () => {
  const main = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /app\.on\('second-instance', \(_event, argv\) => \{[\s\S]*?openFromNotification\(sectionFromArgv\(argv\)\)/);
  assert.match(main, /app\.on\('open-url'/);
  assert.match(main, /const startSection = pendingSection \|\| sectionFromArgv\(process\.argv\);/);
  // A window back from the tray keeps drawing (see main.mjs).
  assert.match(main, /if \(process\.platform === 'win32'\) app\.commandLine\.appendSwitch\('disable-features', 'CalculateNativeWinOcclusion'\);\n\nconst hasSingleInstanceLock/);
  const host = await readFile(new URL('../desktop/watch-desktop.mjs', import.meta.url), 'utf8');
  assert.match(host, /app\.setAsDefaultProtocolClient\(OPEN_SCHEME\)/);
  assert.match(host, /Notification: notificationsFor\('feed'\)/);
  assert.match(host, /Notification: notificationsFor\('live'\)/);
  assert.match(host, /onAlertClick: \(\) => showSection\('feed'\)/);
  // A section asked of a window that is still being made waits for its page.
  assert.match(host, /if \(contents\.isLoading\(\) \|\| !isWatchPageUrl\(contents\.getURL\(\)\)\) contents\.once\('did-finish-load', send\);/);
  assert.match(host, /notify: \(\{ title, body \}\) => \{\n\s+const Opening = notificationsFor\('feed'\);[\s\S]*?note\.on\('click', \(\) => showSection\('feed'\)\);/);
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(pkg.build.protocols, [{ name: 'Insta Toolbox notifications', schemes: ['insta-toolbox-open'] }]);
});
