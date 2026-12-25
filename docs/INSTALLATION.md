# Install Insta Toolbox

## Choose a version

The current version is **5.1.0**. The install steps below use the release channel, which always serves the latest published release.

See [5.1.0 changes, checksums and validation](DEVELOPMENT_RELEASE.md). If Insta Toolbox is already installed, Tampermonkey offers **Update** instead of **Install**. Reload Instagram afterward.

**The userscript and the desktop app are the active update channels.** The web/PWA package and the old Chrome extension are **On hold after 4.3.1**. Existing downloads and local data remain available.

The Tampermonkey link always installs the latest published release. The app downloads come from the [latest release](https://github.com/cel3bi/Insta-Toolbox/releases/latest), and the app updates itself from there. Web and extension package links stay pinned to 4.3.1.

Tampermonkey is the quickest way to put the toolbox on Instagram. The app runs Watch and Live Like Me around the clock, and has [DM Unsend and the Mutual Checker](APP_TOOLS.md). The app and the 4.3.1 web build also provide the larger local workspace for imports, comparisons, reviewed plans, ledgers, and exports.

## Tampermonkey: about one minute

1. Install [Tampermonkey](https://www.tampermonkey.net/).

2. **Chrome, Edge or Brave:** open your browser's extensions page and select **Details** on Tampermonkey. Turn on **Allow User Scripts**. In Chrome, this page is `chrome://extensions/?id=dhdgffkkebhmkfjojejmpbldmpobfkfo`. Firefox and Safari skip this step.

   On Chrome 138 and newer, this is a separate permission from the script's
   enabled switch. An installed, enabled script cannot run until this permission
   is on. See [Tampermonkey's instructions](https://www.tampermonkey.net/faq.php?locale=en&q=Q209)
   and [Chrome's documentation](https://developer.chrome.com/docs/extensions/reference/api/userScripts#chrome_versions_138_and_newer_allow_user_scripts_toggle).

   ![Tampermonkey details page showing the Allow User Scripts switch](media/install/01-allow-user-scripts.png)

3. Open **[Install Insta Toolbox](https://github.com/cel3bi/Insta-Toolbox/releases/latest/download/insta-toolbox.user.js)**, then click the **Install** button on the left below the script details.

   ![Tampermonkey showing the Insta Toolbox userscript and its Install button](media/install/02-install-userscript.png)

4. Open or reload [Instagram](https://www.instagram.com/). Click **IT** or press `Alt+Shift+I`.

   ![The Insta Toolbox IT launcher after Instagram reloads](media/install/03-open-toolbox.png)

**You're done — enjoy! :)**

Need help or found a bug? [Submit a ticket](https://cel3bi.com/contact/) or [open an issue](https://github.com/cel3bi/Insta-Toolbox/issues).

Like my work?

[![Buy me a coffee](https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png)](https://www.buymeacoffee.com/slaveofsolace)

The panel should show **Mutual Checker**, **Watch**, **Presence**, and **DM Unsend**. The Watch tab links to the app. Manual Follow / Unfollow is inside Presence.

### Upgrade from 2.x

Versions 3 and 4 share a userscript identity and update channel that differs from 2.x. Remove any 2.x userscript before installing the current release. Current versions prevent multiple copies from mounting more than one launcher, but keeping one copy enabled makes updates simpler.

Export important local data before upgrading. Version 3.0 does not read,
migrate, or delete 2.x browser or desktop state. It starts clean and leaves the
older local data untouched.

### Update

Tampermonkey checks the stable release URL in the script metadata. To update immediately, open the Tampermonkey dashboard, select **Insta Toolbox**, and choose **Check for updates**. You can also reopen the install link above.

### Remove

Open the Tampermonkey dashboard, locate **Insta Toolbox**, and choose **Delete**. Clear storage for `instagram.com` only if you also intend to remove locally saved overlay preferences and data.

## Insta Toolbox app

[Watch](WATCH.md) and the app version of Live Like Me run in the Insta Toolbox app, in the tray, around the clock.

1. Download it: **[Windows](https://github.com/cel3bi/Insta-Toolbox/releases/download/v5.1.0/Insta-Toolbox-Setup-5.1.0.exe)** or **[macOS](https://github.com/cel3bi/Insta-Toolbox/releases/download/v5.1.0/Insta-Toolbox-5.1.0-universal.dmg)**. Every file is on the [latest release](https://github.com/cel3bi/Insta-Toolbox/releases/latest).
2. Open it:
   - **Windows:** the installer is not code-signed. If Windows shows **Windows protected your PC**, choose **More info**, then **Run anyway**. It installs and opens by itself.
   - **macOS:** drag Insta Toolbox to Applications, then control-click it and choose **Open** the first time.
3. In the app, choose **Open Instagram** and sign in. Instagram may ask for a code once. Pick who to watch, then choose **Finish now with the recommended settings**. Start with Windows (open at login on macOS) is on unless you turn it off.

Closing the window keeps the app running in the tray. Quit from the tray icon. **Pop out** on the Instagram tab moves Instagram into its own window.

**Updates.** The app updates itself from GitHub releases and tells you when an update is ready. On macOS, where the app is not notarized, it tells you to download the new version instead.

**Checksums.** Download `SHA256SUMS.txt` from the same release and compare it with the installer's hash. See [Verify release checksums](#verify-release-checksums).

**Remove.** On Windows, uninstall **Insta Toolbox** from **Settings > Apps > Installed apps**. On macOS, quit the app and move **Insta Toolbox** from Applications to Trash. Remove its application data separately only if you want to erase Watch history and local workspace data.

The universal macOS package targets Intel and Apple Silicon. It is ad-hoc signed, not Developer ID signed or notarized.

**Advanced: Watch as a Chrome extension.** The repository also contains a Chrome extension build of Watch, in `browser-extension/`. It is not released. To try it, build it with `pnpm run build:browser-extension` and load `dist/browser-extension` with **Load unpacked** in Developer mode. With the extension installed, a Tampermonkey copy of the toolbox stands down, so the two never run twice.

To remove it, open `chrome://extensions`, select **Remove**, and delete the extracted folder if you no longer need it. Removing the extension deletes its stored Watch data. Export it first from Watch settings if you want to keep it.

The older [4.3.1 extension ZIP](https://github.com/cel3bi/Insta-Toolbox/releases/download/v4.3.1/Insta-Toolbox-Extension-4.3.1.zip) is still attached to its own release for anyone who needs it.

## Older 4.3.1 desktop builds

The 4.3.1 desktop builds stay attached to their release. They do not update themselves; the [Insta Toolbox app](#insta-toolbox-app) replaces them. If you installed 4.3.1 for all users of the computer, uninstall it from **Settings > Apps > Installed apps** first, so only one copy remains.

- Windows: [installer](https://github.com/cel3bi/Insta-Toolbox/releases/download/v4.3.1/Insta-Toolbox-Setup-4.3.1.exe)
- macOS: [DMG](https://github.com/cel3bi/Insta-Toolbox/releases/download/v4.3.1/Insta-Toolbox-4.3.1-universal.dmg) and [portable ZIP](https://github.com/cel3bi/Insta-Toolbox/releases/download/v4.3.1/Insta-Toolbox-4.3.1-universal.zip)
- [Checksums](https://github.com/cel3bi/Insta-Toolbox/releases/download/v4.3.1/SHA256SUMS.txt)

## Web app and PWA

The web package is **On hold after 4.3.1**. Open the hosted workspace at:

**[cel3bi.github.io/Insta-Toolbox](https://cel3bi.github.io/Insta-Toolbox/)**

Use the browser's **Install app** command for a standalone PWA window. Browser wording varies.

To self-host it:

1. [Download the web package](https://github.com/cel3bi/Insta-Toolbox/releases/download/v4.3.1/insta-toolbox-web-4.3.1.zip).
2. Verify its checksum.
3. Extract the ZIP.
4. Serve the extracted `insta-toolbox-web` directory over HTTPS or a loopback HTTP origin.

Do not open `index.html` through a `file:` URL. Service workers and PWA installation require a secure or loopback web origin.

To remove an installed PWA, use the browser's app menu. Clear that site's storage if you also want to erase its local data.

## Verify release checksums

Download `SHA256SUMS.txt` from the same release as the package: the [latest release](https://github.com/cel3bi/Insta-Toolbox/releases/latest) for the app, or [4.3.1](https://github.com/cel3bi/Insta-Toolbox/releases/download/v4.3.1/SHA256SUMS.txt) for the held packages.

### Windows PowerShell

```powershell
Get-FileHash .\Insta-Toolbox-Setup-5.1.0.exe -Algorithm SHA256
Get-FileHash .\Insta-Toolbox-Extension-4.3.1.zip -Algorithm SHA256
```

### macOS or Linux

```sh
shasum -a 256 Insta-Toolbox-5.1.0-universal.dmg
shasum -a 256 insta-toolbox-web-4.3.1.zip
```

The printed hash must match the corresponding line in `SHA256SUMS.txt`. A mismatch means the file should not be opened.

## Build from source

Install Git and Node.js 24, then run:

```sh
git clone https://github.com/cel3bi/Insta-Toolbox.git
cd Insta-Toolbox
corepack enable
pnpm install --frozen-lockfile
pnpm run assemble
pnpm test
```

Build outputs are generated from source. Do not edit the generated userscript by hand.

Common package commands:

```sh
pnpm run dist:win
pnpm run dist:mac
pnpm run verify:desktop-archive
pnpm run qa:mac-package
```

## Troubleshooting

### The Instagram panel is missing

- Confirm that only one Insta Toolbox script or extension is enabled.
- Confirm that the page URL begins with `https://www.instagram.com/`.
- Reload the tab after installation.
- For Tampermonkey on Chrome, enable **Allow User Scripts**.
- Open the script metadata and confirm that it came from the stable release URL in this guide.

### The desktop app opens with an unsigned-app warning

Verify the SHA-256 checksum first. Follow the Windows or macOS steps above only when the hash matches the release manifest.

### A live action stops

Read the reason shown in the active tool. Challenge, rate-limit, wrong-thread, changed-target, ambiguous-control, and uncertain-result states intentionally stop the run. Reloading does not re-enable a previous action capability.

## Acceptance and support

Version 5.1.0 adds DM Unsend and the Mutual Checker to the app.

Version 5.0.3 renames the author to cel3bi.

Version 5.0.2 settles Watch's maybes in the same check, shows deactivated accounts as such, and opens the app from its notifications.

Version 5.0.1 keeps Watch's hourly request limit across restarts.

Version 5.0.0 replaces Friend Watch with [Watch](WATCH.md), which runs in the
Insta Toolbox app, and adds the app version of
[Live Like Me](LIVE_LIKE_ME_APP.md). Tampermonkey's Watch tab links to the
app, and the userscript requests no new grants.

Version 4.6.0 adds [Friend Watch](FRIEND_WATCH.md): scheduled follow and
unfollow notifications that run in your own browser. Allow notifications for
instagram.com when asked.

Version 4.5.0 checks your own followers and following again after Instagram
retired the account lookups Mutual Checker used. Run it from your profile to
confirm the totals. Other accounts are read from their open profile.

DM Unsend and Ghost Mode run the 4.3.9 code. The 4.3.10 Restore found
conversations change was withdrawn in 4.5.0. Unsend recognizes your
messages in Instagram's current message layout. No new permissions are requested.

Installed 4.3.9 verified native list scans, Presence controls, history retention,
Insights and an approved one-message Unsend. Ghost discovery lost its inventory
on full-page navigation. Installed recovery and Ghost execution still require
acceptance; official publication and protected current-main promotion remain held.

The four manager-storage grants introduced in 4.3.8 access this userscript's
private history storage. The 500-entry display/export limit is not a global
physical-storage cap. Identity, author and stable installation URLs remain
unchanged.

- [5.1.0 acceptance](acceptance/5.1.0.md)
- [5.1.0 compatibility](compatibility/5.1.0.md)
- [5.0.3 acceptance](acceptance/5.0.3.md)
- [5.0.3 compatibility](compatibility/5.0.3.md)
- [5.0.2 acceptance](acceptance/5.0.2.md)
- [5.0.2 compatibility](compatibility/5.0.2.md)
- [5.0.1 acceptance](acceptance/5.0.1.md)
- [5.0.1 compatibility](compatibility/5.0.1.md)
- [5.0.0 acceptance](acceptance/5.0.0.md)
- [5.0.0 compatibility](compatibility/5.0.0.md)
- [4.7.0 acceptance](acceptance/4.7.0.md)
- [4.7.0 compatibility](compatibility/4.7.0.md)
- [4.6.2 acceptance](acceptance/4.6.2.md)
- [4.6.2 compatibility](compatibility/4.6.2.md)
- [4.6.1 acceptance](acceptance/4.6.1.md)
- [4.6.1 compatibility](compatibility/4.6.1.md)
- [4.6.0 acceptance](acceptance/4.6.0.md)
- [4.6.0 compatibility](compatibility/4.6.0.md)
- [4.5.0 acceptance](acceptance/4.5.0.md)
- [4.5.0 compatibility](compatibility/4.5.0.md)
- [4.3.10 userscript candidate acceptance](acceptance/4.3.10.md)
- [4.3.10 userscript compatibility](compatibility/4.3.10.md)
- [4.3.1 acceptance record](acceptance/4.3.1.md)
- [4.3.1 compatibility](compatibility/4.3.1.md)
- [Operator acceptance guide](OPERATOR_ACCEPTANCE.md)
- [Security policy](../SECURITY.md)
- [Open an issue](https://github.com/cel3bi/Insta-Toolbox/issues)
