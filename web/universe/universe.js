// Kriya Universe's page (/universe, opened full screen by desktop/universewin.mjs, or as a page of the browser): small
// apps, one at a time over the whole window, and Kriya's window on top. The server (server/universe.ts) has the workers and the requests; it
// calls the apps through this page: every call has an id, goes to the app's frame and its answer back over the socket.
// The rules (where the screen goes, what Kriya's window says) are universelib.js; the listening, the start step and the
// window's look are Companion's (web/companion/).
//   - An app runs in a sandboxed frame of its own (frame.html) and reaches nothing but its `host`.
//   - The microphone starts muted, and is shut at its source by Mute, lock, sleep, a meeting or dictation, and leaving.
import { cueSettings } from '../cue.js';
import { hydrateIcons, icon } from '../icons.js';
import { panelFetch, panelQuery, tokenKnown, trusted } from '../panelauth.js';
import { countdown, effortFor, effortLabel, meaning, startFrom } from '../companion/companionlib.js';
import { wirePicks } from '../companion/startstep.js';
import { SANDBOX } from '../canvasframe.js';
import { handsFree, recalibrateHandsFree } from '../voice.js';
import { makeDesk } from './desk.js';
import { makeDesktop } from './desktop.js';
import { makePhone } from './phone.js';
import { appIcon, glyph, iconHtml, toolIcon } from './icons.js';
import { clockText, dayText } from './widgets.js';
import { DOCK, elsewhere, follows, needs, nextApp, resultKey, small as smallView, standAt, undoView, view } from './universelib.js';

const $ = (id) => document.getElementById(id);
const text = ($el, t) => $el.textContent !== t && ($el.textContent = t);
const shell = window.kriyaUniverse ?? null; // the desktop app around it; none in a browser
const PAGE = crypto.randomUUID();
const calm = matchMedia('(prefers-reduced-motion: reduce)');
cueSettings.on = false;
hydrateIcons();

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

const L = {
  step: 'loading', why: '', options: null, start: null, left: 0,
  mic: 'off', micLabel: '', muted: was.muted !== false, hold: null, other: false, away: null,
  heard: '', live: '', gotIt: false, note: '', closing: false, lost: false, soundSettings: false,
  front: null, nameOf: (id) => apps.get(id)?.name ?? id,
};
let S = null; // the server's state
let count = null;
let askAt = 0;
let askShown = null;
let changedAt = 0;
let leaving = false;

// ---------------------------------------------------------------- the server

async function api(path, body) {
  const r = await panelFetch(`/api/universe/${path}`, { method: body ? 'POST' : 'GET', cache: 'no-store', keepalive: !!body, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Kriya answered ${r.status}`), { status: r.status, code: j.code });
  if (j.state) take(j.state);
  return j;
}
const ask = (path, body = {}) => api(path, body).catch((e) => (note(e.status ? e.message : 'Kriya didn’t answer. Try again.'), null));

function take(st) {
  if (S && st.boot === S.boot && st.rev < S.rev) return;
  const before = S;
  S = st;
  if (S.ask?.id !== before?.ask?.id) L.note = ''; // it was about the question before
  if (L.step === 'session' && !S.started) return void again(); // Kriya was restarted
  if (S.job?.id !== before?.job?.id) (kAt = null), (sawLast = false);
  if (S.phase === 'working' && before?.phase !== 'working') sawLast = false;
  L.heard = S.heard ?? L.heard;
  drawApps();
  paint();
  D.news(S);
}

let sock = null;
let tries = 0;
const tellServer = (m) => sock?.readyState === 1 && sock.send(JSON.stringify(m));
function connect() {
  const q = panelQuery();
  sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/universe/ws?page=${PAGE}${q ? `&${q}` : ''}`);
  sock.onopen = () => {
    tries = 0;
    L.lost = false;
    tellView(true);
    paint();
  };
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') take(m);
    else if (m.type === 'call') void called(m);
    else if (m.type === 'show') show(m.app, m.tab);
    else if (m.type === 'moved') moved();
  };
  sock.onclose = (e) => {
    if (leaving || e.code === 4409) return;
    if (e.code === 4403) return void (shell ? shell.call('close') : (location.href = '/')); // switched off in Settings
    L.lost = true;
    paint();
    void renew();
    setTimeout(connect, Math.min(10_000, 500 * 2 ** tries++));
  };
}
/** A restart of Kriya takes this page's sign-in with it (server/panelauth.ts): it loads again. */
async function renew() {
  if ((await tokenKnown()) !== false || Date.now() - (was.renewed ?? 0) < 20_000) return;
  remember({ renewed: Date.now(), again: open() });
  leaving = true;
  location.reload();
}
/** Another window has the desk now. */
function moved() {
  leaving = true;
  ear.set('closing', true);
  $('gone').hidden = false;
  $('gone-here').focus();
}
$('gone-here').onclick = () => location.reload();

// ---------------------------------------------------------------- the apps: each in a frame of its own

const apps = new Map(); // id → app.json, in the order of the bar
const wins = new Map(); // id → { el, app, on, inst, redo, file, ready, call(), tell() } or a panel { el, on, panel }
let front = null;
let recent = [];
let kAt = null; // where Kriya was last seen working, in this request
let sawLast = false; // the person was at the place of the last change since
let room = { left: 0, right: 0, bottom: 0, over: null }; // of an app's own area: a window ends above the bar of apps
const PANELS = { canvas: () => import('./panels/canvas.js'), workers: () => import('./panels/workers.js') }; // these two take the page's older object; every other panel gets `desk`
let away = null; // the app that Show desktop put away: once more brings it back
// What every part gets (desk.js).
const D = makeDesk({
  apps: () => [...apps.values()].filter((a) => a.status !== 'coming').map((a) => ({ id: a.id, name: a.name, icon: a.icon, kind: a.kind, front: front === a.id, open: !!wins.get(a.id)?.on, working: busy(a.id) })),
  open: (id, { path, tab } = {}) => openAt(id, path, tab),
  close: (id) => closeWin(id),
  desktop: (on) => showDesktop(on),
  front: () => (front ? { id: front, name: L.nameOf(front), title: wins.get(front)?.file ?? '', selection: S?.selection?.app === front ? { ...S.selection, ...rectOf(wins.get(front)) } : null } : null),
  say: (text) => send(text, 'typed'),
});
const { desk } = D;
// Kriya's window of the OS view (kriya/window.js). Is its file there, then this page's own window (all of it from
// #float: its start step, its listening, its key) is neither loaded nor active.
const first = await desk.api('/api/os/desk/state').catch(() => null);
const BRAIN = !!first?.parts.kriya;
let kWin = null;
/** Where the cell or line the person is in stands on the page, when the app told it (`caret`: in its own px). */
function rectOf(w) {
  if (!w?.cell) return {};
  const b = w.body.getBoundingClientRect();
  return { rect: { ...w.cell, x: Math.round(b.left + w.cell.x), y: Math.round(b.top + w.cell.y) } };
}
const open = () => [...apps.keys()].filter((id) => wins.get(id)?.on);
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
  el.innerHTML = `<header class="win-top"><button type="button" class="p-home ph-only" data-win="home">${icon('chevron-left').outerHTML}Home</button>${iconHtml(app.icon)}<b class="win-name"></b><span class="busy-tag">Kriya is working here</span><span class="sp"></span><button type="button" class="icon-btn ph-only" data-apps><span class="n-apps"></span></button><button type="button" class="icon-btn" data-win="aside" title="Show desktop" aria-label="Show desktop">${glyph('desktop')}</button><button type="button" class="icon-btn" data-win="close" title="Close">${glyph('x')}</button></header><div class="win-body"></div>`;
  for (const k of ['aside', 'home']) el.querySelector(`[data-win="${k}"]`).onclick = () => showDesktop(true);
  const shut = el.querySelector('[data-win="close"]');
  shut.setAttribute('aria-label', `Close ${app.name}`);
  shut.onclick = () => void closeWin(id);
  w = { el, body: el.lastElementChild, app, on: false, file: '', redo: false, inst: '' };
  wins.set(id, w);
  $('wins').append(el);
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
  if (!Object.hasOwn(PANELS, w.app.id)) {
    const { mount } = await import(`./panels/${w.app.panel ?? w.app.id}.js`);
    const p = await mount(w.body, desk, { path: w.first?.path, tab: w.first?.tab ?? w.app.tab });
    w.panel = { shown: (on) => p.shown(on), go: (to) => p.go(to), tab: (tab) => (p.go({ tab }), true), focus: () => (w.body.querySelector('[autofocus], button, input, a[href], [tabindex="0"]') ?? dockBtn(w.app.id))?.focus(), close: () => p.close() };
    w.file = p.title?.() ?? '';
    w.panel.shown(front === w.app.id);
    return;
  }
  const m = await PANELS[w.app.id]();
  w.panel = await m.mount(w.body, { api: panelFetch, front: () => front === w.app.id && !document.hidden, title: (t) => ((w.file = t), drawDock()), nameOf: L.nameOf });
  if (front === w.app.id) w.panel.shown(true);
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
  const there = new Promise((ok, no) => {
    const give = (e) => {
      if (e.source !== el.contentWindow || e.data?.universe !== 'hello') return;
      removeEventListener('message', give);
      const styles = [...document.querySelectorAll('#tokens, link[rel="stylesheet"][href*="font"]')].map((l) => l.getAttribute('href')).filter((h) => h.startsWith('/'));
      el.contentWindow.postMessage({ universe: 'init', app: { id: w.app.id, name: w.app.name }, module: w.app.module, styles, ...theme(), room }, '*', [port2]);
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
      if (m.t === 'event') return appEvent(w, m.type, m.data);
      if (m.t === 'files') return void appFiles(w, port, m);
      if (m.t === 'key') return void keys({ code: m.code, shiftKey: m.shift, up: m.up });
    };
  });
  w.body.append(el);
  const r = await made;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  await there;
  w.tell({ t: 'shown', on: front === w.app.id });
}
function appEvent(w, type, data) {
  if (type === 'title') (w.file = String(data?.name ?? '').slice(0, 200)), drawDock(), tellView();
  else if (type === 'caret') (w.cell = cellOf(data)), front === w.app.id && (place(), D.news());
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
    if (op === 'read' || op === 'first') {
      const bytes = await r.arrayBuffer();
      port.postMessage({ t: 'file', id, ok: true, result: { ...meta, bytes } }, [bytes]);
    } else port.postMessage({ t: 'file', id, ok: true, result: { ...(await r.json().catch(() => ({}))), ...meta } });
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
    go(app, S?.job?.lead == null || S.job.lead === app);
    const w = win(app);
    await w.ready;
    tellView(true);
    return { inst: w.inst, redo: w.redo };
  }
  const w = wins.get(app);
  if (!w?.on || !w.call) throw Object.assign(new Error('The app is not open.'), { code: 'not_open' });
  await w.ready;
  return w.call(id, method, args);
}

/** What the server has to know of the page, when it changed. */
let told = '';
function tellView(always) {
  const on = open().filter((id) => !apps.get(id).tool); // an installed tool is no app that Kriya works in
  const m = {
    type: 'view', front: front && apps.get(front).tool ? null : front, open: on, files: Object.fromEntries(on.map((id) => [id, wins.get(id).file]).filter(([, f]) => f)),
    redo: on.filter((id) => wins.get(id).redo), inst: Object.fromEntries(on.map((id) => [id, wins.get(id).inst ?? ''])),
  };
  const k = JSON.stringify(m);
  if (k === told && !always) return;
  told = k;
  tellServer(m);
  D.news();
}

// ---------------------------------------------------------------- one app at a time

const handsIn = () => front !== null && !!wins.get(front)?.body.contains(document.activeElement);
/** The first time an app grows out of its icon; between open apps the screen slides sideways. */
function swap(from, id, first, still) {
  for (const [k, w] of wins) {
    w.el.getAnimations().forEach((a) => a.cancel());
    w.el.classList.toggle('off', k !== id);
    w.el.inert = k !== id;
    w.el.style.zIndex = '';
  }
  if (still || calm.matches || !id) return;
  const e = wins.get(id).el;
  const old = from && wins.get(from)?.on ? wins.get(from).el : null;
  const opt = { duration: 340, easing: 'cubic-bezier(.2, 0, 0, 1)' };
  if (old) old.classList.remove('off');
  let a;
  if (first || !old) {
    const b = ((desk.phone && $('icons').querySelector(`[data-id="${id}"]`)) || dockBtn(id)).getBoundingClientRect();
    const r = $('area').getBoundingClientRect();
    e.style.zIndex = 2;
    a = e.animate([{ transform: `translate(${b.left + b.width / 2 - r.left - r.width / 2}px, ${b.top + b.height / 2 - r.top - r.height / 2}px) scale(.05)`, opacity: 0.3 }, { transform: 'none', opacity: 1 }], opt);
  } else {
    const order = [...apps.keys()];
    const d = order.indexOf(id) > order.indexOf(from) ? 100 : -100;
    a = e.animate([{ transform: `translateX(${d}%)` }, { transform: 'none' }], opt);
    old.animate([{ transform: 'none' }, { transform: `translateX(${-d}%)` }], opt);
  }
  a.onfinish = () => {
    if (old && front === id) old.classList.add('off');
  };
}
function setFront(id, first, still) {
  const from = front;
  if (from === id) return;
  front = L.front = id;
  if (id) (recent = [id, ...recent.filter((x) => x !== id)]), phone.mark();
  place();
  drawDock(); // first, so that the icon the app grows from is there
  swap(from, id, first, still);
  for (const k of [from, id]) {
    const w = k && wins.get(k);
    if (w) w.panel ? w.panel.shown(k === id) : w.tell?.({ t: 'shown', on: k === id });
  }
}
/** Bring an app to the screen, because the person wants it there. */
function show(id, tab, { focus = true } = {}) {
  const app = apps.get(id);
  if (!app || app.status === 'coming') return;
  const w = win(id);
  const first = !w.on;
  w.on = true;
  setFront(id, first);
  if (S?.job?.sent.at(-1)?.app === id) sawLast = true;
  if (tab) void w.ready.then(() => w.panel && !w.panel.tab(tab) && note(`I can’t find “${tab}” in ${app.name}.`)).catch(() => {});
  if (focus) void focusApp(id);
  drawDock();
  tellView();
  paint();
}
/** desk.openApp: an app or a panel, at a file or a tab. */
async function openAt(id, path, tab) {
  if (id === 'tool') return apps.has(`tool:${tab}`) ? openAt(`tool:${tab}`, path) : false; // each tool has a window of its own
  if (!apps.has(id)) id = { whiteboard: 'canvas', workforce: 'workers' }[id] ?? id; // the panels these two take the place of
  const app = apps.get(id);
  if (!app || app.status === 'coming') return false;
  const w = win(id);
  const fresh = !w.panel;
  if (fresh) w.first = { path, tab }; // a panel that is only now being made starts there
  phone.go('desk');
  show(id, app.kind === 'panel' && !Object.hasOwn(PANELS, id) ? null : tab);
  try {
    await w.ready;
    if (w.panel?.go && !fresh && (path || tab)) w.panel.go({ path, tab });
    else if (w.call && path) await w.call(crypto.randomUUID(), 'open', { path });
    return true;
  } catch (e) {
    note(e.message);
    return false;
  }
}
/** Everything off the screen, and back to the same place. Nothing is closed. */
function showDesktop(on = front !== null) {
  if (on) {
    if (!front) return;
    away = front;
    setFront(null);
    dockBtn(away)?.focus();
  } else {
    if (front) return;
    const to = wins.get(away)?.on ? away : recent.find((id) => wins.get(id)?.on);
    if (to) return show(to);
  }
  tellView();
  paint();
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
    const to = follows({ front, kAt, hands: handsIn() }, id);
    kAt = id;
    if (to) return show(id, null, { focus: false });
  }
  if (!w.on) {
    w.on = true;
    drawDock();
    tellView();
  }
}
/** Its frame goes too: the next time it starts anew (its file is saved). */
function drop(id) {
  const w = wins.get(id);
  if (!w) return;
  wins.delete(id);
  w.panel?.close();
  w.el.remove();
}
async function closeWin(id) {
  const w = wins.get(id);
  if (!w?.on) return;
  if (busy(id)) return note(`Kriya is working in ${w.app.name}. Stop the work first.`);
  w.on = false;
  recent = recent.filter((x) => x !== id && wins.get(x)?.on);
  if (front === id) {
    const to = recent[0] ?? null;
    setFront(to, false, true);
    if (to) void focusApp(to);
    else (dockBtn(id) ?? dockBtn('desk')).focus();
  }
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
const busy = (id) => S?.phase !== undefined && ['working', 'asking'].includes(S.phase) && !!S.job?.parts.some((p) => p.app === id && (p.s === 'working' || p.s === 'starting'));
const dockBtn = (id) => $('dock').querySelector(`[data-id="${id}"]`);
// In the bar: Kriya's own apps, Web Browser and Music, then what else is open, and Show desktop.
const inDock = (a) => !a.tool || a.icon === 'browser' || a.icon === 'music';
let dockKey = '';
let waiting = 0; // workers that wait for the person
const crewApp = () => ['workforce', 'workers'].find((id) => apps.has(id));
function buildDock() {
  const usable = [...apps.values()].filter((a) => a.status !== 'coming');
  const list = [...usable.filter(inDock), null, ...usable.filter((a) => !inDock(a) && wins.get(a.id)?.on), { id: 'desk' }];
  const key = JSON.stringify(list.map((a) => a?.id));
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
  const back = !front && wins.get(away)?.on ? L.nameOf(away) : '';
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
    b.classList.toggle('busy', busy(id));
    const n = id === crewApp() ? waiting : 0;
    let mark = b.querySelector('.n');
    if (n && !mark) b.append((mark = Object.assign(document.createElement('span'), { className: 'n' })));
    if (mark) (mark.hidden = !n), text(mark, `${n}`);
    b.setAttribute('aria-label', `${L.nameOf(id)}${n ? `, ${n} waiting for you` : ''}${front === id ? ', on the screen' : on ? ', open' : ''}${busy(id) ? ', Kriya is working here' : ''}`);
  }
  $('area').classList.toggle('apps', !!front);
  guard();
  phone.draw();
  const title = (w) => (w.file && w.file !== w.app.name ? `${w.app.name}: ${w.file}` : w.app.name);
  for (const w of wins.values()) text(w.el.querySelector('.win-name'), title(w));
  text($('s-front'), front ? title(wins.get(front)) : 'Desktop');
}
/** What isn't seen isn't reached by the keyboard or a screen reader either. */
function guard() {
  const onDesk = phone.onDesk;
  $('home').inert = !!front || !onDesk;
  $('wins').inert = $('dock').inert = !onDesk;
  $('float').inert = $('conv').inert = desk.phone && onDesk;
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
/** Every installed tool with an app is an app here too: it opens in the panel "tool", once that is there. */
function setTools({ parts, tools }) {
  const now = parts.tool ? tools : [];
  for (const [id, a] of apps) {
    if (!a.tool || now.some((t) => t.slug === a.tab)) continue;
    if (wins.get(id)?.on) void closeWin(id);
    apps.delete(id);
  }
  for (const t of now) apps.set(`tool:${t.slug}`, { id: `tool:${t.slug}`, name: t.name, about: t.about, icon: toolIcon(t.slug, t.name), kind: 'panel', status: 'ready', tool: true, panel: 'tool', tab: t.slug });
  drawDock();
  D.news();
}
/** The desktop's own state. */
async function setUpDesktop() {
  const st = first ?? (await desk.api('/api/os/desk/state'));
  setTools(st);
  if (BRAIN) await brain();
  await desktop.begin(st);
  $('focus').setAttribute('aria-pressed', String(desktop.quiet));
}

/** Kriya's window of the OS view, once its file is there, takes the place of the one in this page. */
async function brain() {
  const WINDOW = './kriya/window.js'; // asked for only when the server says it is there
  const m = await import(WINDOW);
  $('float').hidden = true;
  $('kriya').hidden = $('conv').hidden = false;
  kWin = m.mountKriya($('kriya'), desk);
  phone.brain(m);
  if (S) D.news(S); // the state that came before it was there
  // What it covers of an app, told to the app in the app's own px.
  const over = (r) => {
    const b = front && wins.get(front)?.body.getBoundingClientRect();
    room = { ...room, over: r.over && b ? { ...r.over, x: Math.round(r.over.x - b.left), y: Math.round(r.over.y - b.top) } : null };
    for (const w of wins.values()) w.tell && void w.ready.then(() => w.tell({ t: 'look', room })).catch(() => {});
  };
  desk.on('room', over);
  desk.on('front', () => over(desk.room));
}

// ---------------------------------------------------------------- the start step (as Companion's)

async function load() {
  L.step = 'loading';
  L.why = '';
  paint();
  try {
    for (;;) {
      L.options = await api('options');
      if (!apps.size) {
        for (const a of L.options.apps) apps.set(a.id, a);
        drawDock();
        await setUpDesktop().catch((e) => (console.error(e), desk.toast('The desktop did not load all of its parts. Open this page again.')));
        for (const id of was.again ?? []) if (apps.has(id)) show(id, null, { focus: false });
        remember({ again: null });
      }
      if (BRAIN) return; // starting is up to Kriya's window
      if (!L.options.checking || L.options.models.length) break;
      L.why = 'Kriya is still starting…';
      paint();
      await new Promise((r) => setTimeout(r, 2000));
    }
  } catch (e) {
    L.step = 'failed';
    L.why = e.message;
    return paint();
  }
  L.start = startFrom(L.options);
  L.step = 'start';
  if ((was.started || L.options.started) && L.start.mode === 'soon') return begin();
  if (L.start.mode === 'soon') count = countdown({ tick: (n) => ((L.left = n), paint()), go: begin });
  paint();
}
function holdStart() {
  if (!count?.running()) return;
  count.stop();
  L.start.mode = 'hold';
  paint();
}
async function begin() {
  count?.stop();
  const { model, effort } = L.start;
  L.step = 'loading';
  L.why = 'Starting…';
  paint();
  try {
    await api('start', { model, effort });
  } catch (e) {
    if (e.code !== 'model_gone' && e.code !== 'not_ready') {
      L.step = 'failed';
      L.why = e.message;
      return paint();
    }
    L.options = await api('options').catch(() => L.options);
    const kept = L.options.models.find((m) => m.id === model);
    L.start = kept ? { mode: 'hold', model, effort: effortFor(kept, effort), why: e.message } : { ...startFrom({ ...L.options, last: { model, effort, available: false, why: e.message } }) };
    L.step = 'start';
    return paint();
  }
  remember({ started: true });
  L.step = 'session';
  ear.set('start', false);
  paint();
  if (document.activeElement === document.body && !desk.phone) $('ask-in').focus(); // on a phone the keyboard would jump up
}
async function again() {
  ear.set('start', true);
  remember({ started: false });
  await load();
  holdStart();
}

// ---------------------------------------------------------------- talking and typing to Kriya

// It never talks back: what Kriya has to say is short text in its window.
const QUIET = { ear: { listening: false, set() {}, retry() {} }, silence: { reset() {} }, oneListener() {}, began: () => 0 };
const { UNCLEAR, wireListening } = BRAIN ? { wireListening: () => QUIET } : await import('../companion/listening.js');
const { ear, silence, oneListener, began } = wireListening(L, { paint: () => paint(), note: (t) => note(t), sentence: (t) => sentence(t), label: document.body.dataset.name, kind: 'companion', meter: $('meter') });
const { drawStart, modelLabel } = wirePicks(L, { holdStart, paint: () => paint() });

async function sentence(said) {
  if (!ear.listening) return '';
  const m = meaning(said, { ask: S?.ask, askAt: S?.ask?.id === askShown ? askAt : Infinity, began: began(), phase: S?.phase, waiting: [] });
  if (m.do === 'note') return note(m.text || UNCLEAR), '';
  L.heard = said;
  L.note = '';
  if (m.do === 'stop') void stopWork();
  else if (m.do === 'answer') void ask('answer', { id: m.id, yes: m.yes, via: 'voice', said });
  else void send(said, 'voice');
  paint();
  return '';
}
/** Sent once, however often it has to be tried: the server counts an id once. */
async function send(said, via) {
  L.note = '';
  const id = crypto.randomUUID();
  for (let i = 0; i < 4; i++) {
    try {
      const r = await api('say', { text: said, id, via });
      L.heard = said;
      if (r.act) act(r.act);
      else if (r.how === 'small' && r.done !== undefined && S.phase !== 'note') note(r.title);
      else if (r.how === 'small' && r.stopped === false) note('Nothing was running.');
      paint();
      return r;
    } catch (e) {
      if (e.status) return void note(e.message);
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
  }
  note('That did not reach Kriya. Try again.');
}
/** A small thing that is only about the screen. */
function act(a) {
  if (a.do === 'open') show(a.app, a.tab, { focus: false });
  else if (a.do === 'next') step(a.by);
  else if (a.do === 'close' && (a.app ?? front)) void closeWin(a.app ?? front);
}
async function stopWork() {
  L.note = '';
  const r = await ask('stop');
  if (r && !r.stopped) note('Nothing was running.');
}
/** One line under the microphone's state. It is told nowhere else, so it stays until the next request, button or question. */
function note(t) {
  if (BRAIN) return void (t && desk.toast(t));
  L.note = t;
  paint();
}
$('ask').onsubmit = (e) => {
  e.preventDefault();
  const said = $('ask-in').value.trim();
  if (!said) return;
  $('ask-in').value = '';
  void send(said, 'typed').then((r) => {
    if (!r && !$('ask-in').value) $('ask-in').value = said; // refused: the words are not lost
  });
};

const DO = {
  start: begin,
  wait: holdStart,
  reload: load,
  again,
  retry: () => (L.mic === 'silent' && handsFree() ? (silence.reset(), (L.mic = 'calibrating'), recalibrateHandsFree(), paint()) : void ear.retry()),
  sound: () => shell?.call('sound-settings'),
  yes: () => decide(true),
  no: () => decide(false),
  undo: () => ask('undo'),
  redo: () => ask('redo'),
  'go-on': () => ask('go-on'),
  'cut-go': () => ask('cut', { again: true }),
  'cut-leave': () => ask('cut', {}),
};
const decide = (yes) => S.ask && ask('answer', { id: S.ask.id, yes, via: 'click' });
$('undo').onclick = () => void ask('undo');

// ---------------------------------------------------------------- Kriya's window

let actsKey = '';
let earKey = '';
/** Buttons are made anew only when they change, so the focus and a press under way stay. */
function drawActs($el, acts, key, context) {
  const k = JSON.stringify([acts, context]);
  if (k === key) return key;
  const had = $el.contains(document.activeElement);
  $el.replaceChildren(...acts.map(([id, label, look]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${look}`;
    b.dataset.do = id;
    b.textContent = label;
    // A button that has only just come under the pointer was not what the person meant to press.
    b.onclick = (e) => {
      if (!trusted(e) || (e.detail > 0 && performance.now() - changedAt < 400)) return;
      L.note = '';
      void DO[id]();
    };
    return b;
  }));
  changedAt = performance.now();
  if (had) requestAnimationFrame(refocus);
  return k;
}
function setIcon($el, name, make = icon) {
  if ($el.dataset.is === (name ?? '')) return;
  $el.dataset.is = name ?? '';
  $el.classList.toggle('spin', name === 'spin');
  $el.replaceChildren(...(name && name !== 'spin' ? [make(name)] : []));
}
/** A list drawn again only when it changed. */
function drawList($el, items, make) {
  const k = JSON.stringify(items ?? []);
  $el.hidden = !items?.length;
  if ($el.dataset.k === k) return;
  $el.dataset.k = k;
  $el.replaceChildren(...(items ?? []).map((x) => {
    const li = document.createElement('li');
    li.append(...make(x));
    return li;
  }));
}
const small = (label, name, f) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn small';
  b.textContent = label;
  b.setAttribute('aria-label', name);
  b.onclick = f;
  return b;
};
/** One line for each app's worker. The same line stays the same element while its words change. */
const rows = new Map();
function drawRows(list) {
  $('many').hidden = !list;
  for (const [id, r] of rows) if (!list?.some((x) => x.app === id)) r.li.remove(), rows.delete(id);
  for (const x of list ?? []) {
    let r = rows.get(x.app);
    if (!r) {
      const li = document.createElement('li');
      const i = document.createElement('span');
      i.className = 'work-ico';
      i.setAttribute('aria-hidden', 'true');
      const d = document.createElement('div');
      const n = document.createElement('strong');
      n.textContent = x.name;
      const t = document.createElement('span');
      d.append(n, t);
      const b = small('Show me', `Show me ${x.name}`, () => (phone.go('desk'), show(x.app, null, { focus: false }), $('ask-in').focus()));
      li.append(i, d, b);
      rows.set(x.app, (r = { li, i, t, b }));
    }
    $('many').append(r.li);
    setIcon(r.i, x.icon);
    text(r.t, x.text);
    if (document.activeElement === r.b && !x.show) $('ask-in').focus();
    r.b.hidden = !x.show;
  }
}

let spoken = '';
let alerted = '';
function tell(v) {
  const w = v.work ?? {};
  const st = v.start;
  const line = [w.title, w.sub, w.rows?.map((x) => `${x.name}: ${x.text}`).join(', '), st && `${st.line.replace(/ \d$/, ' by itself in 3 seconds')}. ${modelLabel()}, effort ${effortLabel(st.effort)}`, L.note].filter(Boolean).join('. ');
  const urgent = !!w.alert;
  if (line === (urgent ? alerted : spoken)) return;
  if (urgent) alerted = line;
  else spoken = line;
  $(urgent ? 'alert' : 'say').textContent = line;
  $(urgent ? 'say' : 'alert').textContent = '';
}

function drawUndo() {
  const u = undoView(S);
  text($('undo-lbl'), u.label);
  $('undo').title = u.on ? u.label : '';
  if (document.activeElement === $('undo') && !u.on) BRAIN ? kWin?.focusInput() : $('ask-in').focus();
  $('undo').disabled = !u.on;
}
function paint() {
  drawUndo();
  if (BRAIN) return;
  const v = view(S, L);
  const w = v.work;
  $('cmp').dataset.ear = v.ear;
  setIcon($('ear-ico'), v.icon);
  text($('ear-title'), v.title);
  text($('heard'), v.heard);
  const hidMute = document.activeElement === $('b-mute') && !v.mute;
  $('b-mute').hidden = !v.mute;
  $('b-mute').toggleAttribute('data-on', L.muted);
  setIcon($('mute-ico'), L.muted ? 'mic' : 'mic-off');
  text($('mute-lbl'), L.muted ? 'Unmute mic' : 'Mute mic');
  earKey = drawActs($('ear-acts'), v.acts ?? [], earKey, '');
  $('ask').hidden = !v.ask;

  const n = Object.values(S?.workers ?? {}).filter((x) => x === 'working').length;
  $('crew').hidden = !n;
  text($('crew'), n === 1 ? '1 worker' : `${n} workers`);
  const at = elsewhere(S, front, sawLast);
  if (document.activeElement === $('away-go') && !at) $('ask-in').focus();
  $('away').hidden = !at;
  if (at) text($('away-txt'), `The last change is in ${L.nameOf(at)}`);
  $('held').hidden = !S?.selection || L.step !== 'session';
  if (S?.selection) text($('held-txt'), `Selected in ${L.nameOf(S.selection.app)}: ${S.selection.label}`);

  $('work').hidden = !w;
  $('work').toggleAttribute('data-asks', !!w?.asks); // no sound tells of a question: its box has to be noticed
  $('start').hidden = !v.start;
  if (w) {
    setIcon($('work-ico'), w.icon);
    $('work-ico').hidden = !w.icon;
    text($('work-title'), w.title ?? '');
    text($('work-sub'), w.sub ?? '');
    $('work-row').hidden = !w.title;
    const stopping = document.activeElement === $('b-stop') && !w.stop;
    $('b-stop').hidden = !w.stop;
    if (stopping) requestAnimationFrame(refocus);
    drawList($('warn'), w.warnings, (t) => [t]);
    drawList($('next'), w.next, (x) => {
      const t = document.createElement('span');
      t.textContent = x.text;
      const b = small('Remove', `Remove: ${x.text}`, () => void ask('remove', { id: x.id }).then(() => document.activeElement === document.body && refocus()));
      b.className = 'link';
      return [t, b];
    });
    actsKey = drawActs($('acts'), w.acts ?? [], actsKey, S?.ask?.id ?? '');
    text($('fine'), w.fine ?? '');
    $('fine').hidden = !w.fine;
    $('sent').hidden = !w.sent;
    if (w.sent) text($('sent-sum'), `What Kriya did: ${w.sent.length} ${w.sent.length === 1 ? 'step' : 'steps'}`);
    drawList($('sent-list'), w.sent, (x) => [`${x.app}: ${x.label}`]);
  } else actsKey = drawActs($('acts'), [], actsKey, '');
  drawRows(w?.rows);
  if (v.start) drawStart(v.start);
  if (hidMute) requestAnimationFrame(refocus);
  if ((S?.ask?.id ?? null) !== askShown) {
    askShown = S?.ask?.id ?? null;
    askAt = performance.now();
  }
  drawSmall(v);
  drawPhone(w);
  tell(v);
  place();
}
/** The talk button, and the line above the tabs: only a question, work under way or a note stands there. */
function drawPhone(w) {
  if (!desk.phone) return;
  const live = L.step === 'session';
  phone.talk(L.muted, live);
  const kriya = (label) => [label, () => phone.go('kriya')];
  if (S?.phase === 'asking') phone.strip({ title: 'Kriya asks', text: w?.title, act: kriya('Answer') });
  else if (w?.stop) phone.strip({ title: 'Working', text: w.title, act: ['Stop', () => void stopWork()] });
  else if (L.step === 'start') phone.strip({ title: 'Kriya', text: 'Ready when you are.', act: kriya('Start') });
  else if (L.step === 'failed') phone.strip({ title: 'Kriya', text: 'Did not start.', act: kriya('See why') });
  else if (L.note) phone.strip({ title: 'Kriya', text: L.note });
  else phone.strip(null);
}
/** The keyboard comes to Kriya: to what is asked, else to the line to type in; small, to its button. */
function refocus() {
  if (isSmall) return void $('b-open').focus();
  const first = [...$('acts').children, ...(S?.phase === 'asking' ? [] : [$('ask-in')]), $('b-mute')].find((b) => b.getClientRects().length);
  (S?.phase === 'asking' || $('ask').hidden ? first : $('ask-in'))?.focus();
}
/** Ctrl+Alt+K: to Kriya, opening its window; from inside the window, small again. */
function kriyaKey() {
  if (!isSmall && $('cmp').contains(document.activeElement)) return shrink(true);
  shrink(false);
  refocus();
}

$('away-go').onclick = () => {
  phone.go('desk');
  show(S.job.sent.at(-1).app, null, { focus: false });
  $('ask-in').focus();
};
$('b-stop').onclick = () => void stopWork();
$('b-mute').onclick = () => {
  L.muted = !L.muted;
  if (L.muted) (L.live = ''), (L.note = '');
  ear.set('muted', L.muted);
  remember({ muted: L.muted });
  paint();
};

// ---- its place. The window is a card on top of the app, which always has the whole desk. One click makes it a small round
// button; both stay where the person dragged them, also after the desk is opened again.
const PLACE = 'kriya-universe-window';
const FIRST = { small: false, open: { right: 16, top: 14 }, button: { right: 16, top: 14 } };
const IN_APP = { right: 26, top: 144 }; // where she stands first over an app: under its title and its own two rows of buttons
const atHome = (at) => at.right === FIRST.open.right && at.top === FIRST.open.top;
const kept = (() => {
  try {
    const p = JSON.parse(localStorage.getItem(PLACE)) ?? {};
    const spot = (x, d) => (Number.isFinite(x?.right) && Number.isFinite(x?.top) ? { right: x.right, top: x.top } : { ...d });
    return { small: p.small === true, open: spot(p.open, FIRST.open), button: spot(p.button, FIRST.button) };
  } catch {
    return structuredClone(FIRST);
  }
})();
const keep = () => {
  try {
    localStorage.setItem(PLACE, JSON.stringify(kept));
  } catch {}
};
const float = $('float');
let isSmall = null;
let waved = ''; // the question the person made the window small for
let seen = ''; // the result they have seen
let dragging = false;

function shrink(on) {
  waved = on ? needs(S, L) ?? '' : '';
  kept.small = on;
  keep();
  paint();
}
/** Small or open. Only a question that waits opens it by itself; answered, it is small again. */
function drawSmall(v) {
  const need = needs(S, L);
  const on = kept.small && !desk.phone && !(need && need !== waved);
  if (on !== isSmall) {
    const had = float.contains(document.activeElement);
    isSmall = on;
    $('cmp').hidden = on;
    $('mini').hidden = !on;
    float.classList.toggle('is-small', on);
    desktop.layout(); // the widgets take the room her window leaves
    changedAt = performance.now(); // what opened by itself under the pointer was not meant to be pressed
    place();
    if (had) refocus();
  }
  if (!on) seen = resultKey(v);
  const m = smallView(v, need, seen, L.note);
  $('mini').dataset.look = m.look;
  setIcon($('mini-ear'), L.step === 'session' ? v.icon : null);
  setIcon($('mini-say'), m.icon || null);
  $('mini-say').hidden = !m.icon;
  if ($('b-open').title !== m.label) ($('b-open').title = m.label), $('b-open').setAttribute('aria-label', `${m.label}. Open Kriya’s window`);
  if (document.activeElement === $('mini-stop') && !m.stop) $('b-open').focus();
  $('mini-stop').hidden = !m.stop;
}
$('b-small').onclick = () => (shrink(true), $('b-open').focus());
$('mini-stop').onclick = () => void stopWork();

const cellOf = (d) => (d && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(d[k])) ? { x: d.x, y: d.y, w: d.w, h: d.h } : null);
/** Put it where it belongs: where the person wants it, inside the desk, beside the cell they are in. */
function place() {
  const a = $('area');
  if (dragging || !a.clientWidth || isSmall === null || float.hidden) return;
  if (desk.phone) { // a tab of its own: it covers nothing
    float.removeAttribute('style');
    if (!room.over) return;
    room = { ...room, over: null };
    D.setRoom({ over: null });
    for (const w of wins.values()) w.tell && void w.ready.then(() => w.tell({ t: 'look', room })).catch(() => {});
    return;
  }
  const size = { w: float.offsetWidth, h: float.offsetHeight };
  // An app tells its cell from its own top left; the window it is in stands inside the desk.
  const body = front ? wins.get(front)?.body : null;
  const o = body ? body.getBoundingClientRect() : null;
  const d = a.getBoundingClientRect();
  const [ox, oy] = o ? [o.left - d.left, o.top - d.top] : [0, 0];
  const c = front ? wins.get(front)?.cell : null;
  const own = isSmall ? kept.button : kept.open;
  const p = standAt({ at: front && atHome(own) ? IN_APP : own, size, desk: { w: a.clientWidth, h: a.clientHeight }, cell: c && { ...c, x: c.x + ox, y: c.y + oy } });
  Object.assign(float.style, { left: `${p.x}px`, top: `${p.y}px`, right: 'auto' });
  float.classList.toggle('at-left', p.x < 120);
  const over = { x: Math.round(float.offsetLeft - ox), y: Math.round(float.offsetTop - oy), ...size };
  if (JSON.stringify(over) === JSON.stringify(room.over)) return;
  room = { ...room, over };
  D.setRoom({ over });
  for (const w of wins.values()) w.tell && void w.ready.then(() => w.tell({ t: 'look', room })).catch(() => {});
}
new ResizeObserver(place).observe($('area'));
new ResizeObserver(place).observe(float);
/** Drag by the title, or the small button itself; a press that did not move is a click. */
function draggable(t, moved) {
  t.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.target.closest('button') && e.target.closest('button') !== t) || desk.phone) return;
    const a = $('area');
    const r = float.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const from = [e.clientX, e.clientY];
    t.setPointerCapture(e.pointerId);
    a.classList.add('pulling'); // the apps' frames let the pointer pass, else it is lost over them
    t.onpointermove = (m) => {
      if (!dragging && Math.hypot(m.clientX - from[0], m.clientY - from[1]) < 5) return;
      dragging = true;
      t.classList.add('dragging');
      const d = a.getBoundingClientRect();
      const x = Math.max(0, Math.min(m.clientX - d.left - dx, a.clientWidth - float.offsetWidth));
      const y = Math.max(0, Math.min(m.clientY - d.top - dy, a.clientHeight - DOCK - float.offsetHeight));
      Object.assign(float.style, { left: `${x}px`, top: `${y}px`, right: 'auto' });
      kept[isSmall ? 'button' : 'open'] = { right: Math.round(a.clientWidth - float.offsetWidth - x), top: Math.round(y) };
    };
    t.onpointerup = t.onpointercancel = t.onlostpointercapture = () => {
      t.onpointermove = t.onpointerup = t.onpointercancel = t.onlostpointercapture = null;
      a.classList.remove('pulling');
      t.classList.remove('dragging');
      if (!dragging) return;
      dragging = false;
      moved?.();
      desktop.layout();
      keep();
      // Put on the cell by hand, it stays there until the person goes to another cell.
      const w = front && wins.get(front);
      if (w) w.cell = null;
      place();
    };
  });
}
draggable($('drag'));
let pulled = -1000;
draggable($('b-open'), () => (pulled = performance.now()));
$('b-open').onclick = (e) => {
  if (e.detail > 0 && performance.now() - pulled < 300) return;
  shrink(false);
  refocus();
};
const desktop = makeDesktop(desk, { stage: $('area'), wall: $('wall'), icons: $('icons'), widgets: $('widgets') }, { classic: () => back(), kriyaHome: () => (float.hidden ? desk.kriya.form === 'float' : !isSmall && atHome(kept.open)), more: () => phoneItems(), tools: () => void desk.api('/api/os/desk/state').then(setTools).catch(() => {}), waiting: (n) => ((waiting = n), drawDock()) });
/** What the top line has on a wide screen. */
const phoneItems = () => [
  { label: TSKit.isDark() ? 'Light look' : 'Dark look', icon: TSKit.isDark() ? 'sun' : 'moon', run: () => TSKit.setMode(TSKit.isDark() ? 'light' : 'dark') },
  ...(apps.has('settings') ? [{ label: 'Settings', icon: 'settings', run: () => void openAt('settings') }] : []),
  { label: 'Switch to Classic', icon: 'arrow-left', run: () => void back() },
];
const phone = makePhone(desk, {
  tab: was.tab,
  keep: (tab) => remember({ tab }),
  changed: () => (guard(), paint()),
  items: (where) => (where === 'desk' ? desktop.deskItems() : phoneItems()),
  longPress: (target, x, y) => desktop.menuFor(target, x, y),
  talk: () => (L.step === 'session' ? $('b-mute').click() : phone.go('kriya')),
  show: (id) => (phone.go('desk'), show(id)),
  openApps: () => open().map((id) => ({ id, name: L.nameOf(id), icon: apps.get(id).icon, file: wins.get(id).file, front: front === id })),
});
$('focus').onclick = () => {
  desktop.focus();
  $('focus').setAttribute('aria-pressed', String(desktop.quiet));
};
const tick = () => text($('s-time'), `${dayText()}  ${clockText()}`);
setInterval(tick, 1000);
tick();
addEventListener('ts-themechange', () => {
  for (const w of wins.values()) w.tell && void w.ready.then(() => w.tell({ t: 'look', ...theme() })).catch(() => {});
});

// H, J and K lie side by side: the desktop and back, the next app, Kriya. None is a key of a browser or of an app.
function keys(e) {
  if (e.up) return void (e.code === 'KeyK' && kWin?.talkKey?.(false));
  if (e.code === 'KeyH') showDesktop();
  else if (e.code === 'KeyJ') step(e.shiftKey ? -1 : 1);
  else if (e.code === 'KeyK') BRAIN ? kWin?.talkKey?.(true) : kriyaKey();
}
addEventListener('keydown', (e) => {
  if (!e.ctrlKey || !e.altKey || e.metaKey || !['KeyH', 'KeyJ', 'KeyK'].includes(e.code) || (BRAIN && e.code === 'KeyK')) return; // on the page itself her window hears it
  e.preventDefault();
  keys(e);
}, true);

// ---------------------------------------------------------------- back to Kriya

/** From a browser's page its apps go too, so running work is asked about. In the desktop app the window only hides. */
const toClassic = () => desk.api('/api/os/desk/view', { body: { view: 'classic' }, keepalive: true }).catch(() => {}); // Kriya opens in Classic from now on
async function back() {
  if (shell) return await toClassic(), void shell.call('back');
  if (S?.phase === 'working' || S?.phase === 'asking') return $('leaving').showModal();
  await leave();
}
async function leave() {
  leaving = true;
  ear.set('closing', true);
  const save = open().map((id) => wins.get(id)).filter((w) => w.call).map((w) => w.ready.then(() => w.call(crypto.randomUUID(), 'close', {})));
  await Promise.race([Promise.allSettled([api('leave', {}), ...save]), new Promise((r) => setTimeout(r, 3000))]);
  remember({ again: null });
  if (shell) return void (await shell.call('left')); // the shell shuts this window; the view stays as it was
  await toClassic(); // before the chat opens, which would come straight back here
  location.href = '/';
}
$('back').onclick = () => void back();
$('leave-stay').onclick = () => $('leaving').close();
$('leave-go').onclick = () => void leave();
addEventListener('beforeunload', (e) => !leaving && !shell && (S?.phase === 'working' || S?.phase === 'asking') && e.preventDefault());

function setAway(why) {
  L.away = why;
  ear.set('away', !!why);
  if (why) holdStart();
  paint();
}
if (shell) {
  shell.onEvent((m) => {
    if (BRAIN) return void (m.type === 'leave' && leave()); // the microphone's news are for her window (`talk` always is)
    if (m.type === 'hold') {
      L.hold = m.who;
      ear.set('hold', !!m.who);
      if (m.who) void shell.call('mic-closed');
    } else if (m.type === 'away') setAway(m.why);
    else if (m.type === 'shown') {
      ear.set('hidden', !m.on); // behind Kriya's own window it does not listen: that one does
    } else if (m.type === 'leave') void leave();
    paint();
  });
  const info = await shell.call('info');
  L.soundSettings = !!info.soundSettings;
  L.hold = info.hold;
  ear.set('hold', !!info.hold);
  if (info.away) setAway(info.away);
}
if (!shell) await oneListener(); // in the desktop app the shell keeps the windows apart, and this page stays loaded while hidden
ear.set('muted', L.muted);
paint();
connect();
void load();
