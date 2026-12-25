# Changelog

This project uses [Semantic Versioning](https://semver.org/).

## 5.1.0 - 2026-12-25

- The app has DM Unsend: pick chats (up to 50 a run), choose all your
  messages, the newest, the oldest or only your reactions, and confirm once.
  Chats are worked through one at a time in the app's Instagram tab, with
  progress per chat, Stop, and a notification at the end. Watch does not
  report messages removed this way.
- The app has a Mutual Checker: your own account at once, anyone else by
  username or profile link, with search, copy and a CSV download. It replaces
  the follow-back lists under People.
- Watch reads lists of a thousand accounts or more to the end. Instagram
  reshuffles them on every request, and Watch gave up one or two accounts
  short, so unfollows there were never reported.
- Electron 44.13.3, electron-builder 26.18.0, current GitHub Actions, and
  patched semver, minimatch and glob build dependencies.
- Inbox and DM tests no longer depend on how busy the computer is.

## 5.0.3 - 2026-12-17

- The author is now cel3bi (formerly slaveofsolace): the package and
  userscript author, the licence, the toolbox credit line and the support
  link. The app ID and the userscript namespace are unchanged, so installs
  update in place.

## 5.0.2 - 2026-12-17

- Watch settles someone missing from a list in the same check, with a
  profile lookup and a search of that list: a missing profile shows as
  deactivated or deleted (or, on your own lists, blocked you), otherwise the
  unfollow is confirmed, or dropped when the search finds them. Maybes left
  by 5.0.1 are settled on the next check.
- Clicking a Watch notification opens the app on the feed, also later from
  the Windows notification center. Notifications are kept until clicked.
- A maximized Watch window brought back from the tray keeps drawing.
- The feed has a search box, People lists who doesn't follow you back and
  whom you don't follow back, and Alerts can send a test notification.
- Updates, userscript update URLs and links use the repository's current
  address, `cel3bi/Insta-Toolbox`.

## 5.0.1 - 2026-12-02

- Watch's hourly request limit holds across restarts: before its first
  check, Watch counts the requests of the last hour from its request log.
  Restarting the app had started the limit from zero.
- The README and install guide link straight to the Windows installer and
  the macOS DMG, with a shorter three-step setup.

## 5.0.0 - 2026-12-01

- Watch replaces Friend Watch and runs in the Insta Toolbox app for Windows
  and macOS. It tracks your follows and followers and those of up to 10
  people you choose, unsent DMs, stories deleted early, fewer posts, and
  accounts that become unavailable or come back. A removal shows as maybe at
  once and is confirmed by a second read.
- Watch reads whole lists only, counts accounts Instagram hides, reads long
  lists in steps, resumes interrupted reads, and keeps to an hourly request
  budget with back-off. A friend's long list leaves 60 requests an hour for
  your own lists and DMs, and lists Instagram does not show you (private
  accounts) never become a starting point.
- The app is set up inside itself, signs in to Instagram in its own
  Instagram tab (which can pop out), lives in the tray, can start with
  Windows, and updates itself from GitHub releases. On macOS it links to the download instead. The Windows installer
  installs in one step for your account and opens the app.
- The Tampermonkey Watch tab saves your Friend Watch 4.7 history as a file
  the app imports, lists included.
- Live Like Me in the app follows, likes and unfollows within hourly and
  daily limits and active hours, with a dry run (it stops after 25 planned
  steps) and a full log. Each action is confirmed by the button it clicked.
- Tampermonkey keeps Mutual Checker, Presence and DM Unsend. Its Watch tab
  links to the app, and it stands down when the Chrome extension build is
  installed. The extension stays in the repository, unreleased.
- Releases publish the userscript and the app with its update files. The web
  package stays on hold at 4.3.1.
- Pin patched `cross-spawn` 7.1.2 for the build tools.

## 4.7.0 - 2026-11-30

- Friend Watch has its own tab with a new-changes badge, reads live lists by
  your account ID instead of the stale profile header, confirms unfollows with
  a second read in the same check, checks every 30 minutes by default, and
  adds friends with one click from your own followers and following.
- Presence opens on Live Like Me with a live dashboard, a pace choice and
  optional hourly limits; a single unconfirmed result no longer ends a long
  run.

## 4.6.2 - 2026-11-30

- Mutual Checker re-reads lists Instagram reshuffles and combines the reads
  until every served account is found, reads other accounts by their ID, and
  names the real cause when a list stays partial.
- A scrolling read waits for a hidden Instagram tab to become visible instead
  of ending early.
- Friend Watch never treats a read with withheld accounts as a whole list, so
  it cannot report a false unfollow from it.

## 4.6.1 - 2026-11-30

- Friend Watch adds a friend without a separate check first, and the first
  friend turns automatic checks on.
- Mutual Checker pauses a background Friend Watch read when you start a check,
  and one link opens your profile and confirms totals there once Instagram
  shows the signed-in account.
- Growth reads your own Following itself when it is missing.
- Ghost Mode shows the read-receipt notice as text instead of a required
  checkbox. Confirmations before irreversible actions are unchanged.

## 4.6.0 - 2026-11-30

- Add Friend Watch: scheduled, local notifications when people follow or
  unfollow you, and when up to five friends from your Followers or Following
  follow or unfollow someone. Changes between you and watched friends are
  highlighted.
- Read friends only by the numeric IDs Instagram returned in your own list
  rows, through the existing list route. The first check saves a starting
  point, unfinished lists are ignored, and unfollows need two finished checks
  in a row.
- Run in your own browser on a 2 to 24 hour schedule with one tab leading,
  shared rate-limit pauses and desktop notifications. No new grants, endpoints
  or connectors.

## 4.5.0 - 2026-11-27

- Repair Mutual Checker after Instagram retired both account lookups it used.
  Live on 2026-11-27 they returned HTTP 404 for signed-in and signed-out tabs,
  while the follower list route still worked. Checks started away from the
  subject's profile failed with "Open @account's profile" or HTTP 404.
- Check the signed-in account's own lists through the working list route. The
  numeric ID is bound only when Instagram's rendered viewer record, rendered
  app identity and visible navigation agree, and is re-verified between and
  after the lists. Totals come only from the exact open profile; otherwise
  results stay partial and ask for a rerun from the profile.
- Report a tab with no signed-in account instead of an account change. Other
  accounts keep the native-profile path. No grants, endpoints or storage change.
- Recognize sent messages in Instagram's current DM layout. Message lanes now
  compute `flow-end` / `flow-start`; the ownership check accepted only
  `flex-end` / `flex-start`, so Unsend found none of the user's messages and
  scrolled up hunting for one before its first removal.
- Restore DM Unsend, reaction cleanup and Ghost Mode to the 4.3.9 code,
  the last version with a verified live removal. Withdraw the 4.3.10
  discovery-recovery checkpoint and its tab-storage write.

## 4.3.10 - 2026-11-10 (development)

- Preserve bounded conversation observations in private tab storage before
  opening the next chat. Instagram page reloads can no longer silently erase
  all earlier discoveries. Restoring is explicit, partial and time limited.
- Discard selections and approvals on reload. Recovered names are historical;
  cleanup requires a new exact review and managed tabs that reverify the
  current account, thread and message ownership. No cleanup resumes itself.
- Cancel pending restoration when Stop is pressed, including after a previous
  cleanup. Add replacement-document, expiry, account-change and Stop coverage.
- Retain the verified 4.3.9 list, Presence, export and one-message results under
  their original version. Installed recovery and Ghost execution acceptance
  remain required. Official publication remains held.

## 4.3.9 - 2026-11-10 (development)

- Avoid repeatedly searching native-list profile avatars for account navigation.
  Reject dialog rows before geometry and ancestor scans while retaining actual
  navigation and scoped backdrop validation.
- Add large-list regressions for visible and hidden navigation and qualified
  native-list account proof. Both new cases and 222 neighboring checks pass;
  installed retesting must resolve the observed list stalls.
- Preserve the version-labelled 4.3.8 timed Presence and history results. Its
  377 verified activities and passing local/CI checks do not establish complete
  native-list acceptance. Official release remains held.

## 4.3.8 - 2026-11-10 (development)

- Replace cached history snapshots with independent private changes and
  acknowledged writes. Preserve same-account events across tabs and retain
  actor/run isolation. Async history controls wait for initial readiness,
  retry on reopening, report write state quietly and confirm Clear only after
  acknowledgement. The history component passed 85 checks and review.
- Keep discovered views explicitly partial across tabs. Clear fences older or
  concurrent waiting history when discovered; retain the private legacy backup
  and quarantine later import after Clear. Keep 500 visible/export entries and
  bounded cleanup without global freshness or physical-erasure promises.
- Add four private manager-storage grants and no network, cookie or domain
  permission. Preserve legacy grants, identity and held release safeguards.
- Permit one native empty-skeleton to typed-dialog handoff inside the same
  newly opened portal. Retain fresh account controls, exact counts, Stop and
  deadlines; accept rows only after full scoped validation. Native review and
  209 focused checks passed. Keep routine history updates quiet.
- Generate the development candidate and pass all required local source,
  package, native, sandbox, background and rendered gates. All eight candidate
  CI checks and installed activation passed. The timed Presence run completed
  377 activities and retained all prior history; native list stalls keep full
  acceptance and official release held.

## 4.3.7 - 2026-11-10 (development)

- Repair Presence history loading when startup account verification arrives
  after the panel mounts. Bind each logger and reviewed run to its verified
  history scope, including queued writes and late outcomes.
- Wait through the exact native list's loading and fade using fresh read-only
  context proof. Preserve strict account controls and dialog identity, ignore
  non-rendered SVG titles, and accept rows or saved results only after full
  visible scoped validation and stored-draft continuity checks.
- Keep opening and row readiness within the existing shared deadline, with
  Stop and drift guards intact. Preserve storage keys, history schema, grants
  and action authority. Both functional reviews and focused checks passed;
  generation, the local matrix and all eight candidate CI checks passed.
  Installed activation and cold history retention passed; known multi-tab and
  native-handoff failures keep full acceptance on hold. No official release
  is recorded.

## 4.3.6 - 2026-11-10 (development)

- Ignore nested music/audio routes when identifying a post for Live like me.
  Match only full canonical post and reel paths so a music link cannot create
  a second content identity and cause a valid post to be skipped.
- Keep audio-only articles, conflicting canonical post IDs and duplicate Like
  controls ineligible. Account, review and verified-outcome guards remain
  unchanged.
- Restore a saved read-only Growth seed draft when account verification becomes
  available after page startup. Retry once through the existing context
  observer only while the original route, account and fresh Following basis
  still match. Edits, new work, busy state or evidence drift cancel the retry;
  restoration never reads seeds or restores action approval.

## 4.3.5 - 2026-11-09 (development)

- Start native list collection when verified rows and their actual scroll
  container are available, even while a trailing pagination loader is mounted.
- Check loader visibility against CSS, the dialog, clipping containers and the
  viewport. A clipped loader cannot stall startup; a visible loader still
  prevents an unproven end from being called complete.
- Retain native loading timeouts as partial Growth draft evidence without
  creating candidates or action authority. Keep exact empty-list safeguards,
  fresh ending totals, Stop and manual scan defaults unchanged.

## 4.3.4 - 2026-11-09 (development)

- Wait for native profile lists to finish their initial loading before scanning
  rows. A mounted dialog alone does not establish readiness or an empty list.
- Keep Stop responsive during the bounded readiness wait. If initial loading
  times out, preserve observed rows separately, keep the saved comparison and
  leave the current list open with retry guidance instead of advancing.
- Ignore hidden loading indicators and keep exact owner, dialog and fresh
  ending-count checks. Manual list scans retain their existing default timing.

## 4.3.3 - 2026-11-09 (development)

- Read the exact open profile's native Followers and Following lists when both
  existing account lookup routes are unavailable. Keep fresh owner, count,
  account and dialog checks throughout the read.
- Preserve the saved comparison on interruption and offer a separate download
  for the partial native read.
- Collect selected Growth seed lists through explicit profile visits when
  account lookups are unavailable. Retain an expiring read-only draft across
  navigation, including each seed's source and completeness. Follow and later
  Unfollow actions still need their own fresh review.
- Verify account navigation behind the exact native list backdrop without
  restoring cached identity or broadening ordinary account detection.

## 4.3.2 - 2026-11-09 (development)

- Identify the signed-in account from verified navigation instead of unrelated
  feed and story avatars.
- Resolve an exact account through the existing profile lookup when Instagram's
  search route returns 404 or 410. Keep identity, restriction and rate-limit
  checks in place without adding another endpoint.
- Show incremental manual-list progress and a dedicated Stop control. Retain
  captured rows on cancellation, and require a fresh, owner-bound final count
  before labelling a list complete.
- Preserve Live like me activity, duration and break choices. Keep verified
  progress visible while Pause or Stop settles an in-flight result.
- Bind reviewed growth actions to the current account, exact targets and original
  expiry; retain uncertain outcomes for reconciliation before another action.
- Recognize current profile counters and profile-prefixed post links. Read
  visible carousel markers inside each post link while keeping unproven media
  and dates unknown. Keep sampled insights and partial comparisons distinct.
- Improve narrow layouts, empty-state guidance and text/control contrast.
- Show every selected thread in the Ghost Mode confirmation before cleanup.
- Patch build dependencies and update macOS CI to a supported Intel runner.
  Retain reviewed screenshot provenance and exact pixel checks across versions.
- Publish future updates through Tampermonkey only; keep all other public
  downloads pinned to 4.3.1 and preserve their package checks. Gate Pages
  deployment so later web artifacts do not replace the held PWA.

## 4.3.1 - 2026-10-05

- Make Tampermonkey the active update channel. Mark extension, desktop and
  web/PWA packages on hold after 4.3.1; retain their version-pinned downloads.
- Keep worker navigation valid after delayed background layout callbacks; Stop
  and approval expiry still prevent further actions.
- Ghost workers recover when Instagram redirects a new conversation tab to the inbox. They find the assigned conversation through native rows before starting Unsend.
- Worker launch correlation survives same-tab navigation. Failed navigation reports a cause instead of leaving an idle worker.
- Finished ten-tab batches close before the next opens; Stop cancels conversation loading as well as cleanup.
- Update Electron, archive tooling and pinned GitHub Actions; adapt archive verification to the new module exports.

## 4.3.0 - 2026-10-05

- Run **Start Ghost Mode** in groups of ten conversation tabs. Finish and close each group before opening the next; a smaller final group runs automatically.
- Show batch progress and keep selected cleanup sizes configurable from one to ten without changing saved preferences.
- Pause before opening another group if a managed tab cannot close. Keep retries and unfinished outcomes visible.
- Review growth candidates from selected accounts' mutuals and track verified follows for a later 7–14 day Unfollow review.
- Keep narrow Ghost review fields inside the panel, including macOS and 200% zoom.
- Update installation downloads and all delivery versions together; patch the build-time HTTP cache dependency.

## 4.2.1 - 2026-09-25

- Start inbox discovery at the top and keep the desktop conversation rail in place. Recognize the selected conversation without waiting for an unnecessary route change.
- Wait for the Home feed to load before Presence looks for posts. Support native reels links and skip temporarily empty activities while other selected activities continue.
- Apply newest/oldest message choices to each Ghost worker and name the count in its confirmation.
- Add an optional reaction count under Message options; leave it blank to remove all your reactions.
- Resolve individual reactions inside mixed-emoji badges instead of waiting for a combined emoji that no participant selected. Preserve exact flag, keycap and skin-tone variants.
- Wait for the native reaction popup to finish opening before rechecking the account. Add **Remove reactions only** under Message options to retry without unsending another message.
- Keep cleanup checkbox labels readable after switching between light and dark themes.

## 4.2.0 - 2026-09-24

- Keep Live like me running continuously for the selected duration. Scheduled breaks are optional and off by default; the hidden 200-action limit is removed. Empty feeds use short, bounded backoff instead of a long rest.
- Add a visible **Start Ghost Mode** button. It discovers available conversations, confirms the exact inventory, then opens the selected number of managed worker tabs through the existing Unsend engine.
- Retry an unopened worker tab at most twice with fresh launch identities. Never restart an already-active worker on a missing heartbeat. Account changes and restrictions pause the shared job.
- Add read-only loaded-post insights alongside Mutual Checker: post links, linked hashtags, available media/date information, and text/JSON reports. Samples stay labelled; no extra Instagram requests or remote services are added.
- Keep partial mutual comparisons visible and downloadable. The reviewed external collectors offer no verified way to recover records Instagram omits.


## 4.1.6 - 2026-09-24

- Keep Ghost discovery out of Instagram's Notes strip, including native HTML lists without an explicit ARIA role. Only conversation rows enter the inventory.
- Find messages in short, non-scrolling conversations with deeply nested message containers. A three-message chat no longer finishes without selecting its messages.
- Keep reaction cleanup working while Instagram hides the conversation behind its Reactions popup. Reaction badges remain separate from message content, and the signed-in account is rechecked without mistaking nested profile links for different accounts.
- Do not count an edited or still-loading message as unsent after a confirmation closes. Actual payload removal and retained-slot replacements remain supported.
- Keep Mutual Checker running when a later page repeats an account without its previously supplied numeric ID. Conflicting explicit IDs still produce an error.
- Include the Ghost worker, history traversal, and Presence story-navigation repairs from 4.1.5 in the stable Tampermonkey release.

## 4.1.5 - 2026-09-19

- Ghost workers wait for the conversation to load, reuse a bounded tab pool, and keep progress when a conversation cannot be opened. Only tabs launched by the reviewed job can join it.
- Ghost retries message-menu failures without misreporting them as deletions. Stop lets a dispatched removal settle before closing its tab.
- Inbox discovery opens the native inbox automatically and waits for delayed pages instead of stopping at the first bottom edge or overlapping window.
- All-message Unsend processes newly loaded rows as they arrive. Oldest and Newest selections retain their ordering. A failed row does not abandon the remaining history, and long runs have no message-count quota.
- Voice-note ownership includes waveform-only messages. Playback progress no longer changes a message's identity, and reverse-layout scroll anchoring is handled during removal checks.
- Presence recognizes loaded stories without slide IDs in their URLs, verifies same-URL story advances, closes stories and notifications before changing activities, and records results during the run.

## 4.1.4 - 2026-09-19

- Recognize voice-note waveforms and playback controls as part of the exact message payload, so a removed voice message is not mistaken for an unchanged virtual row.
- Keep Presence bound to the verified signed-in account while Instagram temporarily hides account navigation in story and full-screen views.
- Treat Presence target searches as active work and keep the toolbox status on Presence while it moves between Instagram surfaces.
- Retry an unchanged sent message through its exact native menu up to five times instead of ending the conversation pass after the first unverified result.
- Continue the direct Unsend traversal after a genuinely recycled or unprovable row, keep verified removals counted separately, and report unresolved outcomes after the remaining messages are checked.
- Accept Instagram's retained and recycled virtual message groups when the exact confirmed payload has disappeared or changed, without treating preview edits or received messages as sent-message proof.
- Recognize duplicated Instagram navigation labels such as `HomeHome`, so Presence can leave a DM view and start its reviewed feed search.
- Keep Ghost worker uncertainty handling, exact-thread authorization, adaptive pacing, Stop, expiry, and restriction handling unchanged.

## 4.1.3 - 2026-09-19

- Start each Live like me cycle with visible target searches and two short retries before the first scheduled rest.
- Count only verified actions toward a Presence burst so skipped targets do not trigger extra quiet windows.
- Preserve whole-conversation Unsend progress after each verified removal instead of returning to the newest message.
- Wait for delayed oldest-history loading and prove a stable boundary before declaring the conversation exhausted.
- Keep finite newest/oldest scopes, exact ownership, thread authorization, removal proof, Stop, and restriction handling unchanged.

## 4.1.2 - 2026-09-18

- Verify confirmed Unsend results when Instagram removes the exact native message group but retains its outer virtual-list slot.
- Require one matching native payload to disappear, keep duplicate-text handling exact, and reject remounts, edits, loading transitions, or missing confirmation settlement.
- Discover current Instagram story-tray tiles and post actions exposed as accessible role buttons instead of relying on legacy story links or native `button` elements.
- Keep Presence bound to the reviewed visible control and verify the resulting story viewer or action state before recording success.
- Preserve DM ownership checks, exact-thread confirmation, adaptive pacing, Ghost checkpoints, and restriction stops.

## 4.1.1 - 2026-09-18

- Keep delayed but verified message removals from being reported as uncertain by giving the stable postcondition its own full settlement window.
- Verify keyed message removals across native bottom anchoring and exact virtual-scroller replacement while retaining strict neighbor and conversation checks.
- Keep Stop from starting another removal while still settling the exact action already dispatched.
- Open stories through one exact visible profile and its story control. Presence no longer activates a discovered story link directly or accepts unrelated page media as proof.
- Preserve Ghost checkpoints, exact-thread authorization, ownership checks, normal 1–2 second pacing, and fail-closed handling for genuinely unproven outcomes.

## 4.1.0 - 2026-09-18

- Restore multi-message Unsend traversal after Instagram recycles a virtual message row, while retaining exact ownership and removal checks.
- Add reviewed Ghost worker tabs for selected conversations. Tabs may open in front or in the background; destructive actions remain account-paced and run one conversation at a time.
- Replace Presence's manual queue panel with direct activities and a finite **Live like me** session that uses Instagram's visible controls, scheduled quiet periods, Pause, Resume, and Stop.
- Add a bounded per-account Presence activity log with recent results in the toolbox, a separate resizable log window, JSON download, and clear control.
- Keep Presence and Ghost mutually exclusive in the same browser profile, and stop on changed account, conversation, restrictions, lost worker state, or uncertain results.
- Tighten tool spacing, dropdown geometry, responsive layouts, and storage-failure reporting without changing Mutual Checker data contracts.

## 4.0.1 - 2026-09-18

- Recognize sent story and quoted replies when selecting the newest message.
- Verify native removals across timestamp changes and history backfill without mistaking recycled rows for success.
- Enable the optional userscript reaction follow-up after Unsend, with exact signed-in-account ownership proof, separate result accounting, and stop-on-uncertainty behavior. Authenticated disposable-reaction acceptance remains pending.
- Group settings into Appearance, Cleanup defaults, Execution, and Data and troubleshooting; preserve existing preferences and separate appearance and layout resets.
- Restore pre-Fast single-conversation traversal and adaptive 1–2 second pacing. Remove the speed selector and normalize saved Fast preferences without changing other settings.
- Clean up cancelled waits and strengthen removal verification for recycled rows, temporary loading states, and reverted changes.
- Stop safely on page suspension or lost evidence while preserving verified and uncertain outcomes separately.
- Make blur and completion-summary preferences consistent across the extension and userscript.
- Add reviewed, serial Ghost mode to the userscript: scan every inbox section Instagram exposes, select exact conversations, confirm, and use the existing Unsend runner with Pause, Skip, and Stop. Native acceptance remains pending.
- Keep managed worker tabs unavailable until their browser integration passes acceptance.
- Replace the Presence plan builder with five direct activities, one finite maximum, and Start, Pause, Resume, and Stop controls.
- Keep Presence review authority in memory, require exact visible Instagram targets and postconditions, and stop on uncertain outcomes.
- Serialize Presence and Ghost through one verified account lane so the two modes cannot click concurrently in the same browser profile.

## 3.1.12 - 2026-09-12

- Allow partial Mutual Checker results to supply Follow / Unfollow targets, with uncertainty shown in the existing review and confirmation.
- Keep a newly opened confirmation visible when a delayed close event arrives from the previous review.
- Keep verified partial comparisons visible while explaining viewer-age filtering as one known Instagram-side cause.
- Link the signed-in account to Accounts Center and preserve the same guidance in text and JSON downloads.
- Keep age filtering explicitly non-diagnostic because it does not explain every missing account.

## 3.1.11 - 2026-09-08

- Keep partial mutual comparisons visible, searchable, and downloadable.
- Label uncertain differences as “Not found” and explain missing-data limits in the panel, text report, and JSON.
- Preserve complete-list checks for comparison-based Follow / Unfollow runs.

## 3.1.10 - 2026-09-08

- Read exact follower and following counters from verified profile headers when Instagram uses `#` links. This avoids unnecessary profile-metadata requests before and after a comparison.
- Reject unrelated, hidden, ambiguous, rounded, or changing counters. Rate-limit cooldowns and incomplete-list protections remain unchanged.

## 3.1.9 - 2026-09-08

- Keep the single-pass background Mutual Checker workflow from 3.1.3, with no automatic list opening or alternate data-source fallback.
- Honor Instagram's Retry-After before retrying the interrupted request. Without a reset time, back off five minutes, then ten; show a countdown and keep Stop available.
- Preserve completed pages during retries and the saved comparison on failure. Do not infer non-mutuals from incomplete lists.
- Retain the DM conversation-change stop fix, response-body cancellation, storage compatibility, and patched dependencies.
- Update desktop build dependencies to xmldom 0.8.15 and js-yaml 4.3.2.

## 3.1.6 - 2026-09-07

- Check both lists in the background from an open profile, using its exact displayed totals instead of two extra profile-count requests.
- Recognize HTML rate-limit and sign-in responses before decoding JSON. Stop without retries or a manual-scan fallback.
- Keep the request timeout active through the response body and abort stalled downloads before retrying.
- Make manual list capture optional in the context banner. Preserve complete-only comparisons and previous results after failures.

## 3.1.5 - 2026-09-07

- Withhold Mutual Checker comparisons and comparison downloads until both lists are complete. Keep partial rows available separately under Advanced.
- Scan overlapping windows from the top of virtualized dialogs, retaining rows as Instagram recycles them and reacquiring replaced scrollers.
- Require an exact profile total for dialog completion; a quiet scrollbar alone is not proof.
- Reject limited or unfinished API responses even when their counts happen to match. Missing counters are no longer interpreted as zero.
- Preserve saved data while requiring a fresh scan of older dialog captures with unproven completion.

## 3.1.4 - 2026-09-06

- Stop DM Unsend and pending message checks when the open conversation changes, including browsers without navigation events.
- Cancel pending menu waits and release the run so another conversation can be used without refreshing.
- Update the fast-uri build dependency to 3.1.6.

## 3.1.3 - 2026-08-26

### Fixed

- Read Followers and Following with one cursor traversal instead of restarting the entire list.
- Match Instagram's current follow-list request shape and detect platform-limited lists.
- Explain missing cursors and limited lists without marking partial comparisons complete.
- Keep progress tied to the single active traversal, including bounded request retries.

## 3.1.2 - 2026-08-26

### Added

- Browse, search, and progressively reveal all three Mutual Checker comparison groups inside the Instagram toolbox.
- Keep both downloads: a readable text report and the schema-1 JSON record under **Capture lists and export**.
- Show visible disclosure arrows on secondary tool sections in the extension and userscript.

### Fixed

- Retry incomplete relationship pagination with three isolated passes without combining changing memberships into a false complete result.
- Stop duplicate cursor pages from hanging, reacquire replaced list scrollers, ignore unrelated profile counters, and keep uncertain list ends partial.
- Replace the jumping Mutual Checker bar with verified count-based progress and an honest indeterminate state when the total is unknown.
- Prevent a failed manual rescan from presenting an older saved list as a new result.
- Replace stale rows after a complete rescan and isolate manual captures when the profile changes.
- Keep partial or differently sourced captures available for review and export without allowing them to create Follow or Unfollow targets.
- Show verified empty lists as scanned, replace failed-scan progress text, stack narrow result filters, and announce coarse progress and filtered counts.

## 3.1.1 - 2026-08-26

### Fixed

- Prevented duplicate **IT** launchers when more than one current userscript copy starts on the same page.
- Corrected the Tampermonkey guide with arrows on the exact Chrome permission and left-side Install controls.

### Changed

- Added direct support, issue, and Buy Me a Coffee links below the one-minute installation steps.

## 3.1.0 - 2026-08-26

### Changed

- Made the collapsed **IT** button draggable and keyboard-movable across the viewport.
- Added matching lower-left and lower-right resize controls to both in-page surfaces.
- Replaced the loose settings popover with a named modal that dims the page and closes when clicking outside it.
- Added accent, background blur, and collapsed-button size choices without changing saved tool data.
- Removed the redundant first-run card so the three tools open directly.
- Replaced the duplicated installer text with a three-step Tampermonkey guide and click-by-click images.

### Safety

- Follow, Unfollow, and DM Unsend behavior is unchanged. Each live run still requires its exact action confirmation and stops on an uncertain Instagram state.

## 3.0.0 - 2026-08-24

### Changed

- Prepared the public repository identity and release files for **Insta Toolbox**.
- Moved the userscript to `userscripts/insta-toolbox.user.js` and the stable GitHub release update channel.
- Reorganized the overlay around Mutual Checker, Follow / Unfollow, and DM Unsend while keeping the workspace app for imports, comparisons, reviewed plans, ledgers, and exports.
- Updated package metadata, offline cache generation, install documentation, and release automation for the 3.0 line.
- Raised the development and CI runtime to Node.js 24.

### Safety

- Live actions remain off until an action-specific confirmation mints a transient capability.
- Follow, Unfollow, and Unsend stop on changed targets, ambiguous controls, challenges, blocks, rate limits, expiry, or uncertain results.
- The `all` DM scope has no user quota; an internal watchdog only prevents an unbounded runaway process.

### Delivery

- Added a protected, artifact-promotion release workflow. It publishes the exact artifacts from a successful `main` CI run without rebuilding.
- Added SHA-pinned CodeQL, dependency review, Dependabot, weekly account-free compatibility, GitHub Pages deployment, SBOM generation, and provenance attestation.
- Added versioned compatibility and acceptance records.

### Breaking changes

- The 2.x userscript identity, old repository filenames, and raw-branch update URL are not retained as aliases.
- Version 3.0 starts with new local identifiers. It does not read, migrate, or
  delete 2.x browser or desktop state.
- Remove any enabled 2.x script before installing 3.0.

## 2.0.3 - 2026-08-24

- Unified public branding, icons, desktop packaging, and release filenames.
- Added universal macOS package verification and bounded desktop startup recovery.

## 2.0.2 - 2026-08-24

- Restored streaming DM traversal across virtualized conversations.
- Added compact overlay geometry, checksum manifests, and authenticated one-message Unsend acceptance.

Earlier development history is available through the repository tags and commit log.
