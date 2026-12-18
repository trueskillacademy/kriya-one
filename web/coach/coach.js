// NAT-MEETPACK1 · the Meeting Coach window inside Kriya (/coach; the tray's "Meeting Coach", Settings → Meeting Coach
// → Open). No pairing and nothing to set up: it is a page of this Kriya, so it already knows the address, signs in
// with the panel's own cookie and token (the coach WebSocket takes that as "This computer", server/coach.ts), hears
// the meeting with Kriya's own speech-to-text (POST /api/voice/transcribe, the default ASR in Settings → Voice) and
// can read nudges aloud with Kriya's voice (POST /api/voice/tts). The only thing to choose per meeting is the context
// pack (made in the chat with the assistant). The coach may ask the master for what the pack doesn't say: those
// questions and answers show here too. Protocol: docs/kriya-one/MEETING-COACH.md.
import { button, chip, copyButton, disclosure, field, segmented, toast, toggle } from '../kit/kit.js';
import { h } from '../kit/dom.js';
import { panelFetch, panelQuery } from '../panelauth.js';
import { addMasterAnswer, addMasterAsked, DEFAULT_INTERVAL, INTERVALS, isSilent, Lines, mmss, names, PIECE_MS, deidentify, restore, tagMap } from './coachlib.js';

const $root = document.getElementById('coach');
const desk = window.kriyaDesktop ?? null;
const KEY = 'kriya.coach.v1';
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {
    return {};
  }
})();
const keep = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ packId: S.packId, interval: S.interval, source: S.source, speak: S.speak, onTop: S.onTop }));
  } catch {}
};

const S = {
  packs: [],
  packId: saved.packId ?? '',
  title: '',
  interval: INTERVALS.includes(saved.interval) ? saved.interval : DEFAULT_INTERVAL,
  source: saved.source === 'both' ? 'both' : 'mic',
  speak: !!saved.speak,
  onTop: saved.onTop !== false,
  namesText: '',
  map: new Map(),
  connected: false,
  phase: 'setup', // setup | starting | live | paused | stopping | ended
  coach: 'idle', // the server's status: thinking | idle | paused | stopped
  sessionId: '',
  startedAt: 0,
  nudges: [],
  heard: [],
  note: '',
  error: '',
};
const lines = new Lines();

// ---------------------------------------------------------------- the WebSocket (no pairing: the panel's own)

let ws = null;
let wsRetry = 0;
function connect() {
  const q = panelQuery();
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/coach/ws${q ? `?${q}` : ''}`);
  ws.onmessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    onMessage(m);
  };
  ws.onclose = (e) => {
    S.connected = false;
    paintTop();
    if (e.code === 4401 && !q) return fail('Open the Meeting Coach from Kriya (the tray menu, or Settings → Meeting Coach): this page has no sign-in of its own.');
    setTimeout(connect, Math.min(10_000, 1000 * 2 ** wsRetry++));
  };
}
const send = (m) => (ws?.readyState === 1 ? (ws.send(JSON.stringify(m)), true) : false);

function onMessage(m) {
  switch (m.type) {
    case 'auth.ok':
      S.connected = true;
      wsRetry = 0;
      // After a reconnect, the running session carries on (session.start with its id resumes it).
      if (S.sessionId && ['starting', 'live', 'paused'].includes(S.phase)) send(startMsg());
      return paintTop();
    case 'session.ready':
      if (m.sessionId !== S.sessionId) return;
      if (S.phase === 'starting') S.phase = 'live';
      return paintLive();
    case 'status':
      if (m.sessionId !== S.sessionId) return;
      S.coach = m.state;
      if (m.state === 'stopped' && S.phase !== 'ended') endSession();
      return paintLive();
    case 'nudges':
      if (m.sessionId !== S.sessionId || !m.items?.length) return;
      for (const n of S.nudges) n.old = true;
      S.nudges.unshift(...m.items.map((n) => ({ ...n, text: restore(n.text, S.map), why: n.why ? restore(n.why, S.map) : '', at: elapsed(), now: !!m.now, master: !!m.master })));
      S.nudges = S.nudges.slice(0, 30);
      speakTop(m.items);
      return paintLive();
    case 'master.asked':
      S.nudges = addMasterAsked(S.nudges, { text: restore(m.question, S.map), at: elapsed() }).slice(0, 30);
      return paintLive();
    case 'master.answer':
      S.nudges = addMasterAnswer(S.nudges, { text: restore(m.text, S.map), at: elapsed() }).slice(0, 30); // question first
      return paintLive();
    case 'note.draft':
      S.note = restore(m.text, S.map);
      return paintLive();
    case 'error':
      if (m.code === 'rate-limited') return toast(m.message, { status: 'warn' });
      if (S.phase === 'starting') backToSetup();
      return fail(m.message);
  }
}

function fail(text) {
  S.error = text;
  paintTop();
}

// ---------------------------------------------------------------- listening: the mic (and the computer's sound)

let mic = null;
let sys = null;
let actx = null;
const recs = [];
let pushTimer = 0;
let clockTimer = 0;
const elapsed = () => (S.startedAt ? (Date.now() - S.startedAt) / 1000 : 0);

const MIME = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';

async function startAudio() {
  mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  if (S.source === 'both') {
    try {
      sys = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      for (const t of sys.getVideoTracks()) t.stop();
      if (!sys.getAudioTracks().length) throw new Error('no sound track');
    } catch {
      sys = null;
      toast('This computer’s sound could not be captured here: listening to the microphone only.', { status: 'warn', ms: 7000 });
    }
  }
  actx = new AudioContext();
  actx.resume?.().catch(() => {});
  // With the computer's sound as "Them", the microphone is "Me"; with the microphone only, it hears the room ("Them").
  listen(mic, sys ? 'me' : 'them', true);
  if (sys) listen(new MediaStream(sys.getAudioTracks()), 'them', false);
}

function listen(stream, speaker, meter) {
  const an = actx.createAnalyser();
  // 8192 samples (~170 ms) read every 100 ms: every moment is looked at, so a short word is never taken for silence.
  an.fftSize = 8192;
  // Kept on r: a source node nothing refers to may be collected, and the analyser then hears silence.
  const src = actx.createMediaStreamSource(stream);
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  const r = { stream, speaker, src, an, peak: 0, rec: null, timer: 0, poll: 0 };
  r.poll = setInterval(() => {
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const x of buf) sum += x * x;
    const rms = Math.sqrt(sum / buf.length);
    r.peak = Math.max(r.peak, rms);
    if (meter) paintLevel(rms);
  }, 100);
  recs.push(r);
  piece(r);
}

function piece(r) {
  if (S.phase !== 'live' && S.phase !== 'starting') return;
  const chunks = [];
  const t0 = elapsed();
  r.peak = 0;
  const rec = new MediaRecorder(r.stream, MIME ? { mimeType: MIME } : undefined);
  r.rec = rec;
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    const peak = r.peak;
    if (recs.includes(r)) piece(r);
    if (!chunks.length || isSilent(peak)) return;
    void transcribe(new Blob(chunks, { type: rec.mimeType || MIME }), t0, r.speaker);
  };
  rec.start();
  r.timer = setTimeout(() => rec.state !== 'inactive' && rec.stop(), PIECE_MS);
}

async function transcribe(blob, t, speaker) {
  try {
    const type = (blob.type || 'audio/webm').split(';')[0];
    const r = await panelFetch('/api/voice/transcribe', { method: 'POST', headers: { 'content-type': type }, body: blob });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `speech-to-text answered ${r.status}`);
    const said = String(j.text ?? '').trim();
    if (!said) return;
    S.error = '';
    lines.add({ t, speaker, text: deidentify(said, S.map) });
    S.heard.push({ t, speaker, text: said });
    paintHeard();
  } catch (e) {
    fail(`Speech-to-text: ${e.message}. Check Settings → Voice.`);
  }
}

function stopAudio() {
  for (const r of recs.splice(0)) {
    clearTimeout(r.timer);
    clearInterval(r.poll);
    if (r.rec?.state === 'recording') r.rec.stop();
  }
  for (const s of [mic, sys]) for (const t of s?.getTracks() ?? []) t.stop();
  mic = sys = null;
  actx?.close().catch(() => {});
  actx = null;
  paintLevel(0);
}

// ---------------------------------------------------------------- the session

const startMsg = () => ({ type: 'session.start', sessionId: S.sessionId, title: S.title, intervalSec: S.interval, packId: S.packId || null });

async function start() {
  S.error = '';
  S.map = tagMap(names(S.namesText));
  S.sessionId = crypto.randomUUID();
  S.nudges = [];
  S.heard = [];
  S.note = '';
  S.coach = 'idle';
  lines.pending = [];
  lines.seq = 0;
  S.phase = 'starting';
  S.startedAt = Date.now();
  paintAll();
  try {
    await startAudio();
  } catch (e) {
    backToSetup();
    return fail(`The microphone could not start: ${e.message}. Allow Kriya to use the microphone and try again.`);
  }
  if (!send(startMsg())) fail('Not connected to Kriya yet: the session starts as soon as it is.');
  pushTimer = setInterval(() => push(false), S.interval * 1000);
  clockTimer = setInterval(paintClock, 1000);
}

function push(now) {
  if (!S.sessionId || S.phase === 'paused') return;
  const m = lines.take(S.sessionId, { now, toSec: Math.round(elapsed()) });
  if (m) send(m);
}

function pause() {
  S.phase = 'paused';
  for (const r of recs) if (r.rec?.state === 'recording') r.rec.stop();
  send({ type: 'session.pause', sessionId: S.sessionId });
  paintLive();
}
function resume() {
  S.phase = 'live';
  for (const r of recs) piece(r);
  send({ type: 'session.resume', sessionId: S.sessionId });
  paintLive();
}

function stop() {
  if (!S.sessionId) return;
  S.phase = 'stopping';
  stopAudio();
  push(false);
  send({ type: 'session.stop', sessionId: S.sessionId });
  paintLive();
}

/** The session did not start (no engine, no microphone): back to the form, nothing left running. */
function backToSetup() {
  endSession();
  S.phase = 'setup';
  S.sessionId = '';
  paintAll();
}

function endSession() {
  stopAudio();
  clearInterval(pushTimer);
  clearInterval(clockTimer);
  S.phase = 'ended';
}

// A window closed in a meeting: the session ends here (its note draft is in Settings → Meeting Coach → Sessions).
addEventListener('pagehide', () => {
  if (S.sessionId && ['starting', 'live', 'paused'].includes(S.phase)) {
    push(false);
    send({ type: 'session.stop', sessionId: S.sessionId });
  }
});

let audioEl = null;
async function speakTop(items) {
  if (!S.speak) return;
  const top = items.find((n) => n.priority === 1) ?? items[0];
  if (!top) return;
  try {
    const r = await panelFetch('/api/voice/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: restore(top.text, S.map) }) });
    if (!r.ok) return;
    audioEl?.pause();
    audioEl = new Audio(URL.createObjectURL(await r.blob()));
    await audioEl.play();
  } catch {}
}

// ---------------------------------------------------------------- the packs (made in the chat)

async function loadPacks() {
  try {
    const r = await panelFetch('/api/one/coach', { cache: 'no-store' });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    S.packs = j.packs ?? [];
    if (S.packId && !S.packs.some((p) => p.id === S.packId)) S.packId = '';
  } catch (e) {
    fail(`The context packs could not be read: ${e.message}`);
  }
  paintSetup();
}

// ---------------------------------------------------------------- the page

const $top = h('header', { class: 'coach-top' });
const $err = h('p', { class: 'coach-err', role: 'alert', hidden: true });
const $setup = h('section', { class: 'coach-form', 'data-coach-setup': '' });
const $live = h('section', { class: 'coach-live', 'data-coach-live': '' });
const $level = h('div', { class: 'coach-level', 'aria-hidden': 'true' }, h('span'));
const $clock = h('span', { class: 'coach-clock', 'data-coach-clock': '' }, '00:00');
const $heard = h('ul', { class: 'coach-lines', 'data-coach-heard': '' });
$root.replaceChildren($top, $err, $setup, $live);

function paintTop() {
  const state = S.connected ? chip('Connected to Kriya', 'ok', { dot: true }) : chip('Connecting…', 'off', { dot: true });
  state.dataset.coachConn = S.connected ? 'on' : 'off';
  const pin = desk?.coachOnTop
    ? button({ label: S.onTop ? 'Stop keeping on top' : 'Keep on top', variant: 'icon', icon: 'pin', attrs: { 'aria-pressed': String(S.onTop), 'data-act': 'on-top' }, onClick: () => ((S.onTop = !S.onTop), keep(), desk.coachOnTop(S.onTop), paintTop()) })
    : null;
  $top.replaceChildren(...[h('h1', {}, 'Meeting Coach'), state, pin].filter(Boolean));
  $err.textContent = S.error;
  $err.hidden = !S.error;
}

function paintSetup() {
  $setup.hidden = S.phase !== 'setup' && S.phase !== 'ended';
  if ($setup.hidden) return;
  const sel = h('select', { class: 'k-input', 'data-coach-pack': '', onchange: (e) => ((S.packId = e.target.value), keep()) },
    h('option', { value: '' }, 'No context pack'),
    S.packs.map((p) => h('option', { value: p.id, selected: p.id === S.packId }, `${p.name}${p.meetingType ? ` · ${p.meetingType}` : ''}`)));
  const refresh = button({ label: 'Refresh the packs', variant: 'icon', icon: 'refresh-cw', attrs: { 'data-act': 'refresh-packs' }, onClick: () => loadPacks().then(() => toast(`${S.packs.length} context pack${S.packs.length === 1 ? '' : 's'}`)) });
  const title = h('input', { class: 'k-input', type: 'text', maxlength: '80', placeholder: 'e.g. Acme renewal call', value: S.title, oninput: (e) => (S.title = e.target.value) });
  const who = h('input', { class: 'k-input', type: 'text', maxlength: '600', placeholder: 'e.g. Asha, Ravi Kumar, Acme', value: S.namesText, oninput: (e) => (S.namesText = e.target.value) });
  $setup.replaceChildren(...[
    S.phase === 'ended' ? null : h('p', { class: 'coach-hint' }, 'A coach beside you in any meeting: it listens with Kriya’s speech-to-text and suggests what to ask or say, and which talking point to use.'),
    field({ label: 'Context pack', hint: 'Make one in the chat: “I’m meeting a client tomorrow… make a context pack”.', control: h('div', { class: 'coach-pack-row' }, sel, refresh) }),
    field({ label: 'Meeting', optional: true, control: title }),
    field({ label: 'Listen to', control: segmented({ label: 'Listen to', name: 'source', value: S.source, options: [{ value: 'mic', label: 'Microphone' }, { value: 'both', label: 'Mic + call sound' }], onChange: (v) => ((S.source = v), keep()) }), hint: 'Mic + call sound: for an online call, your microphone is “Me” and the computer’s sound is “Them”.' }),
    field({ label: 'Suggestions every', control: segmented({ label: 'Suggestions every', name: 'interval', value: S.interval, options: INTERVALS.map((s) => ({ value: s, label: `${s / 60} min` })), onChange: (v) => ((S.interval = v), keep()) }) }),
    disclosure({ summary: 'Privacy and voice' },
      field({ label: 'Names to hide', optional: true, hint: 'Sent to the coach as [Person A], [Person B]…; shown as names only here.', control: who }),
      toggle({ label: 'Read the top suggestion aloud (headphones)', checked: S.speak, name: 'speak', onChange: (v) => ((S.speak = v), keep()) })),
    button({ label: S.phase === 'ended' ? 'Start another session' : 'Start the coach', variant: 'primary', icon: 'mic', attrs: { 'data-act': 'start' }, onClick: start }),
  ].filter(Boolean));
}

function paintClock() {
  $clock.textContent = mmss(elapsed());
}
function paintLevel(rms) {
  $level.firstChild.style.width = `${Math.min(100, Math.round(rms * 600))}%`;
}

function paintHeard() {
  $heard.replaceChildren(...S.heard.slice(-40).map((l) => h('li', {}, h('span', { class: 'who' }, `${mmss(l.t)} ${l.speaker === 'me' ? 'Me' : 'Them'}`), l.text)));
  $heard.scrollTop = $heard.scrollHeight;
}

let heardOpen = false;
const KIND = { ask: ['Ask', 'info'], technique: ['Technique', 'ok'], reflect: ['Reflect', 'neutral'], caution: ['Careful', 'warn'] };
function nudgeEl(n) {
  if (n.kind === 'asked') return h('li', { class: 'coach-master', 'data-coach-asked': '' }, h('b', {}, 'Asked Kriya: '), n.text);
  if (n.kind === 'answer') return h('li', { class: 'coach-master', 'data-coach-answer': '' }, h('b', {}, 'Kriya answered: '), n.text);
  const [label, tone] = KIND[n.kind] ?? ['Nudge', 'neutral'];
  return h('li', { class: `coach-nudge${n.old ? ' old' : ''}`, 'data-kind': n.kind, 'data-priority': String(n.priority ?? 2), 'data-coach-nudge': '' },
    h('div', { class: 'coach-nudge-head' }, chip(label, tone), n.technique ? h('span', {}, n.technique) : null, h('span', {}, mmss(n.at)), n.now ? h('span', {}, 'Suggest now') : null),
    h('div', { class: 'coach-nudge-text' }, n.text),
    n.why ? h('div', { class: 'coach-nudge-why' }, n.why) : null);
}

function paintLive() {
  paintSetup();
  $live.hidden = S.phase === 'setup';
  if ($live.hidden) return;
  const on = ['starting', 'live', 'paused'].includes(S.phase);
  const words = { starting: 'Starting the coach…', live: S.coach === 'thinking' ? 'Listening · the coach is thinking…' : 'Listening', paused: 'Paused: not listening', stopping: 'Writing the note draft…', ended: 'Session ended' }[S.phase];
  const bar = h('div', { class: 'coach-bar' },
    chip(words, S.phase === 'live' ? 'ok' : S.phase === 'paused' ? 'warn' : 'neutral', { dot: on }), $clock, h('span', { class: 'grow' }),
    on ? button({ label: 'Suggest now', variant: 'primary', size: 'sm', icon: 'sparkles', disabled: S.phase !== 'live', attrs: { 'data-act': 'now' }, onClick: () => push(true) }) : null,
    on ? button({ label: S.phase === 'paused' ? 'Resume' : 'Pause', size: 'sm', icon: S.phase === 'paused' ? 'play' : 'mic-off', disabled: S.phase === 'starting', attrs: { 'data-act': 'pause' }, onClick: () => (S.phase === 'paused' ? resume() : pause()) }) : null,
    on ? button({ label: 'Stop', variant: 'danger-quiet', size: 'sm', icon: 'circle-stop', attrs: { 'data-act': 'stop' }, onClick: stop }) : null);
  $live.replaceChildren(...[
    bar,
    on ? $level : null,
    S.note ? h('div', { 'data-coach-note': '' }, h('div', { class: 'coach-bar' }, h('b', { class: 'grow' }, 'Note draft'), copyButton({ text: S.note })), h('pre', { class: 'coach-note' }, S.note)) : null,
    S.nudges.length ? h('ul', { class: 'coach-nudges' }, S.nudges.map(nudgeEl)) : h('p', { class: 'coach-empty' }, S.phase === 'starting' ? 'The coach is reading your context pack…' : `Suggestions come every ${S.interval / 60} min, or at once with Suggest now.`),
    disclosure({ summary: 'What it heard', hint: S.heard.length ? `${S.heard.length} line${S.heard.length === 1 ? '' : 's'}` : '', open: heardOpen, onToggle: (o) => (heardOpen = o) }, $heard, S.heard.length ? null : h('p', { class: 'coach-empty' }, 'Nothing yet.')),
  ].filter(Boolean));
  paintHeard();
}

function paintAll() {
  paintTop();
  paintLive();
}

paintAll();
connect();
loadPacks();
if (desk?.coachOnTop) desk.coachOnTop(S.onTop);
