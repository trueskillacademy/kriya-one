// An app made here, on the person's own computer or phone (APPDESK1): an icon there, and a window of its own. Only the
// browser can do that, after the person's own click. "This computer" is the one the person looks from, not the one Kriya
// runs on, so what was wished and what is there already is kept in this browser, not by the server.
// Kriya's own desktop program installs nothing from a page. It puts a shortcut on the desktop itself, after asking
// (SHORTCUT1, desktop/shortcut.mjs); an older one, and a web app's address, get the shortcut file through its Save window.
//   putItem(icon, run)            the entry in the icon's menu, as a list (empty: nothing to offer)
//   tick(kind, on), wireTick()    the tick box in the form · wish(id): it was ticked, so it is offered at the end
//   offer(desk, a, {…})           the app is ready: true when this took care of saying so · news(…): it went online
//   dialog(desk, a, {…})          ask the browser, or the steps, or a plain shortcut file; not online yet: how to get there
//   cannot(own)                   nothing would work here, so nothing is offered (own: a Kriya app, at Kriya's address)
//   known(at), mark(at)           is it there already, as far as this browser knows (web/appwindow.js says so too)
//   shortcut(os, {name, url})     the shortcut file; pure, as where() and words()
// What the server does for it: server/appdesk.ts. Whether the browser can be asked, its steps and the picture: appinstall.js.
import { desktopShell, illustration, installHelp, platformOf } from '../../appinstall.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const here = () => platformOf({ ua: navigator.userAgent, touch: navigator.maxTouchPoints || 0 });
const isPhone = (os) => os === 'android' || os === 'ios';

export const words = (os) => (isPhone(os) ? { menu: 'Put on your home screen', title: (n) => `Put ${n} on your home screen`, place: 'your home screen', tick: 'Also put it on my home screen' } : { menu: 'Put a shortcut on this computer', title: (n) => `Put a shortcut to ${n} on this computer`, place: 'this computer', tick: 'Also put a shortcut on my computer' });

/** Where the icon will really be. Never more than the browser does. */
export const where = (os) => ({
  mac: 'On a Mac it goes to Applications, not onto the desktop itself. Safari puts it in the Dock.',
  windows: 'It goes to the Start menu. Your browser may also offer the desktop and the taskbar.',
  linux: 'It goes to your list of apps. Some browsers also put it on the desktop.',
  chromeos: 'It goes to the launcher.',
  android: 'It goes to your home screen, or to your list of apps.',
  ios: 'It goes to your home screen.',
}[os] ?? 'It goes to your apps.');

// ---------------------------------------------------------------- the shortcut file

const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu;
/** A file name that is good on every system, from the app's name (the same as in desktop/shortcut.mjs). */
function fileName(name) {
  const s = [...String(name).normalize('NFC').replace(HIDDEN, '').replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ')].slice(0, 60).join('').replace(/^[. ]+|[. ]+$/g, '');
  return !s || /^(con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])$/i.test(s.split('.')[0].trim()) ? `${s || 'App'} app` : s;
}
/** { file, type, text } with the address and nothing else in it, or null: a phone has none, and an address must be a plain one. */
export function shortcut(os, { name, url }) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  const at = `${u.origin}${u.pathname}`; // no query, no fragment: never a key in a file
  const file = fileName(name);
  // Browsers on Windows save a .url file as ".download", which opens nothing: there it is a small page that leads to the address.
  if (os === 'windows') return { file: `${file}.html`, type: 'text/html', text: `<!doctype html>\n<html lang="en"><meta charset="utf-8"><title>${esc(file)}</title>\n<meta http-equiv="refresh" content="0;url=${esc(at)}">\n<p><a href="${esc(at)}">Open ${esc(file)}</a></p></html>\n` };
  if (os === 'mac') return { file: `${file}.webloc`, type: 'application/octet-stream', text: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>URL</key><string>${at.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</string></dict></plist>\n` };
  // GNOME's desktop opens programs only, no Type=Link. An address with a character that would need quoting gets none.
  if (os === 'linux' && /^[\w:/.[\]-]+$/.test(at)) return { file: `${file}.desktop`, type: 'application/octet-stream', text: `[Desktop Entry]\nVersion=1.0\nType=Application\nName=${file}\nExec=xdg-open ${at}\nIcon=text-html\nTerminal=false\n` };
  return null;
}
function download({ file, type, text }) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type })), download: file });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------------------------------------------------------------- what this browser knows

const store = (f, otherwise) => {
  try {
    return f(localStorage);
  } catch {
    return otherwise; // no storage: it is offered again, nothing else
  }
};
export const known = (at) => store((l) => !!l.getItem(`kriya-app-put:${at}`), false);
export const mark = (at) => store((l) => l.setItem(`kriya-app-put:${at}`, '1'));
export const wish = (id) => store((l) => l.setItem(`kriya-app-wish:${id}`, '1'));
const wished = (id) => store((l) => !!l.getItem(`kriya-app-wish:${id}`), false);
const granted = (id) => store((l) => l.removeItem(`kriya-app-wish:${id}`));

/** Kriya's own desktop program: nothing can be installed from a page there. */
const program = () => desktopShell();
/** It puts the shortcut there itself. An older one can't yet. */
const putsIt = () => typeof globalThis.kriyaDesktop?.putShortcut === 'function';
/** A browser inside another app installs nothing; without https a Kriya app can't be installed, and only a computer takes a shortcut file. */
export const cannot = (own) => {
  const { os } = here();
  if (program() || ['windows', 'mac', 'linux'].includes(os)) return false;
  return /; wv\)/.test(navigator.userAgent) || (own && !window.isSecureContext);
};

// ---------------------------------------------------------------- where it is offered

export const putItem = (icon, run) => (icon.put && !cannot(!!icon.tool) ? [{ label: words(here().os).menu, icon: 'download', run }] : []);
export const tick = (kind, on) => (kind === 'native' || cannot(kind === 'desk') ? '' : `<label class="na-tick"><input type="checkbox" data-put${on ? ' checked' : ''}><span>${words(here().os).tick}<small>${kind === 'web' ? 'Kriya asks you when the app is online.' : 'Kriya asks you when the app is ready. It opens only while Kriya runs.'}</small></span></label>`);
export function wireTick(el, pick) {
  const t = el.querySelector('[data-put]');
  if (t) t.onchange = () => void (pick.put = t.checked);
}
const say = (desk, a, text, now) => desk.toast(text, { action: { label: 'Put it there', run: now } });

export function offer(desk, a, { free, note, now, open }) {
  if (!a.put || cannot(!!a.tool)) return false;
  const w = words(here().os);
  const asked = wished(a.id);
  if (!a.put.at) {
    if (!asked) return false;
    if (free) void open();
    desk.toast(`${a.name} is ready.${note} When it is online, Kriya offers to put it on ${w.place}.`); // the wish stays
    return true;
  }
  if (known(a.put.at)) return false;
  granted(a.id);
  if (asked && free) return now(), true;
  if (free) void open();
  else if (!asked) return false; // "is ready" with Open; its menu has this too
  say(desk, a, `${a.name} is ready.${note} It can also have an icon on ${w.place}.`, now);
  return true;
}
/** A web app went online while this page is open; or what was wished became possible while it was not. */
export function news(desk, a, was, now) {
  if (!a.put?.at || was?.put?.at || cannot(!!a.tool) || known(a.put.at)) return;
  const web = !a.tool;
  if (!(web && was) && !(wished(a.id) && !was)) return;
  granted(a.id);
  say(desk, a, `${a.name} is ${web ? 'online' : 'ready'}. It can also have an icon on ${words(here().os).place}.`, now);
}

// ---------------------------------------------------------------- the dialog

export function dialog(desk, a, { show, shut, src }, how = {}) {
  if (cannot(!!a.tool)) return;
  const p = here();
  const w = words(p.os);
  const go = (html, buttons) => show(w.title(a.name), `<div class="na-put">${html}<div class="na-row">${buttons}</div></div>`);
  const on = (el, name, f) => el.querySelectorAll(`[data-${name}]`).forEach((b) => (b.onclick = f));
  const head = (text) => `<div class="na-put-head"><img src="${src}" alt=""><p>${text}</p></div>`;
  if (!a.put.at) {
    const el = go(head(`${esc(a.name)} has to be online first. You publish it in its Publish panel, and nothing goes online before you approve it. Then come back here.`), '<button type="button" class="na-btn" data-no>Not now</button><p class="na-err" role="alert"></p><button type="button" class="na-btn go" data-publish>Open the Publish panel</button>');
    on(el, 'no', shut);
    return on(el, 'publish', () => (shut(), void publishPanel(desk, a)));
  }
  const url = new URL(a.put.at, location.href).href;
  if (known(a.put.at) && !how.again) {
    const el = go(head(`${esc(a.name)} is on ${w.place} already, as far as ${program() ? 'Kriya' : 'this browser'} knows. Did you remove it there? Then put it there again.`), '<button type="button" class="na-btn" data-again>Put it there again</button><p class="na-err" role="alert"></p><button type="button" class="na-btn go" data-no>Close</button>');
    on(el, 'no', shut);
    return on(el, 'again', () => dialog(desk, a, { show, shut, src }, { again: true }));
  }
  if (program()) return fromProgram(desk, a, { go, on, head, shut, url, os: p.os });
  const secure = window.isSecureContext || !a.tool;
  const asks = !how.steps && window.isSecureContext && typeof navigator.install === 'function';
  const help = asks ? null : installHelp(p, secure);
  const file = shortcut(p.os, { name: a.name, url });
  const lives = livesOf(a);
  const steps = !help ? '' : `${how.steps ? '<p>Your browser did not offer it. These steps do the same.</p>' : ''}${help.steps.length ? '<p>First open the app’s own page. Then, on that page:</p>' : secure ? '<p>Its address is the one of the app’s own page.</p>' : ''}${help.steps.length ? `<ol class="ai-steps">${help.steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}${help.note ? `<p class="ai-note">${esc(help.note)}</p>` : ''}${a.tool && help.steps.length && ['chrome', 'edge', 'opera'].includes(p.browser) && file ? '<p>If your browser only offers to open Kriya there, take the shortcut below.</p>' : ''}`;
  const el = go(`<div class="ai-pic-wrap"></div><p>${esc(a.name)} gets an icon and a window of its own on the ${isPhone(p.os) ? 'phone' : 'computer'} you are looking at now. ${where(p.os)}</p><p>${lives}</p>${steps}${file ? `<div class="na-short"><p><b>Or a plain shortcut.</b> A small file with only the address in it. It opens the app in your browser, not in its own window. Drag it from your downloads to the desktop.${allow(p.os)}</p><button type="button" class="na-btn" data-file>Download shortcut</button></div>` : ''}`,
    `<button type="button" class="na-btn" data-no>${asks ? 'Not now' : 'Close'}</button><p class="na-err" role="alert"></p>${asks ? '<button type="button" class="na-btn go" data-ask>Put it there</button>' : secure ? '<button type="button" class="na-btn go" data-page>Open its page</button>' : ''}`);
  styles();
  const pic = illustration(p.os, { name: a.name, icon: src });
  pic.setAttribute('aria-label', `Where ${a.name} will be`);
  el.querySelector('.ai-pic-wrap').append(pic);
  on(el, 'no', shut);
  on(el, 'file', () => download(file));
  on(el, 'page', () => void window.open(`${url}${a.tool ? '?put' : ''}`, '_blank', 'noopener'));
  on(el, 'ask', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      await navigator.install(url, url); // straight from the click: the browser wants that
      mark(a.put.at);
      if (el.isConnected) shut();
      desk.toast(`${a.name} is on ${w.place} now. ${where(p.os)}`);
    } catch (x) {
      if (!el.isConnected) return;
      if (x?.name !== 'AbortError') return dialog(desk, a, { show, shut, src }, { again: true, steps: true });
      b.disabled = false;
      el.querySelector('.na-err').textContent = 'It was not put there. You can try again.';
    }
  });
  (el.querySelector('[data-ask]') ?? el.querySelector('[data-page]'))?.focus();
}
const livesOf = (a) => (a.tool ? 'It works only while Kriya runs, and asks for your Kriya password when you are not signed in.' : 'It opens the app at its own web address.');
const allow = (os) => (os === 'linux' ? ' If it does not open there, right-click it and choose “Allow Launching”.' : '');

/** In Kriya's own desktop program: it puts the shortcut on the desktop, or its Save window asks where the file goes. */
function fromProgram(desk, a, { go, on, head, shut, url, os }) {
  const itself = a.tool && putsIt();
  const file = itself ? null : shortcut(os, { name: a.name, url });
  const what = itself ? 'It goes on the desktop of the computer you are looking at now, and opens the app in your browser.' : file ? `It is for the computer you are looking at now, and opens the app in your browser. Kriya asks where to save it: choose your desktop.${allow(os)}` : 'This app’s address can’t be put in a shortcut.';
  const el = go(`${head(what)}<p>${livesOf(a)}</p>`, `<button type="button" class="na-btn" data-no>${itself || file ? 'Not now' : 'Close'}</button><p class="na-err" role="alert"></p>${itself ? '<button type="button" class="na-btn go" data-ask>Put it there</button>' : file ? '<button type="button" class="na-btn go" data-file>Save the shortcut</button>' : ''}`);
  on(el, 'no', shut);
  on(el, 'file', () => download(file)); // whether it was saved, and where, no page hears
  on(el, 'ask', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    const r = await globalThis.kriyaDesktop.putShortcut({ name: a.name, url }).catch(() => null);
    if (r?.ok) {
      mark(a.put.at);
      if (el.isConnected) shut();
      return desk.toast(`A shortcut to ${a.name} is on this computer’s desktop now.`);
    }
    if (!el.isConnected) return;
    b.disabled = false;
    el.querySelector('.na-err').textContent = r?.error ?? 'It was not put there. You can try again.';
  });
  (el.querySelector('[data-ask]') ?? el.querySelector('[data-file]'))?.focus();
}
function styles() {
  const href = '/ui/appinstall.css';
  if (!document.querySelector(`link[href="${href}"]`)) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
}
/** The app's page on the whiteboard with its Publish panel open; the whiteboard may still have to load (panels/whiteboard.js). */
async function publishPanel(desk, a) {
  desk.openApp(a.open.app, { tab: a.open.tab });
  for (const end = Date.now() + 10_000; !desk.showPublish && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  desk.showPublish?.(a.open.tab);
}
