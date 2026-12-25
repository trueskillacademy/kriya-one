// COMPANION1 · Companion's window (/companion, opened by desktop/companionwin.mjs from the ⋯ menu or the tray). It hears
// what the user says (web/voice.js: the panel's own hands-free listener and speech-to-text), sends every sentence to the
// standing worker (server/companion.ts; its socket sends the whole state after every change) and shows what goes on.
// The rules (what a sentence means, when the microphone may be open, what each state looks like) are companionlib.js.
//   - the microphone is off until Start, and shut at its source by Mute, lock, sleep, a meeting or dictation, and closing;
//   - Kriya's own voice, from this window or another of this Kriya, is never heard (hushListening);
//   - nothing that was said is kept here: a take that fails is dropped, not offered in the chat again.
import { cueSettings } from '../cue.js';
import { icon } from '../icons.js';
import { panelFetch, panelQuery, tokenKnown, trusted } from '../panelauth.js';
import { handsFree, handsFreeState, hushListening, isSpeaking, micError, micTrack, onHandsFree, onListenChunk, onSpeaking, onTake, onVoice, recalibrateHandsFree, releaseMic, setHandsFree, speak, startListening, stopListening, stopSpeaking, voice } from '../voice.js';
import { keepDrop } from '../voicekeep.js';
import { createSetup } from './setup.js';
import { countdown, createEar, effortFor, effortLabel, isWorking, meaning, silenceWatch, startFrom, view } from './companionlib.js';

const $ = (id) => document.getElementById(id);
const shell = window.kriyaCompanion ?? null; // the desktop app around it; none in a browser tab
cueSettings.on = false; // no beep at every sentence (this page only; the setting stays as it is)

const L = {
  step: 'loading', // loading | failed | start | session
  why: '',
  options: null,
  start: null, // companionlib's startFrom, then what the user picks
  left: 0,
  mic: 'off', // off | opening | calibrating | listening | refused | missing | failed | silent
  micLabel: '',
  muted: false,
  hold: null, // 'meeting' | 'dictation'
  other: false, // Companion is open, and listens, in another window of this browser
  away: null, // 'locked' | 'sleep'
  speaking: '',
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
let count = null;
let askAt = 0; // when the question on screen was drawn, and which
let askShown = null;
let began = 0; // when the sentence being heard began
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
    if (before && S.result?.at && S.result.at !== before.result?.at) say(S.result.text);
    if (S.ask && S.ask.id !== before?.ask?.id) say(S.ask.question);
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

async function load() {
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
  L.start = startFrom(L.options);
  L.desktop = L.options.desktop ?? null;
  if (L.desktop?.state === 'downloading') void setup.follow();
  L.step = 'start';
  if (was.started && L.start.mode === 'soon') return begin(); // this page loaded again, in the middle of a session
  if (L.start.mode === 'soon') count = countdown({ tick: (n) => ((L.left = n), paint()), go: begin });
  paint();
}
/** The countdown ends for good: from now on it waits for Start. */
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
  stopSpeaking();
  await load();
  holdStart();
}

// ---------------------------------------------------------------- listening

const mic = {
  async open({ calibrate }) {
    await setHandsFree(true, startTake, { calibrate });
    return handsFree() ? '' : micError() || (navigator.mediaDevices ? 'Error' : 'NotFoundError');
  },
  /** At once, at the source: a sentence being recorded or written down is dropped with it. */
  shut() {
    if (voice.state !== 'idle') void stopListening(false);
    releaseMic();
  },
};
const PROBLEM = { NotAllowedError: 'refused', SecurityError: 'refused', NotFoundError: 'missing', OverconstrainedError: 'missing' };
const ear = createEar({
  mic,
  onChange() {
    const p = ear.problem;
    L.mic = p ? PROBLEM[p] ?? 'failed' : ear.state === 'opening' ? 'opening' : ear.state === 'open' ? handsFreeState().phase : 'off';
    if (ear.state === 'open') watchTrack();
    else {
      silence.reset();
      L.live = '';
      L.gotIt = false;
    }
    paint();
  },
});

function watchTrack() {
  const t = micTrack();
  if (!t || t.companion) return;
  t.companion = true;
  L.micLabel = t.label;
  t.addEventListener('ended', () => t === micTrack() && ear.lost('NotFoundError'));
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => ['missing', 'failed'].includes(L.mic) && ear.retry());

const silence = silenceWatch();
const bars = [...$('meter').children];
let bar = 0;
let drew = 0;
onListenChunk((chunk, rate) => {
  const silent = silence.feed(chunk, rate);
  if (silent !== (L.mic === 'silent') && ear.state === 'open') {
    L.mic = silent ? 'silent' : handsFreeState().phase;
    paint();
  }
  const at = performance.now();
  if (at - drew < 90) return;
  drew = at;
  let sum = 0;
  for (const v of chunk) sum += v * v;
  bars[bar++ % bars.length].style.setProperty('--l', (1 + Math.min(3, Math.sqrt(sum / chunk.length) * 24)).toFixed(2));
});
onHandsFree((h) => {
  if (ear.state !== 'open' || L.mic === 'silent' || h.phase === 'off') return;
  L.mic = h.phase;
  paint();
});

function startTake() {
  if (!ear.listening || heardOthers.size) return;
  began = performance.now();
  L.note = '';
  void startListening({ label: 'Companion', kind: 'companion', deliver: sentence });
}
onVoice((v) => {
  const live = v.state === 'rec' ? v.live : '';
  const got = v.state === 'busy';
  if (live === L.live && got === L.gotIt) return;
  L.live = live;
  if (got !== L.gotIt && got) L.heard = '';
  L.gotIt = got;
  paint();
});
onTake((what, info) => {
  if (what !== 'failed') return;
  if (info?.id) void keepDrop(info.id);
  note('I couldn’t write that down. Say it again.');
});

let gotT = 0;
/** One sentence, written down. */
async function sentence(text) {
  if (!ear.listening) return ''; // muted, locked or closed meanwhile
  const m = meaning(text, { ask: S?.ask, askAt: S?.ask?.id === askShown ? askAt : Infinity, began, phase: S?.phase, waiting: S?.waiting });
  if (m.do === 'note') return m.text && note(m.text), '';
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
  stopSpeaking();
  const r = await ask('stop');
  if (r && !r.stopped) note('Nothing was running.');
}

let noteT = 0;
function note(text) {
  L.note = text;
  clearTimeout(noteT);
  noteT = setTimeout(() => ((L.note = ''), paint()), 7000);
  paint();
}

// ---- Kriya's own voice: this page's, and what another window of this Kriya says (web/voice.js claims each line on this
// channel, this page's too).
const heardOthers = new Map(); // who → when their claim lapses
const others = new BroadcastChannel('upa-voice');
function hush() {
  for (const [k, until] of heardOthers) if (until < Date.now()) heardOthers.delete(k);
  const on = heardOthers.size > 0 || isSpeaking();
  // Kriya began while a sentence was being recorded: it would be in it, so that sentence is dropped.
  if (on && voice.state === 'rec') void stopListening(false);
  hushListening(on);
}
others.onmessage = (e) => {
  const { tab, on } = e.data ?? {};
  if (typeof tab !== 'string') return;
  if (on) heardOthers.set(tab, Date.now() + 15_000);
  else heardOthers.delete(tab);
  hush();
};
setInterval(() => heardOthers.size && hush(), 2000);
onSpeaking((on) => {
  if (!on) L.speaking = '';
  hush();
  paint();
});
/** Read aloud, when "Spoken replies" is on (the ⋯ menu's switch). */
function say(text) {
  try {
    if (localStorage.getItem('upa.speak') === '0' || L.away || L.hold === 'meeting') return;
  } catch {}
  L.speaking = text;
  void speak(text).finally(() => {
    if (L.speaking === text) L.speaking = '';
    paint();
  });
}

// ---------------------------------------------------------------- the desktop app around it

function setAway(why, was) {
  const before = L.away;
  L.away = why;
  ear.set('away', !!why);
  if (why) stopSpeaking();
  // Told now, and once more when it is over: before sleep the message may not get out in time.
  if (L.step === 'session' && (why || before)) void api('pause', { reason: why ?? was }).catch(() => {});
  if (why) holdStart();
  paint();
}
async function onShell(m) {
  if (m.type === 'hold') {
    L.hold = m.who;
    if (m.who === 'meeting') stopSpeaking();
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
  const first = [...$('acts').children, $('b-stop'), $('b-mute'), $('b-open')].find((b) => b.getClientRects().length);
  first?.focus();
}

/** The microphone goes off at once; work that is running is asked about. */
function askClose() {
  if (L.closing) return;
  ear.set('closing', true);
  stopSpeaking();
  count?.stop();
  if (L.step !== 'session' || !isWorking(S)) return void leave('finish');
  L.closing = true;
  void shell?.call('closing');
  paint();
}
async function leave(work, to = 'close') {
  ear.set('closing', true);
  stopSpeaking();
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
  start: begin,
  wait: holdStart,
  reload: load,
  again,
  retry: () => (L.mic === 'silent' && handsFree() ? (silence.reset(), (L.mic = 'calibrating'), recalibrateHandsFree(), paint()) : void ear.retry()),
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
/** A screen reader: one short line per change; a question interrupts, a countdown is told once. */
function tell(v) {
  const w = v.work ?? {};
  const st = v.start;
  const line = [v.title, L.live ? '' : v.heard, w.title, w.sub, w.many?.map((x) => x.text).join(', '), st && `${st.line.replace(/ \d$/, ' by itself in 3 seconds')}. ${modelLabel()}, effort ${effortLabel(st.effort)}`].filter(Boolean).join('. ');
  const urgent = !!w.alert;
  if (line === (urgent ? askedAloud : spoken)) return;
  if (urgent) askedAloud = line;
  else spoken = line;
  $(urgent ? 'alert' : 'say').textContent = line;
  $(urgent ? 'say' : 'alert').textContent = '';
}

function paint() {
  const v = view(S, L);
  const w = v.work;
  $('cmp').dataset.ear = v.ear;
  setIcon($('ear-ico'), v.icon);
  text($('ear-title'), v.title);
  text($('heard'), v.heard);
  $('heard').hidden = !v.heard;
  const shown = document.activeElement === $('b-mute') && !v.mute;
  $('b-mute').hidden = !v.mute;
  $('b-mute').toggleAttribute('data-on', L.muted);
  setIcon($('mute-ico'), L.muted ? 'mic' : 'mic-off');
  text($('mute-lbl'), L.muted ? 'Unmute mic' : 'Mute mic');
  earKey = drawActs($('ear-acts'), v.acts ?? [], earKey, '');
  $('work').hidden = !w;
  $('start').hidden = !v.start;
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
  if (v.start) drawStart(v.start);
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

// ---- the two lists of the start step

const modelOf = (id) => L.options?.models.find((m) => m.id === id);
const modelLabel = () => modelOf(L.start.model)?.label ?? '';
let openPick = null; // { name, at }
const picks = {
  model: { label: 'Model', value: () => L.start.model, name: modelLabel, items: () => L.options.models.map((m) => ({ id: m.id, label: m.label, group: m.engineLabel })), set: (id) => Object.assign(L.start, { model: id, effort: effortFor(modelOf(id), L.start.effort) }) },
  effort: { label: 'Effort', value: () => L.start.effort, name: () => effortLabel(L.start.effort) || 'None', items: () => (modelOf(L.start.model)?.efforts ?? []).map((e) => ({ id: e, label: effortLabel(e) })), set: (id) => (L.start.effort = id) },
};
function pickOpen(name, on = true) {
  holdStart();
  const p = picks[name];
  openPick = on && p.items().length ? { name, at: Math.max(0, p.items().findIndex((x) => x.id === p.value())) } : null;
  if (L.start.why && on) L.start.why = '';
  paint();
}
function choose(i) {
  const { name } = openPick;
  picks[name].set(picks[name].items()[i].id);
  pickOpen(name, false);
}
let startKey = '';
function drawStart(st) {
  text($('s-line'), st.line);
  $('start').querySelectorAll('.pick').forEach((x) => (x.hidden = st.mode === 'none'));
  const k = JSON.stringify([st.model, st.effort, openPick, L.options.models.length]);
  if (k === startKey) return;
  startKey = k;
  $('list')?.remove();
  for (const [name, p] of Object.entries(picks)) {
    const box = $(`pick-${name}`);
    if (!box.firstChild) {
      const l = document.createElement('span');
      l.id = `l-${name}`;
      l.textContent = p.label;
      const b = document.createElement('button');
      b.type = 'button';
      b.id = `b-${name}`;
      b.setAttribute('role', 'combobox');
      b.setAttribute('aria-haspopup', 'listbox');
      b.setAttribute('aria-labelledby', `l-${name}`);
      b.append(document.createElement('span'), icon('chevron-down'));
      b.onfocus = () => b.matches(':focus-visible') && holdStart();
      b.onclick = () => pickOpen(name, openPick?.name !== name);
      b.onkeydown = (e) => pickKey(e, name);
      b.onblur = () => openPick?.name === name && document.hasFocus() && setTimeout(() => openPick?.name === name && document.activeElement !== b && pickOpen(name, false));
      box.append(l, b);
    }
    const b = $(`b-${name}`);
    const on = openPick?.name === name;
    text(b.firstChild, p.name());
    b.setAttribute('aria-expanded', String(on));
    b.removeAttribute('aria-activedescendant');
    if (!on) continue;
    const list = document.createElement('ul');
    list.id = 'list';
    list.className = 'pick-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-labelledby', `l-${name}`);
    list.onpointerdown = (e) => e.preventDefault(); // the focus stays on the button
    let group = null;
    p.items().forEach((x, i) => {
      if (x.group && x.group !== group) {
        const g = document.createElement('li');
        g.className = 'group';
        g.setAttribute('role', 'presentation');
        g.textContent = group = x.group;
        list.append(g);
      }
      const o = document.createElement('li');
      o.id = `o-${i}`;
      o.setAttribute('role', 'option');
      o.setAttribute('aria-selected', String(x.id === p.value()));
      o.classList.toggle('at', i === openPick.at);
      o.textContent = x.label;
      o.onclick = () => choose(i);
      list.append(o);
    });
    b.setAttribute('aria-controls', 'list');
    b.setAttribute('aria-activedescendant', `o-${openPick.at}`);
    $('s-line').before(list);
    list.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
  }
}
function pickKey(e, name) {
  const on = openPick?.name === name;
  const n = picks[name].items().length;
  if (e.key === 'Tab' || !n) return;
  if (!on) {
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) (e.preventDefault(), pickOpen(name));
    return;
  }
  const to = { ArrowDown: Math.min(n - 1, openPick.at + 1), ArrowUp: Math.max(0, openPick.at - 1), Home: 0, End: n - 1 }[e.key];
  if (to !== undefined) openPick.at = to;
  else if (e.key === 'Enter' || e.key === ' ') return e.preventDefault(), choose(openPick.at);
  else if (e.key === 'Escape') return e.preventDefault(), e.stopPropagation(), pickOpen(name, false);
  else return;
  e.preventDefault();
  paint();
}

// ---------------------------------------------------------------- the window's own controls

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
// One listener in a whole browser too, where no desktop app keeps the windows apart: the page that holds this lock listens
// (the browser gives it on when that page is gone); the panel is quiet meanwhile (web/app/companion.js).
const ONE = 'kriya-companion';
const tellPanel = new BroadcastChannel(ONE);
const keepIt = () => (tellPanel.postMessage('open'), new Promise(() => {}));
if (navigator.locks) {
  const mine = await new Promise((r) => void navigator.locks.request(ONE, { ifAvailable: true }, (l) => (r(!!l), l ? keepIt() : undefined)));
  if (!mine) {
    L.other = true;
    ear.set('other', true);
    void navigator.locks.request(ONE, () => {
      L.other = false;
      ear.set('other', false);
      paint();
      return keepIt();
    });
  }
}
if (was.muted) ear.set('muted', (L.muted = true));
paint();
connect();
void load();
