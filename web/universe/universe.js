// The OS view's page (/universe, in the desktop app's window by desktop/universewin.mjs, or as a page of the browser): the desktop
// (desktop.js), its apps, each in a window, and Kriya's window (kriya/window.js), which is the main Kriya itself.
// The server (server/universe.ts) has the requests; it calls the apps through this page: every call has an id, goes to the
// app's frame and its answer back over the socket. Where the screen goes: universelib.js. On a phone: phone.js.
//   - An app runs in a sandboxed frame of its own (frame.html) and reaches nothing but its `host`.
//   - Listening, talking and typing to Kriya are her window's; this page has no microphone.
import { hydrateIcons, icon } from '../icons.js';
import { initAppInstall } from '../appinstall.js';
import { panelFetch, panelQuery, tokenKnown } from '../panelauth.js';
import { SANDBOX } from '../canvasframe.js';
import { makeDesk } from './desk.js';
import { makeDesktop } from './desktop.js';
import { makePhone } from './phone.js';
import { makePrefs } from './prefs.js';
import { appIcon, glyph, iconHtml, toolIcon } from './icons.js';
import { wake, wireWake } from '../app/wake.js';
import { makePointNotes } from './pointnotes.js';
import { mountConversation, mountKriya, mountTalk } from './kriya/window.js';
import { talkFor, typing } from './kriya/talk.js';
import { canvasFront, typingWatch } from './canvasfront.js';
import { liveReview } from './live/index.js';
import { clockText, dayText } from './widgets.js';
import { makeReach } from './reach.js';
import { asideFor, follows, nextApp, touches, undoView } from './universelib.js';
import { addGrips, pull } from './windowhands.js';
import { cleanInfo, thinWindow } from './thinwin.js';
import { BUTTONS, freePlace, grown, isSized, isThin, keepRect, pulled, shifted, SMALLEST, TITLE, winRect } from './winrect.js';

const $ = (id) => document.getElementById(id);
const text = ($el, t) => $el.textContent !== t && ($el.textContent = t);
const shell = window.kriyaUniverse ?? null; // the desktop app around it; none in a browser
const PAGE = crypto.randomUUID();
const calm = matchMedia('(prefers-reduced-motion: reduce)');
hydrateIcons();
initAppInstall({ call: panelFetch }); // “Install as app” in the desktop's menu; an installed one reports in

// This page's own memory, for when a restart of Kriya makes it load again. Gone with the window.
const WAS = 'kriya-universe';
const was = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(WAS)) ?? {};
  } catch {
    return {};
  }
})();
function remember(patch) {
  Object.assign(was, patch);
  try {
    sessionStorage.setItem(WAS, JSON.stringify(was));
  } catch {}
}

let S = null; // the server's state
// Before the first call to Kriya: that one may be the one that gets no answer.
const reach = makeReach({ reload: () => (settled && remember({ again: windowsNow() }), location.reload()) });
let leaving = false;
let desktop = null; // desktop.js and phone.js, made once the `desk` object is there
let phone = null;
let kWin = null; // Kriya's window
let settled = false; // the apps that were open are back: what opens from now on is news

// Who has the desk: one window at a time (server/universebridge.ts). This page takes it from another one only when the person
// opened it or pressed "Use it here": not when the browser loads the tab again by itself (the entry in its history has our
// mark then), nor when it connects again after a sleep. `tab` stays the same over a reload, so a reload keeps the desk.
let takes = history.state?.desk !== true && !was.byItself ? true : was.here === true;
if (!was.win || (takes && !was.here)) remember({ win: crypto.randomUUID() });
remember({ here: null, byItself: null });
history.replaceState({ ...history.state, desk: true }, '');

// ---------------------------------------------------------------- the server

async function api(path, body) {
  const r = await panelFetch(`/api/universe/${path}`, { method: body ? 'POST' : 'GET', cache: 'no-store', keepalive: !!body, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Kriya answered ${r.status}`), { status: r.status, code: j.code });
  if (j.state) take(j.state);
  return j;
}
const ask = (path, body = {}) => api(path, body).catch((e) => (desk.toast(e.status ? e.message : 'Kriya didn’t answer. Try again.'), null));

function take(st) {
  if (S && st.boot === S.boot && st.rev < S.rev) return;
  const before = S;
  S = st;
  if (S.job?.id !== before?.job?.id) (kAt = null), (sawLast = false);
  if (S.phase === 'working' && before?.phase !== 'working') sawLast = false;
  drawApps();
  drawUndo();
  D.news(S);
}

let sock = null;
let tries = 0;
const tellServer = (m) => sock?.readyState === 1 && sock.send(JSON.stringify(m));
function connect() {
  const q = panelQuery();
  sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/universe/ws?page=${PAGE}&tab=${was.win}${takes ? '&take=1' : ''}${q ? `&${q}` : ''}`);
  sock.onopen = () => {
    tries = 0;
    takes = false; // from now on it only connects again
    tellView(true);
    wins.get('files')?.panel?.changed?.(null); // a break: what was missed
  };
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') take(m);
    else if (m.type === 'call') void called(m);
    else if (m.type === 'show') void openAt(m.app, undefined, m.tab, { stay: true });
    else if (m.type === 'moved') moved();
    else if (m.type === 'theme') window.TSKit.mode() !== m.theme && window.TSKit.setMode(m.theme);
    else if (m.type === 'file') held(m.app, () => wins.get(m.app)?.tell?.({ t: 'changed', path: m.path, stamp: m.stamp }));
    else if (m.type === 'folder') wins.get('files')?.panel?.changed?.(m);
    else if (m.type === 'windows') (kept = m.wins), (filled = m.fill), desktop?.heard({ wins: kept, fill: filled }), tellRoom(); // Kriya gave one another size
  };
  sock.onclose = (e) => {
    if (leaving || e.code === 4409) return;
    reach.look();
    void renew();
    setTimeout(connect, Math.min(10_000, 500 * 2 ** tries++));
  };
}
/** A restart of Kriya takes this page's sign-in with it (server/panelauth.ts): it loads again. */
async function renew() {
  if ((await tokenKnown()) !== false || Date.now() - (was.renewed ?? 0) < 20_000) return;
  remember({ renewed: Date.now(), again: windowsNow() });
  leaving = true;
  location.reload();
}
/** The open windows, the back one first, with where they stand. */
const windowsNow = () => [...open().filter((id) => !recent.includes(id)), ...recent.filter((id) => wins.get(id)?.on).reverse()].map((id) => ({ id, min: wins.get(id).min, at: wins.get(id).at, path: wins.get(id).path }));
/** Another window has the desk now. */
function moved() {
  leaving = true;
  kWin?.close(); // the other one listens now
  $('gone').hidden = false;
  $('gone-here').focus();
}
$('gone-here').onclick = () => (remember({ here: true }), location.reload());

// ---------------------------------------------------------------- the apps: each in a frame of its own

const apps = new Map(); // id → app.json, in the order of the bar
const wins = new Map(); // id → { el, app, on, inst, redo, file, ready, call(), tell() } or a panel { el, on, panel }
let front = null;
let recent = [];
let inFrame = null; // the frame that had the keyboard when it was looked at last
let kAt = null; // where Kriya was last seen working, in this request
let sawLast = false; // the person was at the place of the last change since
let room = { left: 0, right: 0, bottom: 0, over: null }; // of an app's own area: a window ends above the bar of apps
let filled = {}; // app → its window fills the area, or not: what the person chose with the button in the title bar (kept by the server)
let kept = {}; // app → the size and place its window was given, by hand or by Kriya (winrect.js; kept by the server too)
const shapes = new Map(); // app → the proportions its page said last (a window with a thin edge: thinwin.js)
let pulling = null; // { id, rect } while a window is pulled: nothing else moves it then
let away = []; // the apps that Show desktop put away, the front one first: once more brings them back
const nameOf = (id) => apps.get(id)?.name ?? id;
// What every part gets (desk.js).
const D = makeDesk({
  apps: () => [...apps.values()].filter((a) => a.status !== 'coming').map((a) => ({ id: a.id, name: a.name, icon: a.icon, kind: a.kind, ...(a.passing ? { passing: true } : {}), front: front === a.id, open: !!wins.get(a.id)?.on, working: busy(a.id) })),
  open: (id, { path, tab, last } = {}) => openAt(id, path, tab, { last }),
  close: (id) => closeWin(id),
  desktop: (on) => showDesktop(on),
  front: () => (front ? { id: front, name: nameOf(front), title: wins.get(front)?.file ?? '', selection: S?.selection?.app === front ? { ...S.selection, ...rectOf(wins.get(front)) } : null } : null),
  say: (text) => talkFor(desk).say(text, 'typed'),
  icon: (id) => iconHtml(apps.get(id)?.icon ?? 'app'),
  tab: (to) => phone.go(to === 'desktop' ? 'desk' : 'kriya'),
});
const { desk } = D;
// Live review (live/index.js): its windows come and go with the reviews.
desk.liveReview = liveReview(desk, {
  add: (a) => (apps.set(a.id, { kind: 'panel', status: 'ready', about: '', ...a }), drawDock(), D.news()),
  drop: async (id) => {
    await closeWin(id);
    drop(id);
    apps.delete(id);
    drawDock();
    D.news();
  },
});
const first = await desk.api('/api/os/desk/state').catch(() => null); // what the server keeps of the desktop
filled = first?.layout?.fill ?? {};
kept = first?.layout?.wins ?? {};
desk.osPrefs = makePrefs(desk, {
  kept: first?.layout ?? {},
  save: (patch) => desktop.save(patch),
  scene: { get: () => desktop.scene, set: (id) => desktop.setScene(id) },
  form: (f) => kWin?.setForm(f),
  talk: (w) => talkFor(desk).setWay(w),
  classic: () => back(),
});
/** Where the cell or line the person is in stands on the page, when the app told it (`caret`: in its own px). */
function rectOf(w) {
  if (!w?.cell) return {};
  const b = w.body.getBoundingClientRect();
  return { rect: { ...w.cell, x: Math.round(b.left + w.cell.x), y: Math.round(b.top + w.cell.y) } };
}
const open = () => [...apps.keys()].filter((id) => wins.get(id)?.on);
/** Is its window on the screen? min: put away, by the person or because Kriya only works in it. A phone shows one app. */
const visible = (id) => {
  const w = wins.get(id);
  return !!w?.on && (desk.phone ? id === front : !w.min);
};
const theme = () => ({ theme: TSKit.isDark() ? 'dark' : 'light', contrast: document.documentElement.dataset.contrast ?? '' });

function win(id) {
  let w = wins.get(id);
  if (w) return w;
  const app = apps.get(id);
  const el = document.createElement('section');
  el.className = 'win off';
  el.id = `win-${id.replace(':', '-')}`;
  el.setAttribute('aria-label', app.name);
  el.inert = true;
  el.innerHTML = `<header class="win-top"><button type="button" class="p-home ph-only" data-win="home">${icon('chevron-left').outerHTML}Home</button><button type="button" class="win-menu" data-win="menu" aria-haspopup="menu">${iconHtml(app.icon)}</button><b class="win-name"></b>${app.readonly ? `<span class="view-only">${icon('eye').outerHTML}View only. Tell Kriya what to change.</span>` : ''}<span class="busy-tag">Kriya is working<span class="more"> here</span></span><span class="sp"></span><button type="button" class="icon-btn" data-win="point" title="Review" aria-pressed="false">${glyph('crosshair')}</button><button type="button" class="icon-btn ph-only" data-apps><span class="n-apps"></span></button><button type="button" class="icon-btn" data-win="min" title="Minimise">${glyph('minus')}</button><button type="button" class="icon-btn" data-win="own" title="Back to the app’s own size" hidden>${glyph('rotate-ccw')}</button><button type="button" class="icon-btn" data-win="fill"></button><button type="button" class="icon-btn" data-win="close" title="Close">${glyph('x')}</button></header><div class="win-body"></div>`;
  el.querySelector('[data-win="home"]').onclick = () => showDesktop(true);
  el.querySelector('[data-win="point"]').setAttribute('aria-label', `Review ${app.name}`);
  el.querySelector('[data-win="point"]').onclick = () => notes.toggle(id);
  el.querySelector('[data-win="min"]').setAttribute('aria-label', `Minimise ${app.name}`);
  el.querySelector('[data-win="min"]').onclick = () => minimise(id);
  handsOn(id, el);
  el.querySelector('[data-win="fill"]').onclick = () => fillWin(id);
  el.querySelector('[data-win="own"]').setAttribute('aria-label', `${app.name}: back to its own size`);
  el.querySelector('[data-win="own"]').onclick = () => {
    ownWin(id);
    el.querySelector('.rs-se').focus({ preventScroll: true }); // this button is gone now
  };
  const shut = el.querySelector('[data-win="close"]');
  shut.setAttribute('aria-label', `Close ${app.name}`);
  shut.onclick = () => void closeWin(id);
  const body = el.lastElementChild;
  addGrips(el, { name: () => nameOf(id), hold: (how) => holdWin(id, how), by: (dw, dh) => growWin(id, dw, dh), own: () => ownWin(id) });
  w = { el, body, app, on: false, min: false, seen: false, file: '', redo: false, inst: '' };
  w.thin = thinWindow(el, {
    name: app.name, hold: (e) => holdWin(id, 'move', e), menu: (x, y) => winMenu(id, x, y), fill: () => rectFor(id)?.can && fillWin(id), focus: () => void focusApp(id),
    press: (c, value) => w.panel?.press?.(c, value), move: (dx, dy) => (moveBy(id, [dx, dy]), sayPlace(id)), size: (n) => growWin(id, n, 0), again: () => place(id),
  });
  body.addEventListener('os-window', (e) => {
    if (!w.thin.on) return; // only such a window has anything to hear from its page
    const d = cleanInfo(e.detail);
    const turned = d.shape && JSON.stringify(d.shape) !== JSON.stringify(shapes.get(id));
    if (turned) shapes.set(id, d.shape);
    w.thin.told(d);
    if (turned) tellRoom(), !pulling && front === id && saySize(id);
  });
  new MutationObserver(() => w.thin.on && place(id)).observe(el, { childList: true }); // the comments' bar came or went
  wins.set(id, w);
  $('wins').append(el);
  seeHer(true);
  place(id);
  w.ready = app.kind === 'panel' ? panel(w) : frame(w);
  w.ready.catch((e) => {
    console.error(e);
    w.body.replaceChildren(message(`${app.name} did not start.`, 'Try again', () => {
      const was = front === id;
      drop(id);
      if (was) show(id);
    }));
  });
  return w;
}
function message(text, label, act) {
  const d = document.createElement('div');
  d.className = 'msg';
  const p = document.createElement('p');
  p.textContent = text;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn';
  b.textContent = label;
  b.onclick = act;
  d.append(p, b);
  return d;
}
async function panel(w) {
  w.body.addEventListener('os-title', (e) => {
    w.quiet = e.target.dataset?.titles === 'own'; // the app itself shows what is open: here only its name
    w.file = String(e.detail ?? '').slice(0, 200);
    drawDock();
    tellView();
  });
  const { mount } = await import(`./panels/${w.app.panel ?? w.app.id}.js`);
  const p = await mount(w.body, desk, { path: w.first?.path, tab: w.first?.tab ?? w.app.tab, thin: () => isThin(apps.get(w.app.id)) });
  const some = () => (w.body.querySelector('[autofocus], button, input, a[href], [tabindex="0"]') ?? dockBtn(w.app.id))?.focus();
  w.panel = { shown: (on) => p.shown(on), go: (to) => p.go(to), focus: () => (p.focus ? (p.focus(), w.body.contains(document.activeElement) || some()) : some()), changed: (m) => p.changed?.(m), point: () => p.point?.(), item: () => p.item?.() ?? null, hold: (on) => p.hold?.(on), tap: () => p.tap?.(), press: (c, value) => p.press?.(c, value), close: () => p.close() };
  w.file ||= p.title?.() ?? '';
  w.panel.shown(visible(w.app.id));
}

/** An app's frame, sandboxed under a token of its own; both sides talk over one channel that nobody else has. */
async function frame(w) {
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_');
  const url = `/ui/universe/frame.html?app=${w.app.id}`;
  const made = panelFetch('/api/canvas-origin/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, token }) });
  const el = document.createElement('iframe');
  el.setAttribute('sandbox', SANDBOX);
  el.title = w.app.name;
  el.src = `/_c/${token}${url}`;
  const { port1: port, port2 } = new MessageChannel();
  const waiting = new Map();
  w.frame = el;
  w.tell = (m) => port.postMessage(m);
  w.call = (id, method, args) => new Promise((ok, no) => {
    waiting.set(id, { ok, no });
    port.postMessage({ t: 'call', id, method, args });
  });
  // The comments' questions to the app (pointnotes.js): what is at a spot, where it is now, how the page looks.
  const pointed = new Map();
  w.point = (op, body) => new Promise((ok) => {
    const id = crypto.randomUUID();
    pointed.set(id, ok);
    port.postMessage({ t: 'point', id, op, body });
    setTimeout(() => pointed.delete(id) && ok(null), 10_000);
  });
  const there = new Promise((ok, no) => {
    const give = (e) => {
      if (e.source !== el.contentWindow || e.data?.universe !== 'hello') return;
      removeEventListener('message', give);
      const styles = [...document.querySelectorAll('#tokens, link[rel="stylesheet"][href*="font"]')].map((l) => l.getAttribute('href')).filter((h) => h.startsWith('/'));
      el.contentWindow.postMessage({ universe: 'init', app: { id: w.app.id, name: w.app.name }, module: w.app.module, readonly: !!w.app.readonly, styles, ...theme(), room: w.room ?? room }, '*', [port2]);
    };
    addEventListener('message', give);
    port.onmessage = ({ data: m }) => {
      if (m.t === 'ready') return (w.redo = m.redo), (w.inst = crypto.randomUUID()), ok();
      if (m.t === 'failed') return no(new Error(m.message));
      if (m.t === 'answer') {
        const p = waiting.get(m.id);
        waiting.delete(m.id);
        return m.ok ? p?.ok(m.result) : p?.no(Object.assign(new Error(m.error.message), { code: m.error.code }));
      }
      if (m.t === 'pointed') return pointed.get(m.id)?.(m.result), void pointed.delete(m.id);
      if (m.t === 'event') return appEvent(w, m.type, m.data);
      if (m.t === 'typing') return hands.typed(el);
      if (m.t === 'focused') return D.touched('focus');
      if (m.t === 'files') return void appFiles(w, port, m);
      if (m.t === 'pressed') {
        wake.poke(); // a swipe too, which is no press for the browser
        D.touched('press');
        raise(w.app.id);
        // Where the app keeps the press to itself (its toolbar), its page would not get the keyboard.
        setTimeout(() => front === w.app.id && document.activeElement !== el && !w.el.inert && el.focus());
        return;
      }
      if (m.t === 'key') return void keys({ code: m.code, shiftKey: m.shift, up: m.up });
    };
  });
  w.body.append(el);
  const r = await made;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  await there;
  w.tell({ t: 'shown', on: visible(w.app.id) });
}
function appEvent(w, type, data) {
  if (type === 'title') (w.file = String(data?.name ?? '').slice(0, 200)), drawDock(), tellView();
  else if (type === 'caret') (w.cell = cellOf(data)), front === w.app.id && D.news();
  else if (type === 'closed') closeWin(w.app.id);
  else if (['selection', 'personChanged', 'saved'].includes(type)) tellServer({ type: 'event', app: w.app.id, event: type, data });
}
async function appFiles(w, port, { id, op, args }) {
  try {
    if (!['read', 'write', 'create', 'first'].includes(op)) throw new Error('There is no such call.');
    const q = new URLSearchParams({ app: w.app.id });
    for (const k of ['path', 'name', 'stamp']) if (args?.[k] != null) q.set(k, args[k]);
    const r = await panelFetch(`/api/universe/files/${op}?${q}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: args?.bytes ?? null });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw Object.assign(new Error(j.error || `Kriya answered ${r.status}`), { code: j.code });
    }
    const meta = JSON.parse(decodeURIComponent(r.headers.get('x-universe-meta') ?? '%7B%7D'));
    if (op === 'read') w.path = args.path; // what is open in it, for when this page is loaded again
    if (op === 'read' || op === 'first') {
      const bytes = await r.arrayBuffer();
      port.postMessage({ t: 'file', id, ok: true, result: { ...meta, bytes } }, [bytes]);
    } else {
      const result = { ...(await r.json().catch(() => ({}))), ...meta };
      if (op === 'create') w.path = result.path;
      port.postMessage({ t: 'file', id, ok: true, result });
    }
  } catch (e) {
    port.postMessage({ t: 'file', id, ok: false, error: { message: e.message, code: e.code } });
  }
}

// ---- the calls of the server. An id is carried out once; asked again (after a short break), it gets the same answer.
const answers = new Map();
async function called({ id, app, method, args }) {
  if (!answers.has(id)) {
    answers.set(id, carry(id, app, method, args).then((result) => ({ ok: true, result }), (e) => ({ ok: false, error: { message: e.message, code: e.code } })));
    if (answers.size > 200) answers.delete(answers.keys().next().value);
  }
  tellServer({ type: 'answer', id, ...(await answers.get(id)) });
}
async function carry(id, app, method, args) {
  if (!apps.has(app)) throw new Error('There is no such app.');
  if (method === 'need') {
    // A worker works in its app behind the person's back; only Kriya's own request may bring an app forward.
    go(app, !S?.given?.some((g) => g.app === app));
    const w = win(app);
    await w.ready;
    tellView(true);
    return { inst: w.inst, redo: w.redo };
  }
  const w = wins.get(app);
  if (!w?.on || !w.call) throw Object.assign(new Error('The app is not open.'), { code: 'not_open' });
  await w.ready;
  // The person points at places in it and comments: it stays as it is until they have sent that, or left.
  if (notes.has(app) && !['look', 'stop'].includes(method) && !(method === 'open' && (!args?.path || args.path === w.path))) throw Object.assign(new Error(`The person is commenting on ${w.app.name} right now, so nothing was changed. End your turn: their comments come as a message of their own, then go on with both.`), { code: 'reviewing' });
  return w.call(id, method, args);
}

/** What the server has to know of the page, when it changed. */
let told = '';
function tellView(always) {
  const on = open();
  // An installed tool is no app that Kriya works in, but it is what the person has before them: the panel "tool", by its name.
  const idOf = (id) => (apps.get(id).tool ? 'tool' : id);
  const files = Object.fromEntries(on.map((id) => [idOf(id), apps.get(id).tool ? apps.get(id).name : wins.get(id).file]).filter(([, f]) => f));
  if (front && apps.get(front).tool) files.tool = apps.get(front).name;
  const m = {
    type: 'view', front: front && idOf(front), open: [...new Set(on.map(idOf))], files,
    redo: on.filter((id) => wins.get(id).redo), inst: Object.fromEntries(on.map((id) => [idOf(id), wins.get(id).inst ?? ''])),
  };
  const k = JSON.stringify(m);
  if (k === told && !always) return;
  told = k;
  tellServer(m);
  D.news();
}

// ---------------------------------------------------------------- where a window stands (winrect.js decides)

let her = null; // Kriya's small window, in px of #wins, as it was when the windows last made room for it
let herNow = null; // and as it is, for a window that stands where somebody put it: that one goes back when hers is gone
let resizedAt = 0;
/** always: false when only her window moved: the app stays where it is then, unless it lies on the title bar's buttons now. */
function seeHer(always) {
  const { over } = desk.room;
  const o = $('wins').getBoundingClientRect();
  const now = desk.kriya.form === 'float' && over ? { ...over, x: over.x - o.left, y: over.y - o.top } : null;
  if (!$('kriya').classList.contains('drag')) herNow = now;
  if (always || !now || !her) return void (her = now);
  if ($('kriya').classList.contains('drag')) return;
  const onButtons = ({ el: w }) => touches({ x: now.x - w.offsetLeft - w.offsetWidth + BUTTONS, y: now.y - w.offsetTop, w: now.w, h: now.h }, { width: BUTTONS, height: TITLE });
  if ([...wins.keys()].filter((id) => visible(id) && !wins.get(id).thin.on).some((id) => onButtons(wins.get(id)))) her = now;
}
/** The app as winrect.js has it: one with a thin edge has the proportions its page said last. */
const sized = (id) => {
  const app = apps.get(id) ?? wins.get(id)?.app;
  return isThin(app) && shapes.has(id) ? { ...app, shape: shapes.get(id) } : app;
};
/** null on a phone: there an app is the whole screen (phone.css). */
const rectFor = (id, k = placeOf(id), f = filled[id]) => (desk.phone ? null : winRect(sized(id), f, field(), k?.cx === undefined ? her : herNow, k));
/** Where it was put; `at`: only for as long as it is open, because others were there first. */
const placeOf = (id) => {
  const at = wins.get(id)?.at;
  return at ? { ...kept[id], ...at } : kept[id];
};
const field = () => ({ w: $('wins').clientWidth, h: $('wins').clientHeight });
/** The windows leave some of the desktop to be seen, and used, around them. */
const around = () => !!front && [...wins.keys()].filter(visible).every((id) => rectFor(id)?.whole === false);
function place(id) {
  const { el, thin } = wins.get(id);
  const r = pulling?.id === id && !desk.phone ? pulling.rect : rectFor(id);
  thin.set(!!r && isThin(sized(id)));
  for (const [k, v] of [['left', r?.x], ['top', r?.y], ['width', r?.w], ['height', r?.h]]) el.style[k] = r ? `${v}px` : '';
  if (r) thin.stand(r, field(), herNow);
  const b = el.querySelector('[data-win="fill"]');
  b.hidden = !r?.can; // the area is no larger than the window: there is nothing to choose
  el.querySelector('[data-win="own"]').hidden = !r || r.fills || !isSized(apps.get(id), kept[id]);
  if (!r || b.dataset.fills === String(r.fills)) return;
  b.dataset.fills = String(r.fills);
  b.innerHTML = glyph(r.fills ? 'minimize' : 'maximize');
  b.title = r.fills ? 'Back to its own size' : 'Fill the desktop';
  b.setAttribute('aria-label', `${nameOf(id)}: ${r.fills ? 'back to its own size' : 'fill the desktop'}`);
}
/** Every window again: the page, Kriya's window, an app's size or the person's choice changed. */
function arrange() {
  for (const id of wins.keys()) place(id);
  $('area').classList.toggle('around', around());
  guard();
}
function fillWin(id) {
  const to = !rectFor(id).fills;
  const { [id]: _, ...rest } = filled;
  filled = to === (apps.get(id).window?.fill === true) ? rest : { ...rest, [id]: to }; // as the app wants it: nothing to keep
  desktop.save({ fill: filled });
  tellRoom();
}

// ---------------------------------------------------------------- a window's size, by hand

/** What the person chose for an app's window; k: null for the app's own size, and then whether it fills is the app's word too. */
function keepWin(id, k) {
  const { [id]: _, ...rest } = kept;
  const { [id]: __, ...fill } = filled;
  if (wins.has(id)) wins.get(id).at = null;
  kept = k ? { ...rest, [id]: k } : rest;
  filled = k && apps.get(id).window?.fill === true ? { ...fill, [id]: false } : fill;
  desktop.save({ wins: kept, fill: filled });
  tellRoom();
}
const sayWin = (text) => {
  $('win-says').textContent = text;
};
const saySize = (id) => {
  const b = restAt(wins.get(id));
  if (b) sayWin(`${nameOf(id)}: ${Math.round(b.width)} wide, ${Math.round(b.height)} high`);
};
/** Pulled at an edge. A window that fills stops filling and goes with the pointer; its button brings it back. */
function holdWin(id, how, e) {
  let from = null;
  let rec = null;
  return {
    start: () => {
      from = rectFor(id);
      if (how === 'move' && from.fills) {
        // Taken at its title bar it gets its own size, under the pointer.
        const o = $('wins').getBoundingClientRect();
        const own = rectFor(id, placeOf(id), false);
        if (!own.whole) from = { ...shifted({ ...own, x: e.clientX - o.left - (own.w * (e.clientX - o.left - from.x)) / from.w, y: from.y }, 0, 0, field()), freed: true };
      }
      pulling = { id, rect: from };
      wins.get(id).el.classList.add('pulled');
    },
    to: (dx, dy) => {
      if (!pulling || desk.phone) return;
      const to = how === 'move' ? shifted(from, dx, dy, field()) : pulled(from, how, dx, dy, field(), herNow, sized(id));
      rec = !from.freed && ['x', 'y', 'w', 'h'].every((k) => to[k] === from[k]) ? null : keepRect(to, field(), sized(id), kept[id], from);
      // As it will stand once it is let go. While it is moved it goes under Kriya's window too, and gives way at the end.
      pulling.rect = !rec ? from : how === 'move' ? to : rectFor(id, rec, false);
      tellRoom();
    },
    end: (done) => {
      pulling = null;
      wins.get(id)?.el.classList.remove('pulled');
      if (done && rec && wins.has(id)) keepWin(id, rec), how === 'move' ? sayPlace(id) : saySize(id);
      else tellRoom();
    },
  };
}
/** By the keys: both sides give, so that it also grows where one of them is at the edge already. */
function growWin(id, dw, dh) {
  const from = rectFor(id);
  if (!from) return;
  const app = sized(id);
  const to = isThin(app) ? grown(from, dw || dh, app) : { ...from, w: Math.max(SMALLEST.width, from.w + dw), h: Math.max(SMALLEST.height + TITLE, from.h + dh) };
  if (!isThin(app)) (to.x -= (to.w - from.w) / 2), (to.y -= (to.h - from.h) / 2);
  const area = field();
  if (to.w <= area.w - 20 && to.h <= area.h - 8 && (to.w !== from.w || to.h !== from.h)) {
    const rec = keepRect(to, area, app, kept[id], from);
    if (kept[id]?.cx === undefined && !from.fills) delete rec.cx, delete rec.cy; // it was never put anywhere: it stays in the middle
    if (Object.keys(rec).length) keepWin(id, rec);
    else keepWin(id, null);
  }
  saySize(id);
}
function ownWin(id) {
  const { cx, cy } = kept[id] ?? {};
  keepWin(id, cx === undefined ? null : { cx, cy }); // it stays where it is
  const { [id]: _, ...fill } = filled;
  if (_ !== undefined) (filled = fill), desktop.save({ fill }), tellRoom();
  saySize(id);
}

const sayPlace = (id) => {
  const { x, y } = rectFor(id) ?? {};
  if (x !== undefined) sayWin(`${nameOf(id)}: ${Math.round(x)} from the left, ${Math.round(y)} from the top`);
};
/** Behind all the others; the one that was in front before comes forward. */
function putBehind(id, to) {
  recent = [...recent.filter((k) => k !== id), id];
  show(to);
}
/** A window's own menu: at its icon, and with the right mouse button on its title bar or its thin edge. */
function winMenu(id, x, y) {
  const r = rectFor(id);
  if (!r) return;
  const { el, thin } = wins.get(id);
  const behind = recent.filter((k) => k !== id && visible(k));
  desk.menu(x, y, [
    ...thin.items(),
    ...(r.whole && !r.can ? [] : [{ label: 'Move with the arrow keys', icon: 'move', run: () => moveKeys(id, el.querySelector('[data-win="menu"]')) }, { label: 'Size with the arrow keys', icon: 'maximize', run: () => el.querySelector('.rs-se').focus() }]),
    { label: r.fills ? 'Back to its own size' : r.thin ? 'As large as it fits' : 'Fill the desktop', icon: r.fills ? 'minimize' : 'maximize', off: !r.can, run: () => fillWin(id) },
    { label: 'The app’s own size', icon: 'rotate-ccw', off: r.fills || !isSized(apps.get(id), kept[id]), run: () => ownWin(id) },
    null,
    { label: notes.has(id) ? 'Leave the comments' : 'Review', icon: 'crosshair', run: () => notes.toggle(id) },
    ...(r.thin ? [{ label: 'Put behind other windows', icon: 'layers', off: !behind.length, run: () => putBehind(id, behind[0]) }] : []),
    { label: 'Minimise', icon: 'minus', run: () => minimise(id) },
    { label: 'Close', icon: 'x', run: () => void closeWin(id) },
  ]);
}
/** The title bar: it moves the window, twice pressed it fills and back; its icon and the right mouse button have the menu. */
function handsOn(id, el) {
  const bar = el.querySelector('.win-top');
  const menu = el.querySelector('[data-win="menu"]');
  menu.setAttribute('aria-label', `${nameOf(id)}: window menu`);
  const openMenu = (x, y) => winMenu(id, x, y);
  menu.onclick = () => {
    const b = menu.getBoundingClientRect();
    openMenu(b.left, b.bottom + 6);
  };
  bar.addEventListener('contextmenu', (e) => {
    if (desk.phone) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY);
  });
  bar.addEventListener('dblclick', (e) => !desk.phone && !e.target.closest('button') && rectFor(id)?.can && fillWin(id));
  bar.addEventListener('pointerdown', (e) => {
    if (desk.phone || e.target.closest(el.classList.contains('thin') ? 'button' : 'button:not(.win-menu)')) return;
    if (!e.target.closest('button')) {
      e.preventDefault();
      if (!e.button && !el.contains(document.activeElement)) void focusApp(id);
    }
    // The icon is a button too. It keeps the pointer itself, or a mouse click on it would reach the title bar and open no menu.
    const menu = e.target.closest('.win-menu');
    const hold = holdWin(id, 'move', e);
    pull(e, menu ?? bar, { cursor: 'grabbing', ...hold, end: (done) => {
      hold.end(done);
      if (!menu) return;
      const no = (c) => c.stopImmediatePropagation(); // the window was moved by it: that is no click
      menu.addEventListener('click', no, { capture: true, once: true });
      setTimeout(() => menu.removeEventListener('click', no, true), 50);
    } });
  });
}
function moveBy(id, d) {
  const from = rectFor(id, placeOf(id), false);
  const to = shifted(from, ...d, field());
  if (to.x !== from.x || to.y !== from.y) keepWin(id, keepRect(to, field(), sized(id), kept[id], from));
}
/** Moving by the keys: from the window's menu until Enter, Escape (back to where it was) or the keyboard goes elsewhere. */
function moveKeys(id, at) {
  const was = [kept, filled, wins.get(id).at];
  const end = () => {
    at.removeEventListener('keydown', key);
    at.removeEventListener('blur', end);
    wins.get(id)?.el.classList.remove('pulled');
    if (wins.has(id)) place(id);
  };
  const key = (e) => {
    const n = e.shiftKey ? 4 : 20;
    const d = { ArrowRight: [n, 0], ArrowLeft: [-n, 0], ArrowDown: [0, n], ArrowUp: [0, -n] }[e.key];
    if (!d && !['Enter', 'Escape'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      [kept, filled, wins.get(id).at] = was;
      desktop.save({ wins: kept, fill: filled });
      tellRoom();
    }
    if (!d) return end(), sayPlace(id);
    moveBy(id, d);
    sayPlace(id);
  };
  at.focus();
  at.addEventListener('keydown', key);
  at.addEventListener('blur', end);
  wins.get(id).el.classList.add('pulled');
  sayWin(`Arrow keys move ${nameOf(id)}, with Shift in small steps. Enter: done. Escape: back.`);
}

// ---------------------------------------------------------------- the windows: one in front, the others behind it; on a phone one at a time

/** The first time an app grows out of its icon; on a phone the screen slides sideways between open apps. */
function swap(from, id, first, still) {
  const several = !desk.phone && [...wins.keys()].filter(visible).length > 1;
  $('wins').classList.toggle('several', several);
  syncFrameWatch();
  for (const [k, w] of wins) {
    const on = visible(k);
    if (k === id || !on) w.el.getAnimations().forEach((a) => a.cancel());
    w.el.classList.toggle('off', !on);
    w.el.classList.toggle('front', k === id);
    w.el.inert = !on;
    w.el.style.zIndex = desk.phone ? '' : `${1 + recent.length - recent.indexOf(k)}`;
    if (w.seen === on) continue;
    w.seen = on;
    if (w.panel) w.panel.shown(on);
    else w.tell?.({ t: 'shown', on });
  }
  if (!desk.phone && !first) return; // it was on the screen already
  if (still || calm.matches || !id) return;
  const e = wins.get(id).el;
  const old = desk.phone && from && wins.get(from)?.on ? wins.get(from).el : null;
  const opt = { duration: 340, easing: 'cubic-bezier(.2, 0, 0, 1)' };
  if (old) old.classList.remove('off');
  let a;
  if (first || !old) {
    const b = ((desk.phone && $('icons').querySelector(`[data-id="${id}"]`)) || dockBtn(id)).getBoundingClientRect();
    const r = $('area').getBoundingClientRect();
    const [x, y] = [r.left + e.offsetLeft + e.offsetWidth / 2, r.top + e.offsetTop + e.offsetHeight / 2];
    if (desk.phone) e.style.zIndex = 2;
    a = e.animate([{ transform: `translate(${b.left + b.width / 2 - x}px, ${b.top + b.height / 2 - y}px) scale(.05)`, opacity: 0.3 }, { transform: 'none', opacity: 1 }], opt);
  } else {
    const order = [...apps.keys()];
    // By the area's width, not their own: a small window goes all the way off the screen too.
    const d = (order.indexOf(id) > order.indexOf(from) ? 1 : -1) * $('area').clientWidth;
    a = e.animate([{ transform: `translateX(${d}px)` }, { transform: 'none' }], opt);
    old.animate([{ transform: 'none' }, { transform: `translateX(${-d}px)` }], opt);
  }
  a.onfinish = () => {
    if (old && front === id) old.classList.add('off');
  };
}
function setFront(id, first, still) {
  const from = front;
  if (from === id && !first) return;
  front = id;
  if (id) (recent = [id, ...recent.filter((x) => x !== id)]), phone.mark();
  if (id) seeHer(true), place(id);
  drawDock(); // first, so that the icon the app grows from is there
  // A frame behind the front window keeps no keyboard: so a press in it is news (watchFrames).
  const a = document.activeElement;
  if (a?.tagName === 'IFRAME' && a.closest('.win') && a.closest('.win') !== wins.get(id)?.el) a.blur(), (inFrame = null);
  swap(from, id, first, still);
  if (first) tellRoom();
}
/** The person is in this window now: a press or the keyboard, also in an app's own page. */
function raise(id) {
  if (id && id !== front && !desk.phone && visible(id)) setFront(id), tellRoom(false), tellView();
}
const idOfWin = (el) => [...wins].find(([, w]) => w.el === el)?.[0];
for (const t of ['pointerdown', 'focusin']) $('wins').addEventListener(t, (e) => raise(idOfWin(e.target.closest('.win'))), true);
/** A press inside a tool's page is never heard here; but then its frame has the keyboard, and that is seen. The apps of the OS view tell it (frame.js). */
function watchFrames() {
  const a = document.activeElement;
  const now = a?.tagName === 'IFRAME' ? a : null;
  if (now === inFrame) return;
  inFrame = now;
  if (now) raise(idOfWin(now.closest('.win')));
}
addEventListener('blur', () => setTimeout(watchFrames));
// Only poll for cross-frame focus changes while >= 2 windows are open on screen (0 timers when idle on desktop or with 1 window).
let frameWatchT = null;
function syncFrameWatch() {
  const need = $('wins').classList.contains('several') && !document.hidden;
  if (need && !frameWatchT) frameWatchT = setInterval(watchFrames, 120);
  else if (!need && frameWatchT) (clearInterval(frameWatchT), (frameWatchT = null));
}
document.addEventListener('visibilitychange', syncFrameWatch);
/** The next one that is on the screen; on a phone the one before. */
const nextFront = (but) => recent.find((x) => x !== but && wins.get(x)?.on && (desk.phone || !wins.get(x).min)) ?? null;
function minimise(id) {
  const w = wins.get(id);
  if (!w || !visible(id)) return;
  w.min = true;
  leaveFront(id);
  tellView();
}
/** A window went off the screen: the keyboard goes to the next one, or to its icon below. */
function leaveFront(id) {
  if (front !== id) return swap(front, front), drawDock(), tellRoom(false);
  const to = nextFront(id);
  setFront(to, false, true);
  tellRoom(false);
  if (to) void focusApp(to);
  else (dockBtn(id) ?? dockBtn('desk')).focus();
}
/** Bring an app to the screen, because the person wants it there. */
function show(id, { focus = true } = {}) {
  const app = apps.get(id);
  if (!app || app.status === 'coming') return;
  if (settled) kWin?.makeRoom?.(); // over a full-screen chat nobody would see it
  const w = win(id);
  const first = !w.on || (!desk.phone && w.min);
  if (!w.on && !desk.phone) {
    const others = [...wins.keys()].filter((x) => x !== id && visible(x)).map((x) => rectFor(x)).filter((r) => !r.whole);
    seeHer(true);
    w.at = null;
    w.at = freePlace(rectFor(id), others, field(), herNow, kept[id]?.cx !== undefined);
  }
  w.on = true;
  w.min = false;
  setFront(id, first);
  if (S?.job?.sent.at(-1)?.app === id) sawLast = true;
  if (focus) void focusApp(id);
  drawDock();
  tellView();
}
/** desk.openApp: an app or a panel, at a file or a tab. stay: Kriya asked, so on a phone the tab stays as it is. */
async function openAt(id, path, tab, { stay = false, last = false } = {}) {
  if (id === 'tool') {
    if (!apps.has(`tool:${tab}`)) await newTools(); // finished a moment ago: this page has not heard of it yet
    return apps.has(`tool:${tab}`) ? openAt(`tool:${tab}`, path, undefined, { stay }) : false; // each tool has a window of its own
  }
  const app = apps.get(id);
  if (!app || app.status === 'coming') return false;
  if (path && busy(id)) return desk.toast(`Kriya is working in ${app.name}. Stop the work first.`), false;
  if ((path || tab) && notes.has(id)) return desk.toast(`Send or cancel your comments on ${app.name} first.`), false;
  const w = win(id);
  const fresh = !w.panel;
  if (fresh) w.first = { path, tab }; // a panel that is only now being made starts there
  if (!stay) phone.go('desk');
  show(id, { focus: !stay });
  try {
    await w.ready;
    if (w.panel && !fresh && (path || tab)) w.panel.go({ path, tab });
    else if (w.call && path) await w.call(crypto.randomUUID(), 'open', { path, name: path.split(/[\\/]/).at(-1) }), tellView(true);
    if (last) w.tell?.({ t: 'place' }); // where Kriya changed something last
    return true;
  } catch (e) {
    desk.toast(e.message);
    return false;
  }
}
/** Kriya brought an item of its canvas to the front: a tool's app has a window of its own here (panels/whiteboard.js leaves it out). */
desk.putInFront = (item) => {
  if (item?.kind === 'tool') void openAt('tool', undefined, item.tool, { stay: true });
};
// ---- a page that Kriya shows on its canvas (canvasfront.js): the Whiteboard comes to the front with it, once the person has
// finished typing or talking. Only here: the OS view works in one window at a time, the one the person opened last, and
// any other has let go of Kriya's news (moved()).
const hands = typingWatch();
addEventListener('input', (e) => typing(e.target) && hands.typed(e.target), true);
// A press out here after typing in an app's own page: they have gone elsewhere, also when that page keeps the keyboard.
addEventListener('pointerdown', () => document.activeElement?.tagName === 'IFRAME' && hands.done(), true);
// The page of a tool, or on the Whiteboard, tells it itself (web/bridge.js).
addEventListener('message', (e) => e.data?.upa === 'typing' && document.activeElement?.contentWindow === e.source && hands.typed(document.activeElement));
/** Is something being said to Kriya? talk.js has the state. */
const recording = () => {
  const L = kWin && !leaving ? talkFor(desk).L : null;
  return !!L && !!(L.take || L.gotIt || (L.way === 'hands' && (L.rec || L.live)));
};
/** The canvas item the person sees now (a page on the Whiteboard, a tool's app), or null: her window is not over it, no phone tab before it. */
desk.canvasItem = () => (front && visible(front) && phone.onDesk && !document.getElementById('area')?.inert ? wins.get(front)?.panel?.item?.() ?? null : null);
desk.typing = () => hands.on();
desk.commenting = () => notes.any();
desk.occupied = () => recording() || hands.on() || !!pulling || notes.any();
/** Comments on what an app shows (pointnotes.js). What would change it meanwhile waits. */
const after = new Map(); // app → what to do then
const notes = makePointNotes(desk, {
  win: (id) => wins.get(id), name: nameOf, visible, busy: (id) => busy(id), front: () => front,
  free: (id) => {
    const list = after.get(id) ?? [];
    after.delete(id);
    list.forEach((f) => f());
    if (kWin && !leaving) setTimeout(() => talkFor(desk).paint()); // what waited to be read goes on
  },
});
function held(id, f) {
  if (notes.has(id)) after.set(id, [...(after.get(id) ?? []), f]);
  else f();
}
const canvasNews = canvasFront({
  busy: () => desk.occupied(),
  ready: () => apps.has('whiteboard') && !!kWin,
  seen: () => !document.hidden,
  front: (item) => (phone.go('desk'), void openAt('whiteboard', undefined, item.id, { stay: true })), // the keyboard stays where it is
  notice: (item, n) => desk.toast(`“${item.title}” ${n > 1 ? 'was updated' : 'is'} on the Whiteboard.`, { action: { label: 'Open', run: () => void openAt('whiteboard', undefined, item.id) } }),
});
desk.canvasNews = (e) => leaving || canvasNews.heard(e);
/** Everything off the screen, and back to the same places. Nothing is closed. */
function showDesktop(on = front !== null) {
  if (settled) kWin?.makeRoom?.();
  if (on) {
    if (!front) return;
    away = recent.filter(visible);
    for (const id of away) wins.get(id).min = true;
    setFront(null);
    dockBtn(away[0])?.focus();
  } else {
    if (front) return;
    const back = away.filter((id) => wins.get(id)?.on);
    if (!back.length) back.push(...recent.filter((id) => wins.get(id)?.on).slice(0, 1));
    if (!back.length) return;
    if (!desk.phone) for (const id of back) wins.get(id).min = false;
    return show(back[0]);
  }
  tellView();
}
/** Where Kriya is working the person came to watch: the keyboard stays out of there. */
async function focusApp(id) {
  if (busy(id)) return dockBtn(id).focus();
  const w = wins.get(id);
  await w.ready.catch(() => {});
  if (front !== id) return;
  if (w.panel) w.panel.focus();
  else if (w.frame) w.frame.focus(), w.tell({ t: 'focus' });
}
/** The work moves on to an app (universelib.js follows()). */
function go(id, lead) {
  const w = win(id);
  if (lead) {
    const to = follows({ front, kAt }, id);
    kAt = id;
    if (to) return show(id, { focus: false });
    if (front === id) kWin?.makeRoom?.(); // Kriya works in what is in front, behind the full-screen chat
  }
  if (!w.on) {
    w.on = w.min = true;
    drawDock();
    tellView();
  }
}
/** Its frame goes too: the next time it starts anew (its file is saved). */
function drop(id) {
  const w = wins.get(id);
  if (!w) return;
  notes.drop(id);
  wins.delete(id);
  w.panel?.close();
  w.thin.close();
  w.el.remove();
}
async function closeWin(id) {
  const w = wins.get(id);
  if (!w?.on) return;
  if (busy(id)) return desk.toast(`Kriya is working in ${w.app.name}. Stop the work first.`);
  if (!(await notes.leave(id)) || !w.on) return;
  w.on = false;
  recent = recent.filter((x) => x !== id && wins.get(x)?.on);
  leaveFront(id);
  drawDock();
  tellView();
  if (w.call) await Promise.race([w.ready.then(() => w.call(crypto.randomUUID(), 'close', {})).catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
  if (!w.on && wins.get(id) === w) drop(id);
}
function step(by) {
  const to = nextApp([...apps.keys()], open(), front, by);
  if (to) show(to);
}

// ---- the bar of apps
const busy = (id) => !!S?.working?.includes(id); // Kriya, or a worker that was given the app
const dockBtn = (id) => $('dock').querySelector(`[data-id="${id}"]`);
// In the bar: Kriya's own apps, Web Browser and Music, then what else is open, and Show desktop.
const inDock = (a) => (!a.tool && !a.passing) || a.icon === 'browser' || a.icon === 'music';
let dockKey = '';
let waiting = 0; // workers that wait for the person
function buildDock() {
  const usable = [...apps.values()].filter((a) => a.status !== 'coming');
  const list = [...usable.filter(inDock), null, ...usable.filter((a) => !inDock(a) && wins.get(a.id)?.on), { id: 'desk' }];
  const key = JSON.stringify(list.map((a) => a && [a.id, a.icon]));
  if (key === dockKey) return;
  dockKey = key;
  const had = document.activeElement?.closest?.('#dock button')?.dataset.id;
  $('dock').replaceChildren(...list.map((a) => {
    const li = document.createElement('li');
    if (!a) return (li.className = 'gap'), li.setAttribute('role', 'presentation'), li;
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = a.id;
    b.innerHTML = `<span class="app-ico">${a.id === 'desk' ? glyph('desktop') : iconHtml(a.icon)}</span><span class="tip" aria-hidden="true"></span>`;
    b.lastChild.textContent = a.name ?? 'Show desktop';
    b.onclick = () => (a.id === 'desk' ? showDesktop() : show(a.id));
    li.append(b);
    return li;
  }));
  if (had) (dockBtn(had) ?? dockBtn('desk')).focus();
}
$('dock').onkeydown = (e) => {
  const all = [...$('dock').querySelectorAll('button')];
  const i = all.indexOf(document.activeElement);
  const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: all.length - 1 }[e.key];
  if (to !== undefined) e.preventDefault(), all[(to + all.length) % all.length].focus();
  if (e.key === 'Escape' && front && !busy(front)) void focusApp(front);
};
function drawDock() {
  buildDock();
  const put = front ? [] : away.filter((id) => wins.get(id)?.on);
  const back = put.length > 1 ? `${put.length} windows` : put.length ? nameOf(put[0]) : '';
  for (const b of $('dock').querySelectorAll('button')) {
    const { id } = b.dataset;
    if (id === 'desk') {
      const label = back ? `Back to ${back}` : 'Show desktop';
      text(b.querySelector('.tip'), label);
      b.setAttribute('aria-label', label);
      continue;
    }
    const on = !!wins.get(id)?.on;
    b.classList.toggle('open', on);
    b.classList.toggle('front', front === id);
    b.classList.toggle('min', on && !desk.phone && wins.get(id).min);
    b.classList.toggle('busy', busy(id));
    const n = id === 'workforce' ? waiting : 0;
    let mark = b.querySelector('.n');
    if (n && !mark) b.append((mark = Object.assign(document.createElement('span'), { className: 'n' })));
    if (mark) (mark.hidden = !n), text(mark, `${n}`);
    b.setAttribute('aria-label', `${nameOf(id)}${n ? `, ${n} waiting for you` : ''}${front === id ? ', in front' : !on ? '' : !desk.phone && wins.get(id).min ? ', open, minimised' : ', open'}${busy(id) ? ', Kriya is working here' : ''}`);
  }
  $('area').classList.toggle('apps', !!front);
  $('area').classList.toggle('around', around());
  guard();
  phone.draw();
  const title = (w) => (w.file && !w.quiet && w.file !== w.app.name ? `${w.app.name}: ${w.file}` : w.app.name);
  for (const w of wins.values()) text(w.el.querySelector('.win-name'), title(w));
  text($('s-front'), front ? title(wins.get(front)) : 'Desktop');
  $('s-front').classList.toggle('named', !!front); // the window itself has the name: here only for who can't see it
}
/** What isn't seen isn't reached by the keyboard or a screen reader either. */
function guard() {
  const onDesk = phone.onDesk;
  $('home').inert = (!!front && !around()) || !onDesk;
  $('wins').inert = $('dock').inert = !onDesk;
  $('conv').inert = desk.phone && onDesk;
}
let busyKey = '';
function drawApps() {
  drawDock();
  for (const [id, w] of wins) w.el.classList.toggle('busy', busy(id));
  const k = [...wins.keys()].filter(busy).join();
  if (k === busyKey) return;
  busyKey = k;
  for (const [id, w] of wins) w.tell && void w.ready.then(() => w.tell({ t: 'working', on: busy(id) })).catch(() => {});
}
/** Every installed tool with an app is an app here too: it opens in the panel "tool". One made with Add New App keeps the
    icon the person picked, in its window and the dock too. */
function setTools({ tools: now }) {
  for (const [id, a] of apps) {
    if (!a.tool || now.some((t) => t.slug === a.tab)) continue;
    notes.drop(id); // removed from Kriya: there is nothing left to comment on
    if (wins.get(id)?.on) void closeWin(id);
    apps.delete(id);
  }
  for (const t of now) apps.set(`tool:${t.slug}`, { id: `tool:${t.slug}`, name: t.name, about: t.about, get icon() { return desk.icons().find((i) => i.tool === t.slug)?.icon ?? toolIcon(t.slug, t.name); }, kind: 'panel', status: 'ready', tool: true, panel: 'tool', tab: t.slug, window: t.window });
  drawDock();
  tellRoom();
  D.news();
}
/** An app got another icon: in the dock and at the top of its window too. */
function newIcons() {
  drawDock();
  for (const w of wins.values()) {
    const had = w.el.querySelector('.win-menu .app-ic');
    const pic = appIcon(w.app.icon);
    if (had && had.getAttribute('src') !== pic.getAttribute('src')) had.replaceWith(pic);
  }
}
const newTools = () => desk.api('/api/os/desk/state').then(setTools).catch(() => {});
/** Where a window's body stands once it is there: its own rectangle is another one while the window flies in. */
function restAt(w) {
  const at = w?.el.offsetParent?.getBoundingClientRect();
  return at && { left: at.left + w.el.offsetLeft + w.body.offsetLeft, top: at.top + w.el.offsetTop + w.body.offsetTop, width: w.body.offsetWidth, height: w.body.offsetHeight };
}
/** The windows in their places, and what Kriya's window covers of each, told to the apps in the app's own px.
    `--room`: the width at the right that pages, slides and lists keep free of her small window, when it stands there
    (frame.js sets the same for an app in a frame). None where she does not reach a small window. */
function tellRoom(always = true) {
  seeHer(always);
  arrange();
  notes.stand();
  const { over: r } = desk.room;
  for (const w of wins.values()) {
    const b = restAt(w);
    const over = r && b ? { ...r, x: Math.round(r.x - b.left), y: Math.round(r.y - b.top) } : null;
    const its = { ...room, over: over && touches(over, b) ? over : null };
    its.beside = w.thin.on ? 0 : asideFor(desk.kriya.form, its.over, b?.width ?? 0);
    w.body.style.setProperty('--room', `${its.beside}px`);
    const k = JSON.stringify(its);
    if (w.roomKey === k) continue;
    w.roomKey = k;
    w.room = its;
    if (w.tell) void w.ready.then(() => w.tell({ t: 'look', room: w.room })).catch(() => {});
  }
}
/** The desktop's own state, and Kriya's window with it. */
async function setUpDesktop() {
  const st = first ?? (await desk.api('/api/os/desk/state'));
  setTools(st);
  $('kriya').hidden = $('conv').hidden = false;
  kWin = mountKriya($('kriya'), desk);
  wireWake({ working: talkFor(desk).answering }); // keep the screen awake while it is used
  if (!$('gone').hidden) kWin.close(); // another window has the desk: that one listens
  phone.brain({ mountConversation, mountTalk });
  const tellWaits = () => {
    const t = talkFor(desk);
    desktop.asks([t.S?.ask?.id, ...t.feed.approvals.keys()].filter(Boolean).join());
  };
  talkFor(desk).on(() => (recording() && hands.done(), canvasNews.waits && canvasNews.look(), tellWaits()));
  if (!first) (filled = st.layout.fill ?? {}), (kept = st.layout.wins ?? {}), arrange();
  for (const news of ['front', 'phone']) desk.on(news, () => tellRoom());
  desk.on('apps', newIcons);
  desk.on('phone', () => swap(front, front)); // a wide screen shows them all, a narrow one the one in front
  desk.on('room', () => tellRoom(performance.now() - resizedAt < 500 && !$('kriya').classList.contains('drag'))); // with the page's size hers moves too, a moment later
  addEventListener('pointerup', () => setTimeout(() => tellRoom(false))); // her window was let go: it told its place before
  if (S) D.news(S); // the state that came before it was there
  await desktop.begin(st);
  $('focus').setAttribute('aria-pressed', String(desktop.quiet));
}

async function load() {
  while (!apps.size) {
    try {
      for (const a of (await api('options')).apps) if (!a.hidden) apps.set(a.id, a);
    } catch {
      reach.load(false);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  reach.load(true);
  drawDock();
  await setUpDesktop().catch((e) => (console.error(e), desk.toast('The desktop did not load all of its parts. Open this page again.')));
  $('set').hidden = !apps.has('settings');
  for (const a of was.again ?? []) {
    const { id, min, at, path } = typeof a === 'string' ? { id: a } : a; // a string: remembered by an older version
    if (!apps.has(id)) continue;
    if (min && !desk.phone) go(id, false);
    else show(id, { focus: false });
    const w = wins.get(id);
    w.at = at ?? w.at;
    if (path) void w.ready.then(() => w.call?.(crypto.randomUUID(), 'open', { path, name: path.split(/[\\/]/).at(-1) })).then(() => tellView(true)).catch((e) => desk.toast(e.message));
  }
  tellRoom();
  settled = true;
  remember({ again: null });
}

function drawUndo() {
  const u = undoView(S);
  text($('undo-lbl'), u.label);
  $('undo').title = u.on ? u.label : '';
  if (document.activeElement === $('undo') && !u.on) kWin?.focusInput();
  $('undo').disabled = !u.on;
}
$('undo').onclick = () => void ask('undo');
$('set').onclick = () => void openAt('settings');

const cellOf = (d) => (d && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(d[k])) ? { x: d.x, y: d.y, w: d.w, h: d.h } : null);

// ---------------------------------------------------------------- the desktop, the phone, the keys

desktop = makeDesktop(desk, { stage: $('area'), wall: $('wall'), icons: $('icons'), widgets: $('widgets') }, {
  classic: () => back(),
  kriyaHome: () => desk.kriya.form === 'float',
  more: () => phoneItems(),
  tools: () => void newTools(),
  waiting: (n) => ((waiting = n), drawDock()),
  changed: () => desk.osPrefs.changed(),
  inView: () => !front || around(),
});
/** What the top line has on a wide screen. */
const phoneItems = () => [
  { label: TSKit.isDark() ? 'Light look' : 'Dark look', icon: TSKit.isDark() ? 'sun' : 'moon', run: () => TSKit.setMode(TSKit.isDark() ? 'light' : 'dark') },
  ...(apps.has('settings') ? [{ label: 'Settings', icon: 'settings', run: () => void openAt('settings') }] : []),
  { label: 'Switch to Classic', icon: 'arrow-left', run: () => void back() },
];
phone = makePhone(desk, {
  tab: was.tab,
  keep: (tab) => remember({ tab }),
  changed: () => guard(),
  items: (where) => (where === 'desk' ? desktop.deskItems() : phoneItems()),
  longPress: (target, x, y) => desktop.menuFor(target, x, y),
  show: (id) => (phone.go('desk'), show(id)),
  home: () => (phone.go('desk'), showDesktop(true)),
  openApps: () => open().map((id) => ({ id, name: nameOf(id), icon: apps.get(id).icon, file: wins.get(id).file, front: front === id })),
});
desk.on('kriya', () => desktop.layout()); // the widgets take the room her window leaves
$('focus').onclick = () => {
  desktop.focus();
  $('focus').setAttribute('aria-pressed', String(desktop.quiet));
};
let lastTimeText = '';
let clockT = null;
const tick = () => {
  const s = `${dayText()}  ${clockText()}`;
  if (s !== lastTimeText) ((lastTimeText = s), text($('s-time'), s));
};
// #s-time shows HH:MM (no seconds): align to the next minute boundary, pause while hidden, and sync immediately after sleep.
function armClock() {
  clearTimeout(clockT);
  clockT = null;
  if (document.hidden) return;
  tick();
  clockT = setTimeout(armClock, 60_000 - (Date.now() % 60_000) + 50);
}
document.addEventListener('visibilitychange', armClock);
window.addEventListener('focus', armClock);
window.addEventListener('pageshow', armClock);
armClock();
new ResizeObserver(() => ((resizedAt = performance.now()), tellRoom())).observe($('wins')); // the page's size, or Kriya's window at a side
addEventListener('ts-themechange', () => {
  for (const w of wins.values()) w.tell && void w.ready.then(() => w.tell({ t: 'look', ...theme() })).catch(() => {});
});

// H, J and K lie side by side: the desktop and back, the next app, talking to Kriya. None is a key of a browser or of an app.
// Space comes from an app that is only looked at: there too it is held to talk. On the page itself her window hears both.
function keys(e) {
  if (e.code === 'KeyK' || e.code === 'Space') kWin?.talkKey(!e.up);
  else if (e.up) return;
  else if (e.code === 'KeyH') showDesktop();
  else if (e.code === 'KeyJ') step(e.shiftKey ? -1 : 1);
}
addEventListener('keydown', (e) => {
  if (!e.ctrlKey || !e.altKey || e.metaKey || !['KeyH', 'KeyJ'].includes(e.code)) return;
  e.preventDefault();
  keys(e);
}, true);

// ---------------------------------------------------------------- back to Classic

/** From a browser's page its apps go too, so running work is asked about. In the desktop app this page stays as it is. */
const keep = (view) => desk.api('/api/os/desk/view', { body: { view }, keepalive: true }).catch(() => {}); // Kriya opens there from now on
async function back() {
  if (shell) return await keep('classic'), void shell.call('back');
  if (S?.phase === 'working' || S?.phase === 'asking') return $('leaving').showModal();
  await leave();
}
async function leave() {
  leaving = true;
  kWin?.close(); // no microphone from here on
  const openNow = windowsNow();
  const save = open().map((id) => wins.get(id)).filter((w) => w.call).map((w) => w.ready.then(() => w.call(crypto.randomUUID(), 'close', {})));
  await Promise.race([Promise.allSettled([api('leave', {}), ...save]), new Promise((r) => setTimeout(r, 3000))]);
  if (shell) return void (await shell.call('left')); // the shell shuts this page; the view stays as it was
  remember({ again: openNow }); // the same apps when they come back in this tab
  await keep('classic'); // before the chat opens, which would come straight back here
  location.href = '/';
}
$('back').onclick = () => void back();
$('leave-stay').onclick = () => $('leaving').close();
$('leave-go').onclick = () => void leave();
addEventListener('beforeunload', (e) => !leaving && !shell && (S?.phase === 'working' || S?.phase === 'asking') && e.preventDefault());

// The microphone's news, and `talk`, are for her window.
shell?.onEvent((m) => {
  if (m.type === 'leave') void leave();
  else if (m.type === 'keep') void keep(m.view); // the app's menu switched already
  else if (m.type === 'settings') void openAt('settings');
  else if (m.type === 'close-app' && !document.querySelector('dialog[open]') && wins.has(front)) void closeWin(front); // Cmd+W: as its Close button
});
connect();
void load();
