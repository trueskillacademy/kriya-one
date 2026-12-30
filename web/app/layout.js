// The page's layout: the phone's Chat / Canvas tabs, fitting the page above the on-screen keyboard, the TV layout
// (and its one-line latest reply), the theme button and the clock.
import { bridgeTv } from '/ui/clicker.js';
import { icon } from '/ui/icons.js';
import { keepTheme, nextTheme, themeOf } from '/ui/themeprefs.js';
import { api } from '/ui/app/api.js';
import { $messages, gist, h, time, toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

// ---------------- phones: Chat and Canvas tabs ----------------
// Up to 800px wide, chat and canvas each get the whole screen and the tabs at the top switch between them. They never
// switch by themselves: something new on the canvas puts a dot on its tab instead.

const phone = matchMedia('(max-width: 800px)');
const $mdot = document.querySelector('#mtab-canvas .mdot');
let mtab = 'chat';
try {
  if (localStorage.getItem('upa.mtab') === 'canvas') mtab = 'canvas';
} catch {}

function showTab(t) {
  mtab = t;
  document.body.dataset.mtab = t;
  for (const b of document.querySelectorAll('#mtabs button')) {
    b.classList.toggle('active', b.dataset.mtab === t);
    b.setAttribute('aria-selected', String(b.dataset.mtab === t));
  }
  if (t === 'canvas') $mdot.hidden = true;
  try {
    localStorage.setItem('upa.mtab', t);
  } catch {}
}
document.querySelectorAll('#mtabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.mtab)));
showTab(mtab);

/** A new item, a new version or an approval request on the canvas, while a phone shows the chat. */
export const canvasNews = () => phone.matches && mtab !== 'canvas' && ($mdot.hidden = false);
/** The user asked for something in the other pane (a link, a button): show that pane. */
export const reveal = (t) => phone.matches && mtab !== t && showTab(t);

// The on-screen keyboard: keep the page inside the visible part of the screen, so the composer stays above the
// keyboard (iOS Safari doesn't resize the page for it). The CSS uses these only on phones.
const vv = window.visualViewport;
if (vv) {
  const fit = () => {
    if (Math.abs(vv.scale - 1) > 0.01) return; // pinch zoom: leave the page alone
    const root = document.documentElement.style;
    root.setProperty('--app-h', `${Math.round(vv.height)}px`);
    root.setProperty('--app-top', `${Math.round(vv.offsetTop)}px`);
    // The keyboard covers the home indicator, so the bottom safe area isn't needed while it's up.
    document.body.classList.toggle('kb', innerHeight - vv.height > 120);
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  fit();
}

// ---------------- TV layout ----------------
// For a TV or a mini PC on one (docs/tv-kiosk.md): the canvas fills the screen, type is large, the chat is a drawer and
// the latest reply shows as one slim line. On with ?tv=1 (off with ?tv=0), from Settings (remembered per browser), or
// when the launchpad says so in its hello.

const tvParam = new URLSearchParams(location.search).get('tv');
let tvSaved = false;
try {
  tvSaved = localStorage.getItem('upa.tv') === '1';
} catch {}
let tvFromLaunchpad = null;
export const tvOn = () => (tvParam === '1' ? true : tvParam === '0' ? false : tvFromLaunchpad ?? tvSaved);
const $tvLine = document.getElementById('tv-line');
const $tvChat = document.getElementById('btn-tv-chat');

export function applyTv() {
  const on = tvOn();
  document.body.classList.toggle('tv', on);
  if (!on) document.body.classList.remove('tv-chat');
  $tvChat.hidden = !on;
  renderTvLine();
  bridgeTv(on);
}
export function setTv(on) {
  tvSaved = on;
  tvFromLaunchpad = null;
  try {
    localStorage.setItem('upa.tv', on ? '1' : '0');
  } catch {}
  applyTv();
  toast(on ? 'TV layout on' : 'TV layout off', 1800);
}
// The launchpad repeats its setting in every hello: follow it when it is on at first, and whenever it changes, so a
// choice made here in Settings stands until the launchpad's own setting moves.
let lpTv;
window.addEventListener('upa:tv', (e) => {
  if (typeof e.detail !== 'boolean' || e.detail === lpTv) return;
  const first = lpTv === undefined;
  lpTv = e.detail;
  if (first && !lpTv) return;
  tvFromLaunchpad = lpTv;
  applyTv();
});
$tvChat.onclick = () => {
  const open = !document.body.classList.contains('tv-chat');
  document.body.classList.toggle('tv-chat', open);
  $tvChat.setAttribute('aria-pressed', String(open));
  if (open) $messages.scrollTop = $messages.scrollHeight;
};

/** The latest thing the assistant said (its SAY line, else the gist of its reply), as one line over the canvas. */
export function renderTvLine() {
  if (!tvOn()) return void ($tvLine.hidden = true);
  const m = S.chat.findLast((x) => x.role === 'assistant');
  $tvLine.hidden = !m;
  if (!m) return;
  $tvLine.classList.toggle('progress', !!m.meta?.progress);
  $tvLine.replaceChildren(h('span', { class: 'tl-from' }, icon(m.meta?.progress ? 'message-square' : 'sparkles'), time(m.ts)), h('span', { class: 'tl-text' }, m.meta?.say ?? gist(m.text)));
}

// ---------------- theme, clock ----------------

const $theme = document.getElementById('btn-theme');
function renderTheme() {
  const t = themeOf(window.TSKit?.mode() ?? 'system');
  $theme.replaceChildren(icon(t.icon));
  $theme.title = `Theme: ${t.short} (click to switch)`;
  $theme.setAttribute('aria-label', `Theme: ${t.short}. Switch theme`);
}
// System → Light → Dark → High-contrast light → High-contrast dark → System (all of them: Settings → Appearance).
$theme.onclick = () => window.TSKit?.setMode(nextTheme(window.TSKit.mode()));
window.addEventListener('ts-themechange', renderTheme);
renderTheme();
// Kriya One keeps the pick for the user (server/one.ts appearance), so every device and an upgrade keep it.
keepTheme((theme) => api('/api/one/appearance', { theme }));

const $clock = document.getElementById('clock');
let clockT = null;
const tick = () => {
  if (!$clock || document.hidden || $clock.offsetParent === null) return syncClock();
  $clock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
};
/** Run the 1s header clock only while #clock is actually visible on screen (hidden in compact-bar, Review/fullscreen modes, narrow screens). */
export function syncClock() {
  const show = !!$clock && !document.hidden && $clock.offsetParent !== null;
  if (show) {
    $clock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    if (!clockT) clockT = setInterval(tick, 1000);
  } else if (clockT) {
    clearInterval(clockT);
    clockT = null;
  }
}
if ($clock && typeof IntersectionObserver === 'function') {
  new IntersectionObserver(() => syncClock()).observe($clock);
}
document.addEventListener('visibilitychange', syncClock);
window.addEventListener('resize', syncClock);
window.addEventListener('focus', syncClock);
window.addEventListener('pageshow', syncClock);
syncClock();
