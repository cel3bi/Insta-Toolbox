# Insta Toolbox 5.1.0

Version **5.1.0** follows 5.0.3. The userscript and the desktop app are the
release channels. The web/PWA package stays on hold at
[4.3.1](https://github.com/cel3bi/Insta-Toolbox/releases/tag/v4.3.1). The
Chrome extension stays in the repository as an advanced, unreleased build.

## Install or update

Tampermonkey:

1. Install [Tampermonkey](https://www.tampermonkey.net/). In Chrome 138 or newer, enable **Allow User Scripts** in Tampermonkey's extension details; older Chrome and Edge use Developer Mode.
2. Open the [release install link](https://github.com/cel3bi/Insta-Toolbox/releases/latest/download/insta-toolbox.user.js). Choose **Install**, or **Update** if Insta Toolbox is already installed.
3. Reload Instagram and open **IT**. Keep one Insta Toolbox copy enabled.

The Insta Toolbox app:

1. Open the [latest release](https://github.com/cel3bi/Insta-Toolbox/releases/latest) and download `Insta-Toolbox-Setup-5.1.0.exe` for Windows, or `Insta-Toolbox-5.1.0-universal.dmg` for macOS. An installed 5.0.x app updates itself.
2. Check its SHA-256 against `SHA256SUMS.txt` from the same release.
3. Open it and follow Watch setup in the app. See [installation](INSTALLATION.md#insta-toolbox-app).

The release's `SHA256SUMS.txt` lists the SHA-256 of every published file.
Tampermonkey checks the stable release URL for updates, and the app checks the
latest release. The userscript keeps its identity; from 5.0.2 its update URLs
name the repository's current address, `cel3bi/Insta-Toolbox`, and from 5.0.3
its author is cel3bi.

## Changes since 5.0.3

- **DM Unsend in the app:** pick chats, choose all, the newest, the oldest or
  only your reactions, confirm once, and the app works through the chats in its
  Instagram tab. It uses the userscript's own engine, so a removal only counts
  once it is verified.
- **Mutual Checker in the app:** your own account is compared at once from
  Watch's lists; type a username for anyone else. Search, copy or download the
  lists as CSV.
- **Long lists:** Watch now finishes reading lists of a thousand accounts or
  more, so unfollows there are reported.

How both tools work: [APP_TOOLS.md](APP_TOOLS.md).

## Changes in 5.0.3

- **cel3bi:** the author name, the toolbox credit line, the licence and the
  support link say cel3bi. The app ID and the userscript namespace are
  unchanged, so both update in place.

## Changes in 5.0.2

- **Deactivated isn't unfollowed:** someone missing from a list is checked in
  the same check, with a profile lookup and a search of that list. A missing
  profile shows as deactivated or deleted; otherwise the unfollow is
  confirmed, or dropped if the search finds them. Maybes left by 5.0.1 are
  settled on the next check.
- **Notifications open the app:** Windows toasts carry an address registered
  for the app, so clicking one, also later from the notification center,
  opens the feed.
- **Window stuck after the tray:** a maximized Watch window brought back from
  the tray keeps drawing.
- **Additions:** feed search, follow-back lists on People, and a test
  notification button under Alerts.
- **Repository address:** updates, userscript update URLs and links use
  `cel3bi/Insta-Toolbox`.

## Changes in 5.0.1

- **Request limit across restarts:** Watch's hourly request limit was counted
  only while the app ran, so restarting the app started it from zero. Before
  its first check Watch now counts the requests of the last hour from its
  request log, Live Like Me's included.
- **Downloads:** the README and install guide link straight to the Windows
  installer and the macOS DMG, with a shorter three-step setup.

## Changes in 5.0.0 (since 4.7.0)

- **Watch replaces Friend Watch:** it runs in the Insta Toolbox app and tracks
  your follows and followers and those of up to 10 people you choose, unsent
  DMs, stories deleted early, fewer posts, and accounts that become
  unavailable or come back. A removal shows as maybe at once and is confirmed
  by a second read. See [Watch](WATCH.md).
- **A rebuilt engine:** whole lists only, accounts Instagram hides counted,
  long lists read in steps, resumable reads, an hourly request budget and
  back-off.
- **The Insta Toolbox app:** setup in the app, its own Instagram tab, the
  tray, Start with Windows (on by default), and updates from GitHub releases.
  On macOS it links to the download instead.
- **Live Like Me in the app:** follows, likes and unfollows within hourly and
  daily limits and active hours, with a dry run and a full log. See
  [Live Like Me in the app](LIVE_LIKE_ME_APP.md).
- **Tampermonkey:** keeps Mutual Checker, Presence and DM Unsend. Its Watch
  tab links to the app. It stands down when the Chrome extension build is
  installed.
- **Security:** patched `cross-spawn` 7.1.2 is pinned for the build tools.

## Changes in 4.7.0

- **Friend Watch tab and live lists:** Friend Watch has its own tab with a
  new-changes badge, reads your lists by your account ID instead of the stale
  profile header, confirms unfollows with a second read in the same check, and
  checks every 30 minutes by default.
- **Live Like Me first:** Presence opens on Live Like Me with a live
  dashboard, a pace choice and optional hourly limits; one unconfirmed result
  no longer ends a long run.

## Changes in 4.6.2

- **Mutual Checker reads whole lists where Instagram allows it:** shuffled
  lists are re-read and combined until every served account is found, other
  accounts are read by their ID, and partial results name the real cause.
  A scrolling read waits for a hidden tab. Friend Watch never treats a read
  with withheld accounts as whole.

## Changes in 4.6.1

- **Fewer clicks:** Friend Watch adds friends without a separate check and
  turns automatic checks on for the first friend; Mutual Checker pauses a
  background Friend Watch read and confirms totals in one click; Growth reads
  your Following itself; Ghost Mode no longer needs a read-receipt checkbox.
  Confirmations before irreversible actions are unchanged.

## Changes in 4.6.0

- **Friend Watch:** scheduled, local follow and unfollow notifications for your
  account and up to five friends from your Followers or Following, with changes
  between you highlighted. Unfollows need two finished checks in a row; it runs
  24/7 in a browser on a computer that stays on. See [Friend Watch](FRIEND_WATCH.md).

## Changes in 4.5.0

- **Mutual Checker:** works again after Instagram retired its account lookups;
  your own account is read through the list route bound to the signed-in
  account.
- **DM Unsend:** recognizes your messages in Instagram's current layout.

See the [changelog](../CHANGELOG.md), [5.1.0 acceptance](acceptance/5.1.0.md)
and [5.1.0 compatibility](compatibility/5.1.0.md).

## Verification

Full local and CI results for the exact candidate are recorded in its pull
request; live results are in the [acceptance record](acceptance/5.0.2.md).
Publication promotes the exact successful main CI artifacts through the
protected release workflow. `latest.yml` and `latest-mac.yml` are checked
against their package's version and SHA-512 first.
