# Watch

Watch tells you when something changes around your Instagram account. It covers:

- who follows and unfollows you, and who you follow or stop following;
- what up to 10 people you pick do: who they follow and unfollow, and who follows or unfollows them;
- DMs someone unsends, including the text if you choose to keep it;
- stories a watched person deletes before their 24 hours are up;
- a watched person's post count going down (a post deleted or archived).

Watch replaces Friend Watch from 4.6 and 4.7.

## Where it runs

**Insta Toolbox app.** Watch runs in the desktop app for Windows and macOS. The app checks around the clock from the tray, with or without a browser open. You sign in to Instagram yourself, once, in the app's own Instagram tab. **Pop out** moves that tab into its own window; closing the window brings it back. You get:

- the full dashboard (feed with search, people with follow-back lists, kept messages, log, settings);
- notifications and an optional daily summary; clicking a notification opens the feed, also later from the notification center. The window title and the tray show the number of new changes;
- unsent-DM tracking, which starts after you open your Instagram inbox once in the app's Instagram tab.

Setup happens in the app. It asks whether Insta Toolbox should start with Windows (open at login on macOS), in the tray. Closing the window keeps the app running. See [installation](INSTALLATION.md#insta-toolbox-app).

**Tampermonkey script.** The Watch tab explains that Watch runs in the app and links to it. Tampermonkey does not run Watch checks.

**Chrome extension (advanced, unreleased).** The repository also contains a Chrome extension build of Watch. It checks in the background whenever Chrome is open and can mirror its history to the desktop app. It is not released.

## How changes are decided

- **First read.** The first complete read of a list is a quiet starting point. It reports nothing.
- **Someone new.** Someone who appears after a complete read is new, and is reported at once.
- **Someone missing.** Someone missing from a complete read is checked in the same check: Watch looks up their profile, then searches the list for them. Found means nothing changed, so nothing is reported (the log keeps a note); gone means confirmed. Up to 10 people per list are checked this way; anyone past that shows as **maybe** and is settled on the next check.
- **Partial reads.** A partial read never removes anyone. Instagram serves lists in shifting pages and sometimes holds accounts back, so a read only counts as complete when one of these is true:
  - one pass ended with every row a different account;
  - repeated passes stopped finding anyone new. Instagram reshuffles long lists on every request, so a list of a thousand accounts or more can take up to 12 passes, spread over the hour.

  Pages where Instagram skipped rows are never complete.
- **Lists you can't see.** When a friend's list comes back empty but their profile shows people in it (a private account you don't follow, for example), Watch says so on their card and keeps no record of it. If Instagram shows the list later, that first read is a quiet starting point.
- **Why someone is gone.** The profile check says which of these it was:
  - **unfollowed**: their profile is still there;
  - **deactivated or deleted**: their profile is gone too. On your own lists this can also mean they blocked you, which Instagram shows the same way;
  - **they removed you, or you unfollowed on another device**. Watch notices when you confirm an Unfollow on Instagram in this browser.

  Unavailable accounts are rechecked daily, and you hear if they come back.
- **Unsent DMs.** Messages you remove with the app's own [DM Unsend](APP_TOOLS.md) are not reported. A message Watch saw before that is missing from a later read covering its time was unsent. Instagram removes it completely. A message sent and unsent between two DM checks is never seen; the DM check interval is a setting (2, 5, 15 or 30 minutes).
- **Deleted stories.** A story that leaves a watched person's live stories before its 24 hours are up was deleted. Stories that simply expired are not reported. Reading stories never marks them as watched.

## Schedule and limits

**Adaptive (default):**

| What | How often |
|---|---|
| Your own lists | Every 15 minutes |
| Each friend | Every hour; every 3 hours when a list has 500 or more accounts, every 6 hours at 2,000 or more |
| Stories | Every 2 hours |
| Post counts | Every 6 hours |

**Fixed:** everyone every 15 minutes, 30 minutes, or 1, 2 or 6 hours.

**Order:** whoever has waited longest is read first. One person failing never stops the others; that person is retried in 15 minutes.

**Request budget:** an hourly budget (240 requests by default) caps all reads. Instagram serves lists 25 accounts at a time, so a long list costs many requests; a friend's list read always leaves 60 of them for your own lists and DMs, and picks up where it stopped when the budget frees up. If Instagram asks Watch to slow down, everything pauses for 15 minutes, then 1, 3 and 6 hours if it happens again. The status says until when.

**Number of people:** up to 10 by default. You can lift the limit; a single pop-up shows how often each person would then be read.

## Privacy

Everything stays on your computer, in the app's folder (or, for the extension build, in the extension's local storage).

Watch never posts, follows, likes, sends or marks anything as seen.

Under **Kept**, you choose what is saved for unsent DMs:

- a record only (who and when);
- text;
- text plus a small preview of photos;
- full photo and video copies.

In the extension build, media copies need a one-time permission for Instagram's media hosts.

Retention is your choice. The default keeps the feed until you clear it and the detailed request log for 30 days. Export and Clear are under Settings.

## Coming from 4.7

Friend Watch 4.6 and 4.7 kept their history in Tampermonkey, and updating to 5.0 leaves it there.

1. Open Instagram, then the Watch tab of the Insta Toolbox panel. Choose **Download Friend Watch history**. The button appears only when there is history to save.
2. In the app's Watch setup, choose **Import from 4.7** and pick that file. You can also import later under **Settings**.

Your watched people, the lists 4.7 had read completely and your change history carry over. If Friend Watch ran on more than one Instagram account, the file holds each of them, and the app imports the account you are signed in to.

A file saved with 4.7's own **Download changes** button also works, but it has no lists, so Watch's first read of each list is a quiet starting point.
