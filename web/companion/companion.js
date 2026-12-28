// COMPANION1 · Companion's window (/companion, opened by desktop/companionwin.mjs from the ⋯ menu or the tray). It hears
// what the user says (web/voice.js: the panel's own hands-free listener and speech-to-text), sends every sentence to the
// standing worker (server/companion.ts; its socket sends the whole state after every change) and shows what goes on.
// The rules (what a sentence means, when the microphone may be open, what each state looks like) are companionlib.js.
//   - the microphone is off until Start, and shut at its source by Mute, lock, sleep, a meeting or dictation, and closing;
//   - it never speaks: what it has to say is text here, until the next request. What another window of this Kriya says
//     aloud is never heard (hushListening);
//   - nothing that was said is kept here: a take that fails is dropped, not offered in the chat again.
import { cueSettings } from '../cue.js';
import { icon } from '../icons.js';
import { panelFetch, panelQuery, tokenKnown, trusted } from '../panelauth.js';
import { handsFree } from '../voice.js';
import '../shared/kriya-start.js';
import { isWorking, meaning, view } from './companionlib.js';
import { UNCLEAR, wireListening } from './listening.js';
import { createSetup } from './setup.js';

const $ = (id) => document.getElementById(id);
const $start = $('start');
const shell = window.kriyaCompanion ?? null; // the desktop app around it; none in a browser tab
cueSettings.on = false; // no beep at every sentence (this page only; the setting stays as it is)

const L = {
  step: 'loading', // loading | failed | start | session
  why: '',
  options: null,
  mic: 'off', // off | opening | calibrating | listening | refused | missing | failed | silent
  micLabel: '',
  muted: false,
  hold: null, // 'meeting' | 'dictation'
  other: false, // Companion is open, and listens, in another window of this browser
  away: null, // 'locked' | 'sleep'
  heard: '',
  live: '',
  gotIt: false,
  note: '',
  closing: false,
  desktop: null, // what working in the user's apps still needs (setup.js)
  accessSettings: false,
  lost: false,
  soundSettings: false,
};
let S = null; // the server's state
let askAt = 0; // when the question on screen was drawn, and which
let askShown = null;
let changedAt = 0; // when the lower box last changed its buttons

// ---------------------------------------------------------------- the server

async function api(path, body) {
  const r = await panelFetch(`/api/companion/${path}`, { method: body ? 'POST' : 'GET', cache: 'no-store', keepalive: !!body, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Kriya answered ${r.status}`), { status: r.status, code: j.code });
  if (j.state) take(j.state);
  return j;
}
/** A call whose refusal is told in the window. */
const ask = (path, body = {}) => api(path, body).catch((e) => (note(e.status ? e.message : 'Kriya didn’t answer. Try again.'), null));

function take(st) {
  if (S && st.boot === S.boot && st.rev < S.rev) return;
  const before = S;
  S = st;
  if (L.step === 'session') {
    if (S.phase === 'notready' && !S.sessionId) return void again(); // Kriya forgot this conversation
    if (S.ask?.id !== before?.ask?.id) L.note = ''; // it was about the question before
  }
  if (L.closing && !isWorking(S)) return void leave('finish'); // done while the question was up
  paint();
}

// A restart of Kriya takes this page's sign-in with it (server/panelauth.ts): the page loads again, and goes on where it
// was, muted if it was muted. Only for this window: gone with it.
const WAS = 'kriya-companion';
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
async function renew() {
  if ((await tokenKnown()) !== false || Date.now() - (was.renewed ?? 0) < 20_000) return;
  remember({ renewed: Date.now() });
  location.reload();
}

let sock = null;
let tries = 0;
function connect() {
  const q = panelQuery();
  sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/companion/ws${q ? `?${q}` : ''}`);
  sock.onopen = () => {
    tries = 0;
    L.lost = false;
    paint();
  };
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') take(m);
  };
  sock.onclose = (e) => {
    if (e.code === 4403) return void shell?.call('close'); // Companion was switched off in Settings
    L.lost = true;
    paint();
    void renew();
    setTimeout(connect, Math.min(10_000, 500 * 2 ** tries++));
  };
}

// ---------------------------------------------------------------- the start step

async function load({ wait = false } = {}) {
  L.step = 'loading';
  L.why = '';
  paint();
  try {
    for (;;) {
      L.options = await api('options');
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
  L.desktop = L.options.desktop ?? null;
  if (L.desktop?.state === 'downloading') void setup.follow();
  known = true;
  const { last } = L.options;
  if (was.started && last?.available && !wait) {
    // This page loaded again, in the middle of a session.
    L.why = 'Starting…';
    paint();
    try {
      return await begin({ model: last.model, effort: last.effort });
    } catch (e) {
      return showStart({ wait: true, why: e.message });
    }
  }
  showStart({ wait });
}

// The start screen itself is <kriya-start> (web/shared/kriya-start.js). Here an engine's models have ids like "claude/opus".
let known = false; // the options were read a moment ago
const engineOf = (model) => String(model).split('/')[0];
$start.source = {
  async engines() {
    if (!known) L.options = await api('options');
    known = false;
    const { models, engines, last } = L.options;
    const ready = [...new Set(models.map((m) => m.engine))].map((id) => {
      const mine = models.filter((m) => m.engine === id);
      return { id, label: mine[0].engineLabel, ready: true, models: mine.map((m) => ({ id: m.id, label: m.label })), efforts: mine[0].efforts };
    });
    const off = (engines ?? []).filter((e) => !e.ready).map((e) => ({ ...e, models: [] }));
    return { engines: [...ready, ...off], last: last && { engine: engineOf(last.model), model: last.model, effort: last.effort, label: last.label, auto: last.auto !== false, ...(last.available ? {} : { why: last.why }) } };
  },
  // Start keeps the choice; this is only “Start by itself next time”, changed without starting.
  save: async ({ auto }, { starting }) => void (starting || (await api('auto', { auto }))),
  start: begin,
};
function showStart(o) {
  L.step = 'start';
  paint();
  void $start.open(o);
}
/** The countdown ends for good: from now on it waits for Start. */
const holdStart = () => $start.hold();
/** Throws what the start screen then says. */
async function begin({ model, effort, auto }) {
  await api('start', { model, effort, ...(auto === undefined ? {} : { auto }) });
  remember({ started: true, model, effort });
  L.step = 'session';
  L.heard = S?.lastRequest && isWorking(S) ? S.lastRequest.text : '';
  ear.set('start', false);
  paint();
}
/** Back to the start step, waiting. */
async function again() {
  ear.set('start', true);
  remember({ started: false });
  await load({ wait: true });
}

// ---------------------------------------------------------------- listening (listening.js)

const { ear, silence, oneListener, recalibrate, began } = wireListening(L, { paint: () => paint(), note: (t) => note(t), sentence: (t) => sentence(t), label: 'Companion', kind: 'companion', meter: $('meter') });

let gotT = 0;
/** One sentence, written down. */
async function sentence(text) {
  if (!ear.listening) return ''; // muted, locked or closed meanwhile
  const m = meaning(text, { ask: S?.ask, askAt: S?.ask?.id === askShown ? askAt : Infinity, began: began(), phase: S?.phase, waiting: S?.waiting });
  if (m.do === 'note') return note(m.text || UNCLEAR), '';
  L.heard = text;
  L.note = '';
  if (m.do === 'stop') void stopWork();
  else if (m.do === 'carry-on') void ask('carry-on');
  else if (m.do === 'answer') void ask('answer', { id: m.id, yes: m.yes, via: 'voice', said: text });
  else {
    void send(text, 'voice');
    clearTimeout(gotT);
    gotT = setTimeout(paint, 1500);
  }
  paint();
  return '';
}
/** Sent once, however often it has to be tried: the server counts an id once. */
async function send(text, via) {
  const id = crypto.randomUUID();
  for (let i = 0; i < 4; i++) {
    try {
      return await api('say', { text, id, via });
    } catch (e) {
      if (e.status) return void note(e.message);
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
  }
  note('That did not reach Kriya. Say it again.');
}
async function stopWork() {
  L.note = '';
  const r = await ask('stop');
  if (r && !r.stopped) note('Nothing was running.');
}

/** One line under “Listening”. It is told nowhere else, so it stays until the next request, button or question. */
function note(text) {
  L.note = text;
  paint();
}

// ---------------------------------------------------------------- the desktop app around it

function setAway(why, was) {
  const before = L.away;
  L.away = why;
  ear.set('away', !!why);
  // Told now, and once more when it is over: before sleep the message may not get out in time.
  if (L.step === 'session' && (why || before)) void api('pause', { reason: why ?? was }).catch(() => {});
  if (why) holdStart();
  paint();
}
async function onShell(m) {
  if (m.type === 'hold') {
    L.hold = m.who;
    ear.set('hold', !!m.who);
    if (m.who) await shell.call('mic-closed');
  } else if (m.type === 'away') setAway(m.why, m.was);
  else if (m.type === 'close-asked') askClose();
  else if (m.type === 'keyboard') focusFirst();
  paint();
}
/** The keyboard came in: to the button that matters now. */
function focusFirst() {
  if ($('cmp').contains(document.activeElement)) return;
  if (L.step === 'start') return $start.focus();
  const first = [...$('acts').children, $('b-stop'), $('b-mute'), $('b-open')].find((b) => b.getClientRects().length);
  first?.focus();
}

/** The microphone goes off at once; work that is running is asked about. */
function askClose() {
  if (L.closing) return;
  ear.set('closing', true);
  holdStart();
  if (L.step !== 'session' || !isWorking(S)) return void leave('finish');
  L.closing = true;
  void shell?.call('closing');
  paint();
}
async function leave(work, to = 'close') {
  ear.set('closing', true);
  if (L.step === 'session') await Promise.race([api('close', { work }).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
  if (shell) await shell.call(to);
  else location.href = '/';
}

// Kriya must click where this window stands: it moves away for that step (state.aside: a place on the screen, or null).
let asideFor = '';
function stepAside() {
  const key = JSON.stringify(S?.aside ?? null);
  if (key === asideFor || (key === 'null' && !asideFor)) return;
  asideFor = key;
  void shell?.call('aside', S.aside ?? null);
}

const setup = createSetup({
  async call(path, body) {
    const r = await panelFetch(`/api/one/${path}`, { method: body ? 'POST' : 'GET', cache: 'no-store', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `Kriya answered ${r.status}`), { status: r.status });
    return j;
  },
  changed: (d) => ((L.desktop = d), paint()),
  done: () => note('Ready. I can use your apps now.'),
});
const DO = {
  reload: () => load(),
  again,
  retry: () => (L.mic === 'silent' && recalibrate() ? paint() : void ear.retry()),
  sound: () => shell?.call('sound-settings'),
  yes: () => decide(true),
  no: () => decide(false),
  'carry-on': () => ask('carry-on'),
  leave: async () => {
    for (const w of S.waiting) await ask('remove', { id: w.id });
  },
  undo: () => ((L.heard = 'Undo what you just did'), send('Undo what you just did.', 'typed')),
  desktop: () => (shell ? shell.call('open-kriya', 'desktop') : (location.href = '/setup#settings/devices/machines')),
  'desktop-setup': () => setup.start(),
  'desktop-check': () => setup.check(),
  'desktop-access': () => shell?.call('access-settings'),
  'desktop-later': () => ((L.desktop = null), paint()),
  'close-finish': () => leave('finish'),
  'close-stop': () => leave('stop'),
  'close-keep': () => {
    L.closing = false;
    ear.set('closing', false);
    paint();
  },
};
const decide = (yes) => S.ask && ask('answer', { id: S.ask.id, yes, via: 'click' });

// ---------------------------------------------------------------- drawing

let actsKey = '';
let earKey = '';
let nextKey = '';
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
    b.onclick = (e) => {
      // A button that has only just come under the pointer was not what the user meant to press.
      if (!trusted(e) || (e.detail > 0 && performance.now() - changedAt < 400)) return;
      L.note = '';
      void DO[id]();
    };
    return b;
  }));
  changedAt = performance.now();
  if (had) requestAnimationFrame(focusFirst);
  return k;
}
const setIcon = ($el, name) => {
  if ($el.dataset.icon === (name ?? '')) return;
  $el.dataset.icon = name ?? '';
  $el.classList.toggle('spin', name === 'spin');
  $el.replaceChildren(...(name && name !== 'spin' ? [icon(name)] : []));
};
const text = ($el, t) => $el.textContent !== t && ($el.textContent = t);

let spoken = '';
let askedAloud = '';
/** A screen reader: one short line per change; a question interrupts. The start screen speaks for itself. */
function tell(v) {
  const w = v.work ?? {};
  const line = [v.title, L.live || v.ear === 'rec' ? '' : v.heard, w.title, w.sub, w.many?.map((x) => x.text).join(', ')].filter(Boolean).join('. ');
  const urgent = !!w.alert;
  if (line === (urgent ? askedAloud : spoken)) return;
  if (urgent) askedAloud = line;
  else spoken = line;
  $(urgent ? 'alert' : 'say').textContent = line;
  $(urgent ? 'say' : 'alert').textContent = '';
}

function paint() {
  const v = view(S, L);
  const starting = L.step === 'start';
  const w = v.work;
  $('cmp').dataset.ear = v.ear;
  setIcon($('ear-ico'), v.icon);
  text($('ear-title'), v.title);
  text($('heard'), v.heard);
  $('heard').hidden = !v.heard;
  const shown = document.activeElement === $('b-mute') && !v.mute;
  $('b-mute').hidden = !v.mute;
  $('b-mute').toggleAttribute('data-on', L.muted);
  $('b-recal').hidden = !v.mute || L.muted || !handsFree() || !['calibrating', 'listening'].includes(L.mic);
  $('b-recal').setAttribute('aria-disabled', String(L.mic === 'calibrating'));
  setIcon($('mute-ico'), L.muted ? 'mic' : 'mic-off');
  text($('mute-lbl'), L.muted ? 'Unmute mic' : 'Mute mic');
  earKey = drawActs($('ear-acts'), v.acts ?? [], earKey, '');
  $('work').hidden = !w;
  $('start-box').hidden = !starting;
  $('work').toggleAttribute('data-asks', !!w?.asks);
  if (w) {
    setIcon($('work-ico'), w.icon);
    $('work-ico').hidden = !w.icon;
    text($('work-title'), w.title ?? '');
    text($('work-sub'), w.sub ?? '');
    $('work-row').hidden = !w.title;
    const stopping = document.activeElement === $('b-stop') && !w.stop;
    $('b-stop').hidden = !w.stop;
    if (stopping) requestAnimationFrame(focusFirst);
    drawList($('warn'), w.warnings, (t) => [t]);
    drawList($('many'), w.many, (x) => {
      const i = document.createElement('span');
      i.className = 'work-ico';
      i.setAttribute('aria-hidden', 'true');
      setIcon(i, x.state === 'running' ? 'spin' : x.state === 'done' ? 'check' : 'x');
      return [i, x.text];
    });
    drawNext(w.next ?? []);
    actsKey = drawActs($('acts'), w.acts ?? [], actsKey, S?.ask?.id ?? '');
    $('fine').hidden = !w.fine;
    text($('fine'), w.fine ?? '');
  } else actsKey = drawActs($('acts'), [], actsKey, '');
  if (shown) requestAnimationFrame(focusFirst);
  // When the question was on screen for the eye: only a yes that began after that counts.
  if ((S?.ask?.id ?? null) !== askShown) {
    askShown = S?.ask?.id ?? null;
    askAt = performance.now();
  }
  stepAside();
  tell(v);
}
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
function drawNext(items) {
  $('next').hidden = !items.length;
  const k = JSON.stringify(items);
  if (k === nextKey) return;
  nextKey = k;
  $('next').replaceChildren(...items.map((x) => {
    const li = document.createElement('li');
    const t = document.createElement('span');
    t.textContent = x.text;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link';
    b.textContent = 'Remove';
    b.setAttribute('aria-label', `Remove: ${x.text}`);
    b.onclick = () => void ask('remove', { id: x.id }).then(focusIfLost);
    li.append(t, b);
    return li;
  }));
}
const focusIfLost = () => document.activeElement === document.body && document.hasFocus() && focusFirst();

// ---------------------------------------------------------------- the window's own controls

$('b-recal').append(icon('refresh-cw'));
$('b-recal').onclick = () => void recalibrate();
$('b-open').append(icon('maximize'));
$('b-close').append(icon('x'));
$('b-open').onclick = () => void leave('finish', 'open-kriya');
$('b-close').onclick = () => (L.closing ? leave('finish') : askClose());
$('b-stop').onclick = () => void stopWork();
$('b-mute').onclick = () => {
  L.muted = !L.muted;
  if (L.muted) (L.live = ''), (L.note = '');
  ear.set('muted', L.muted);
  remember({ muted: L.muted });
  paint();
};
addEventListener('keydown', (e) => e.key === 'Escape' && !e.defaultPrevented && void shell?.call('keyboard', false));

$('drag').onpointerdown = (e) => {
  if (e.button !== 0 || e.target.closest('button') || !shell) return;
  const from = { x: e.screenX, y: e.screenY };
  const d = $('drag');
  d.setPointerCapture(e.pointerId);
  d.classList.add('dragging');
  void shell.call('drag', { at: 'start' });
  d.onpointermove = (m) => void shell.call('drag', { at: 'move', dx: m.screenX - from.x, dy: m.screenY - from.y });
  d.onpointerup = d.onpointercancel = () => {
    d.onpointermove = d.onpointerup = d.onpointercancel = null;
    d.classList.remove('dragging');
    void shell.call('drag', { at: 'end' });
  };
};

if (shell) {
  addEventListener('pointerup', () => setTimeout(() => void shell.call('pressed'), 0), true); // after its click
  shell.onEvent((m) => void onShell(m));
  const info = await shell.call('info');
  document.body.classList.toggle('plain', !info.floating);
  L.soundSettings = !!info.soundSettings;
  L.accessSettings = !!info.accessSettings;
  L.hold = info.hold;
  ear.set('hold', !!info.hold);
  if (info.away) setAway(info.away, info.away);
  const keys = info.platform === 'darwin' ? '⌘⌥K' : 'Ctrl+Alt+K';
  $('drag').title = info.shortcut ? `${keys} brings the keyboard here, and back` : `${keys} is taken by another app: the keyboard can’t be brought here with it`;
  new ResizeObserver(() => void shell.call('size', Math.ceil($('cmp').getBoundingClientRect().height + (info.floating ? 16 : 0)))).observe($('cmp'));
}
if (!shell) await oneListener(); // in the desktop app the shell keeps the windows apart: a hidden desk must not hold the turn
if (was.muted) ear.set('muted', (L.muted = true));
paint();
connect();
void load();
