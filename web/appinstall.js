// Kriya One as an app on this device (0.4.7 N16, server/appinstall.ts). The first time someone opens the chat after
// the setup, a friendly dialog invites them to install Kriya One as an app: a picture of where it will appear on THIS
// device (the Windows Start menu and taskbar, the Mac's Dock, a Linux app grid, the ChromeOS shelf, a phone's home
// screen), drawn here in SVG, and one button that asks the browser to install it (navigator.install(), else Chrome /
// Edge's beforeinstallprompt). Where the browser can't be asked, a few short steps for that browser instead (Safari:
// Add to Dock / Add to Home Screen; Firefox on a computer: not supported, use Chrome or Edge). It is asked once: any
// close (installed, Not now, Esc) is kept per user on the server and in this browser. Never in the installed app
// itself, never inside a launchpad frame, never where installing can't work (no HTTPS on another device), never in a
// browser a program drives (navigator.webdriver).
// ⋯ → App → "Install as app" opens the same dialog any time (installMenuItem).
// An installed app reports in (its window opening, the browser's appinstalled event): the server records it, and the
// installer's desktop shortcut asks before it tidies itself away (deploy/one/install.sh, install.ps1).
// NAT-UX6: never inside the Kriya One desktop app (Electron, Local or Remote mode): it has no address bar and is already
// an installed program, so no first-run dialog, no ⋯ → Install as app, no dialog even if something asks for it.
//   initAppInstall({ call, auto })  call(path, init) → Response (the page's fetch with its panel token)
//   openInstallDialog()             the dialog, now
//   installMenuItem()               the ⋯ menu's entry, or null in the installed app or the desktop app
//   desktopShell()                  true inside the Kriya One desktop app (Electron)
//   platformOf(), installHelp(), whereText(), illustration(): the pure parts, exported for the tests
import { h } from './kit/dom.js';
import { dialog, toast } from './kit/kit.js';

const LS = 'kriya-one-app-asked'; // this browser was asked (the server keeps it per user too)
let call = (p, init) => fetch(p, init);
let deferred = null; // Chrome / Edge's beforeinstallprompt, kept for the button
let open = false;

/** Running as the installed app (its own window), not in a browser tab. */
export const appWindow = () => typeof matchMedia === 'function' && (['standalone', 'window-controls-overlay', 'fullscreen', 'minimal-ui'].some((m) => matchMedia(`(display-mode: ${m})`).matches) || navigator.standalone === true);

/**
 * Inside the Kriya One desktop app (Electron): its preload's window.kriyaDesktop (desktop/preload.cjs, Local and Remote
 * mode), or Electron's own user agent ("… Electron/x.y.z …") where the preload exposes nothing.
 */
export function desktopShell(w = globalThis) {
  try {
    return w.kriyaDesktop?.isElectron === true || /\bElectron\//i.test(String(w.navigator?.userAgent ?? ''));
  } catch {
    return false;
  }
}
/** Installing as an app makes no sense here: the installed app itself, or the desktop app. */
const noInstall = () => appWindow() || desktopShell();

/** { os, browser } from the user agent: os windows | mac | linux | chromeos | android | ios | other; browser chrome | edge | safari | firefox | samsung | opera | other. */
export function platformOf({ ua = '', touch = 0 } = {}) {
  const os = /CrOS/.test(ua) ? 'chromeos'
    : /Android/i.test(ua) ? 'android'
    : /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1) ? 'ios' // an iPad asks for the desktop site
    : /Windows/.test(ua) ? 'windows'
    : /Macintosh|Mac OS X/.test(ua) ? 'mac'
    : /Linux|X11|BSD/.test(ua) ? 'linux'
    : 'other';
  const browser = /Edg(A|iOS)?\//.test(ua) ? 'edge'
    : /SamsungBrowser\//.test(ua) ? 'samsung'
    : /Firefox\/|FxiOS\//.test(ua) ? 'firefox'
    : /OPR\/|OPX\//.test(ua) ? 'opera'
    : /Chrome\/|CriOS\/|Chromium\//.test(ua) ? 'chrome'
    : /Safari\//.test(ua) ? 'safari'
    : 'other';
  return { os, browser };
}
const here = () => platformOf({ ua: navigator.userAgent, touch: navigator.maxTouchPoints || 0 });
const phone = (os) => os === 'android' || os === 'ios';

/** Where the app will be, in plain words. */
export function whereText(os) {
  return {
    windows: 'the Start menu and the taskbar',
    mac: 'the Dock and Launchpad',
    linux: 'your list of apps',
    chromeos: 'the launcher and on the shelf',
    android: 'your home screen',
    ios: 'your home screen',
  }[os] ?? 'your apps';
}

/**
 * The steps for a browser that can't be asked from the page: { steps: [...], note } (steps empty when this browser
 * can't install apps at all: the note says what to do instead).
 */
export function installHelp({ os, browser }, secure = true) {
  if (!secure) return { steps: [], note: 'Installing needs the secure (https://) address of Kriya One. On the computer it runs on, open Settings → Devices → Open Kriya from other devices to set it up, then open that address here and install it from there.' };
  if (os === 'ios') {
    if (browser === 'firefox') return { steps: ['Tap the menu (☰) at the bottom, then Share.', 'Scroll down and tap “Add to Home Screen”.', 'Tap “Add”.'] };
    return { steps: ['Tap the Share button (a square with an arrow pointing up).', 'Scroll down and tap “Add to Home Screen”.', 'Tap “Add”.'] };
  }
  if (os === 'android') {
    if (browser === 'samsung') return { steps: ['Tap the menu (☰) at the bottom right.', 'Tap “Add page to”, then “Home screen”.', 'Tap “Add”.'] };
    if (browser === 'firefox') return { steps: ['Tap the menu (⋮) at the top right.', 'Tap “Add app to Home screen” (or “Install”).', 'Tap “Add”.'] };
    return { steps: ['Tap the menu (⋮) at the top right.', 'Tap “Install app” (or “Add to Home screen”).', 'Tap “Install”.'] };
  }
  if (browser === 'firefox') return { steps: [], note: 'Firefox can’t install websites as apps. Open this same address in Google Chrome or Microsoft Edge and install it from there; it keeps working in Firefox too.' };
  if (browser === 'safari' && os === 'mac') return { steps: ['In the menu bar at the top, click File, then “Add to Dock…”.', 'Click “Add”.'], note: 'No “Add to Dock”? It needs macOS Sonoma or newer; Chrome or Edge can install it too.' };
  if (browser === 'edge') return { steps: ['Click the “App available” icon at the right end of the address bar.', 'Or open the menu (…) → Apps → “Install this site as an app”.', 'Click “Install”.'] };
  if (browser === 'chrome' || browser === 'opera') return { steps: ['Click the install icon (a screen with an arrow) at the right end of the address bar.', 'Or open the menu (⋮) → “Cast, save and share” → “Install page as app…”.', 'Click “Install”.'] };
  return { steps: [], note: 'This browser may not install websites as apps. Open this same address in Google Chrome or Microsoft Edge and install it from there.' };
}

// ---------------------------------------------------------------- the picture

const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  for (const c of kids.flat()) if (c) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const tile = (x, y, w, r = 3, cls = 'ai-app') => s('rect', { x, y, width: w, height: w, rx: r, class: cls });
/** Our icon at (x, y), size w, with a ring and its name under it (label: false for none). */
function ours(x, y, w, { r = 4, label = 'Kriya One', icon = '/brand/icon/192', below = true, small = false } = {}) {
  const id = `ai-clip-${Math.random().toString(36).slice(2, 8)}`;
  const cx = x + w / 2;
  return s('g', { class: 'ai-ours', 'data-ours': '' },
    s('clipPath', { id }, s('rect', { x, y, width: w, height: w, rx: r })),
    s('rect', { x, y, width: w, height: w, rx: r, class: 'ai-ours-bg' }),
    s('image', { href: icon, x, y, width: w, height: w, 'clip-path': `url(#${id})`, preserveAspectRatio: 'xMidYMid slice' }),
    s('rect', { x: x - 3.5, y: y - 3.5, width: w + 7, height: w + 7, rx: r + 3, class: 'ai-ring' }),
    label ? s('text', { x: cx, y: below ? y + w + (small ? 9 : 11) : y - 8, class: small ? 'ai-label ai-label-s' : 'ai-label', 'text-anchor': 'middle' }, label) : null);
}
const screen = () => [s('rect', { x: 8, y: 6, width: 304, height: 172, rx: 10, class: 'ai-frame' }), s('rect', { x: 14, y: 12, width: 292, height: 160, rx: 4, class: 'ai-screen' })];

/** A simple drawing of where the installed app appears on this kind of device (an SVG element). */
export function illustration(os, { name = 'Kriya One', icon = '/brand/icon/192' } = {}) { // name: the short one, as under an icon
  const o = { label: name.length > 14 ? `${name.slice(0, 13)}…` : name, icon };
  let parts;
  if (os === 'windows') {
    // The taskbar along the bottom with its centred buttons; the Start menu open above it, our app pinned in it.
    const bar = 150;
    parts = [
      ...screen(),
      s('rect', { x: 92, y: 24, width: 136, height: 120, rx: 6, class: 'ai-panel' }),
      s('rect', { x: 102, y: 32, width: 116, height: 9, rx: 4.5, class: 'ai-field' }),
      s('text', { x: 102, y: 54, class: 'ai-small' }, 'Pinned'),
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((i) => i !== 2).map((i) => tile(109 + (i % 5) * 22, 60 + Math.floor(i / 5) * 34, 14)),
      ours(109 + 2 * 22, 60, 14, o),
      s('rect', { x: 14, y: bar, width: 292, height: 22, class: 'ai-bar' }),
      // Start (four squares), search, other apps, ours.
      ...[[0, 0], [5, 0], [0, 5], [5, 5]].map(([dx, dy]) => s('rect', { x: 118 + dx, y: bar + 6 + dy, width: 4, height: 4, class: 'ai-accent' })),
      s('rect', { x: 134, y: bar + 6, width: 10, height: 10, rx: 2, class: 'ai-app' }),
      tile(152, bar + 6, 10, 2), tile(168, bar + 6, 10, 2), tile(184, bar + 6, 10, 2),
      ours(200, bar + 5, 12, { ...o, r: 2, label: false }),
    ];
  } else if (os === 'mac') {
    // The menu bar along the top; the Dock at the bottom with our app in it (a dot: it's open).
    parts = [
      ...screen(),
      s('rect', { x: 14, y: 12, width: 292, height: 9, class: 'ai-bar' }),
      s('circle', { cx: 24, cy: 16.5, r: 2.5, class: 'ai-accent' }),
      s('rect', { x: 32, y: 14.5, width: 18, height: 4, rx: 2, class: 'ai-app' }), s('rect', { x: 56, y: 14.5, width: 14, height: 4, rx: 2, class: 'ai-app' }),
      s('rect', { x: 66, y: 142, width: 188, height: 26, rx: 8, class: 'ai-dock' }),
      ...[0, 1, 2, 3, 5, 6].map((i) => tile(72 + i * 26, 146, 18, 5)),
      ours(72 + 4 * 26, 146, 18, { ...o, r: 5, below: false }),
      s('circle', { cx: 72 + 4 * 26 + 9, cy: 166, r: 1.2, class: 'ai-dot' }),
    ];
  } else if (os === 'linux') {
    // A desktop's app grid (GNOME, KDE, …) with a dock on the left: our app among the others.
    parts = [
      ...screen(),
      s('rect', { x: 14, y: 12, width: 292, height: 8, class: 'ai-bar' }),
      s('rect', { x: 20, y: 30, width: 24, height: 132, rx: 7, class: 'ai-dock' }),
      ...[0, 1, 2, 3].map((i) => tile(25, 36 + i * 22, 14, 4)),
      s('rect', { x: 25, y: 142, width: 14, height: 14, rx: 4, class: 'ai-accent' }),
      s('rect', { x: 120, y: 28, width: 116, height: 9, rx: 4.5, class: 'ai-field' }),
      ...Array.from({ length: 12 }, (_, i) => i).filter((i) => i !== 3).map((i) => tile(86 + (i % 6) * 32, 50 + Math.floor(i / 6) * 50, 20, 6)),
      ours(86 + 3 * 32, 50, 20, { ...o, r: 6 }),
    ];
  } else if (os === 'chromeos') {
    // The shelf along the bottom: the launcher at the left, apps in the middle, ours among them.
    parts = [
      ...screen(),
      s('rect', { x: 14, y: 148, width: 292, height: 24, class: 'ai-bar' }),
      s('circle', { cx: 28, cy: 160, r: 6, class: 'ai-accent' }),
      ...[0, 1, 2, 4].map((i) => s('circle', { cx: 122 + i * 20, cy: 160, r: 7, class: 'ai-app' })),
      ours(122 + 3 * 20 - 7, 153, 14, { ...o, r: 7, below: false }),
      s('rect', { x: 262, y: 154, width: 36, height: 12, rx: 6, class: 'ai-app' }),
    ];
  } else {
    // A phone: the home screen's grid of apps, ours among them (iPhone: the island; Android: the camera dot).
    const ios = os === 'ios';
    const px = 108;
    parts = [
      s('rect', { x: px, y: 4, width: 104, height: 174, rx: 16, class: 'ai-frame' }),
      s('rect', { x: px + 5, y: 9, width: 94, height: 164, rx: 12, class: 'ai-screen' }),
      ios ? s('rect', { x: px + 38, y: 13, width: 28, height: 7, rx: 3.5, class: 'ai-frame' }) : s('circle', { cx: px + 52, cy: 16, r: 2.5, class: 'ai-frame' }),
      ...Array.from({ length: 12 }, (_, i) => i).filter((i) => i !== 6).map((i) => tile(px + 14 + (i % 4) * 21, 28 + Math.floor(i / 4) * 30, 13, ios ? 3.5 : 6.5)),
      ours(px + 14 + 2 * 21, 28 + 30, 13, { ...o, r: ios ? 3.5 : 6.5, small: true, label: o.label.length > 11 ? `${o.label.slice(0, 10)}…` : o.label }),
      s('rect', { x: px + 10, y: 145, width: 84, height: 22, rx: 8, class: 'ai-dock' }),
      ...[0, 1, 2, 3].map((i) => tile(px + 16 + i * 20, 149, 13, ios ? 3.5 : 6.5)),
    ];
  }
  return s('svg', { viewBox: '0 0 320 182', class: 'ai-pic', role: 'img', 'aria-label': `Where Kriya One will be: ${whereText(os)}`, 'data-os': os }, ...parts);
}

// ---------------------------------------------------------------- the dialog

let cssLinked = false;
function linkCss() {
  if (cssLinked || document.querySelector('link[href="/ui/appinstall.css"]')) return;
  cssLinked = true;
  document.head.append(h('link', { rel: 'stylesheet', href: '/ui/appinstall.css' }));
}
let nameFromServer = '';
let shortFromServer = '';
const appName = () => nameFromServer || 'Kriya One';
const shortName = () => shortFromServer || 'Kriya One';
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
/** The browser's own offer, for a page that came after it (Settings in the OS view); it is used once. */
export const takeOffer = () => {
  const e = deferred;
  deferred = null;
  return e;
};
const canPrompt = () => typeof navigator.install === 'function' || !!deferred;

/** Ask the browser to install it (from a click: the browser wants a user's action). → 'accepted' | 'dismissed' | 'unavailable'. */
async function promptInstall() {
  if (typeof navigator.install === 'function') {
    try {
      await navigator.install();
      return 'accepted';
    } catch (e) {
      return e?.name === 'AbortError' ? 'dismissed' : deferred ? promptBip() : 'unavailable';
    }
  }
  return promptBip();
}
async function promptBip() {
  const ev = deferred;
  if (!ev) return 'unavailable';
  deferred = null; // the browser gives one prompt per event
  try {
    await ev.prompt();
    const r = await ev.userChoice;
    return r?.outcome === 'accepted' ? 'accepted' : 'dismissed';
  } catch {
    return 'unavailable';
  }
}

function markAsked() {
  try {
    localStorage.setItem(LS, new Date().toISOString());
  } catch {}
  call('/api/app-install/asked', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
}
function reportInstalled() {
  call('/api/app-install/installed', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ platform: here().os }) }).catch(() => {});
}

/** The dialog, now (the first-run one, or ⋯ → Install as app). Resolves when it is closed. */
export async function openInstallDialog({ first = false } = {}) {
  if (open || desktopShell()) return;
  open = true;
  linkCss();
  const p = here();
  const where = whereText(p.os);
  const name = appName();
  const asks = canPrompt() && window.isSecureContext;
  const help = asks ? null : installHelp(p, window.isSecureContext);
  const body = h('div', { class: 'ai-body', 'data-app-install': '', 'data-os': p.os, 'data-browser': p.browser },
    h('div', { class: 'ai-pic-wrap' }, illustration(p.os, { name: shortName() })),
    h('p', { class: 'ai-lead' }, phone(p.os)
      ? `${name} can sit on ${where} like your other apps: one tap opens it, no browser tab to look for.`
      : `${name} can have its own window, like your other programs. Install it once and you’ll find it in ${where}: one click, no browser tab to look for.`),
    asks ? h('p', { class: 'ai-small-text' }, 'Your browser asks you to confirm. Nothing else changes: your chats and settings stay as they are.') : null,
    help?.steps.length ? h('ol', { class: 'ai-steps' }, help.steps.map((t) => h('li', {}, t))) : null,
    help?.note ? h('p', { class: help.steps.length ? 'ai-small-text' : 'ai-note' }, help.note) : null,
    h('p', { class: 'ai-small-text' }, 'You can do this later too: ⋯ → Install as app.'));
  const actions = asks
    ? [{ label: 'Not now', value: 'later' }, { label: 'Install the app', value: 'install', variant: 'primary', autofocus: true }]
    : [{ label: 'Got it', value: 'ok', variant: 'primary', autofocus: true }];
  try {
    const v = await dialog({ title: phone(p.os) ? 'Put Kriya One on your home screen' : 'Install Kriya One as an app', body, actions, label: 'Install Kriya One as an app' });
    if (first) markAsked();
    if (v !== 'install') return;
    const r = await promptInstall();
    if (r === 'accepted') {
      reportInstalled();
      toast(`Installed. Open ${name} from ${where}.`, { status: 'success', ms: 6000 });
    } else if (r === 'dismissed') toast('Not installed. You can install it any time: ⋯ → Install as app.', { ms: 6000 });
    else toast('Your browser didn’t open its install window. Use its menu: Install (or Add to Home Screen).', { status: 'warning', ms: 7000 });
  } finally {
    open = false;
  }
}

/** The ⋯ menu's "Install as app" (web/launchpad.js appItem), or null in the installed app or the desktop app. */
export function installMenuItem() {
  if (noInstall()) return null;
  return { id: 'install-app', icon: 'download', label: 'Install as app', sub: `its own window, in ${whereText(here().os)}`, run: () => void openInstallDialog() };
}

/** The first-run question: once, after setup, not in the app, not in a frame, where installing can work. */
export async function shouldAsk() {
  // A browser driven by a program (this server's own headless browser, a test) is nobody to ask.
  if (noInstall() || window.top !== window || !window.isSecureContext || navigator.webdriver) return false;
  try {
    if (localStorage.getItem(LS)) return false;
  } catch {}
  const r = await call('/api/app-install', { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
  const j = r?.ok ? await r.json().catch(() => null) : null;
  if (typeof j?.name === 'string') nameFromServer = j.name;
  if (typeof j?.short === 'string') shortFromServer = j.short;
  // Installed from this machine's browser already (the server heard from it), and this tab is on this machine: no need.
  if (j?.here && LOCAL.has(location.hostname)) return false;
  return !!j?.ask;
}

let inited = false;
/**
 * Listen for the browser's install events and report an installed app. auto: the chat page, where the first open
 * after setup asks once (after a moment, when the page is in view and nothing else is open).
 */
export function initAppInstall({ call: c, auto = false } = {}) {
  if (c) call = c;
  if (inited) return;
  inited = true;
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
  });
  addEventListener('appinstalled', () => ((deferred = null), reportInstalled()));
  if (appWindow()) reportInstalled();
  if (!auto || desktopShell()) return;
  // Chrome and Edge say they can install (beforeinstallprompt) a moment after the page loads: wait for it a little.
  const { browser } = here();
  const waitPrompt = browser === 'chrome' || browser === 'edge' || browser === 'samsung' || browser === 'opera';
  const tryAsk = (tries = 0) => {
    if ((waitPrompt && !canPrompt() && tries < 3) || document.visibilityState !== 'visible' || document.querySelector('dialog[open]') || document.body.classList.contains('help-open')) {
      if (tries < 60) setTimeout(() => tryAsk(tries + 1), tries < 3 ? 1000 : 2000);
      return;
    }
    void openInstallDialog({ first: true });
  };
  shouldAsk().then((yes) => yes && setTimeout(tryAsk, 1500), () => {});
}
