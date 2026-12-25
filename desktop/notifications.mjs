// Desktop notifications that open the app where they belong when clicked.
//
// Live 2026-12-17: clicking a Watch notification in the Windows notification
// center did nothing. Two reasons, both fixed here:
// - Electron only delivers a click while it still holds the Notification
//   object; nothing kept one, so it could be collected. Every notification
//   is now kept until it is clicked or closed.
// - A toast clicked later from the notification center is handed to Windows,
//   not to that object. On Windows each toast now carries a launch address,
//   insta-toolbox-open://watch/<section>, registered for this app: Windows
//   passes it to the running app (a second-instance launch) or starts the
//   app with it, and the app opens Watch on that section.
//
// Electron classes come in as arguments, so this runs under plain Node in
// tests with fakes.

export const OPEN_SCHEME = 'insta-toolbox-open';
export const OPEN_SECTIONS = Object.freeze(['feed', 'people', 'kept', 'log', 'live', 'unsend', 'mutual', 'instagram', 'settings']);
const MAX_KEPT = 50;

export function openUrl(section = 'feed') {
  return `${OPEN_SCHEME}://watch/${OPEN_SECTIONS.includes(section) ? section : 'feed'}`;
}

// The section an open address asks for, or null when `raw` is not one.
export function sectionFromOpenUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    return null;
  }
  if (url.protocol !== `${OPEN_SCHEME}:` || url.hostname !== 'watch') return null;
  const section = url.pathname.replace(/^\/+|\/+$/g, '');
  return OPEN_SECTIONS.includes(section) ? section : 'feed';
}

// Windows starts or reaches the app with the address as an argument.
export function sectionFromArgv(argv) {
  for (const arg of Array.isArray(argv) ? argv : []) {
    const section = sectionFromOpenUrl(arg);
    if (section) return section;
  }
  return null;
}

const escapeXml = (value) => String(value ?? '').replace(/[<>&"']/g, (char) => (
  { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[char]));

export function toastXml({ title = '', body = '', silent = false, section = 'feed' }) {
  return `<toast launch="${escapeXml(openUrl(section))}" activationType="protocol">`
    + '<visual><binding template="ToastGeneric">'
    + `<text>${escapeXml(title)}</text><text>${escapeXml(body)}</text>`
    + '</binding></visual>'
    + (silent ? '<audio silent="true"/>' : '')
    + '</toast>';
}

// A Notification class with Electron's shape (new, on, show, isSupported)
// whose notifications are kept alive and, on Windows, open `section`.
export function openingNotification(Notification, { section = 'feed', platform = process.platform, kept = new Set() } = {}) {
  if (!Notification) return null;
  return class OpeningNotification {
    static isSupported() {
      return typeof Notification.isSupported === 'function' ? Notification.isSupported() : true;
    }

    constructor(options = {}) {
      const extra = platform === 'win32'
        ? { toastXml: toastXml({ title: options.title, body: options.body, silent: options.silent === true, section }) }
        : {};
      this.note = new Notification({ ...options, ...extra });
      this.section = section;
      kept.add(this.note);
      while (kept.size > MAX_KEPT) kept.delete(kept.values().next().value);
      const forget = () => kept.delete(this.note);
      this.note.on?.('click', forget);
      this.note.on?.('close', forget);
      this.note.on?.('failed', forget);
    }

    on(event, handler) {
      this.note.on?.(event, handler);
      return this;
    }

    show() {
      this.note.show();
    }
  };
}
