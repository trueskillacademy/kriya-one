// NAT-MEETPACK1 · the Meeting Coach window inside Kriya (/coach; the tray's "Meeting Coach", Settings → Meeting Coach
// → Open). No pairing and nothing to set up: it is a page of this Kriya, so it already knows the address, signs in
// with the panel's own cookie and token (the coach WebSocket takes that as "This computer", server/coach.ts), hears
// the meeting with Kriya's own speech-to-text (POST /api/voice/transcribe, the default ASR in Settings → Voice) and
// can read nudges aloud with Kriya's voice (POST /api/voice/tts). The only thing to choose per meeting is the context
// pack (made in the chat with the assistant). The coach may ask the master for what the pack doesn't say: those
// questions and answers show here too. Protocol: docs/kriya-one/MEETING-COACH.md.
// MEET-CARDS1 (0.5.9): three or four cards the coach fills (cards.js: the cards and a card's details page), chosen in
// the editor (editor.js), side by side or stacked; the start screen with the AI model for meetings (startscreen.js). What arrives from
// the meeting only ever changes the cards: never the details page being read, the editor, a field or the focus.
import { button, chip, copyButton, disclosure, field, segmented, toast, toggle } from '../kit/kit.js';
import { h } from '../kit/dom.js';
import { keyed } from '../kit/live.js';
import { panelFetch, panelQuery } from '../panelauth.js';
import { createDeck, createDetail } from './cards.js';
import { applyCards, changedCards, cleanLayout, defaultLayout, eachText, popupSize } from './cardslib.js';
import { addMasterAnswer, addMasterAsked, DEFAULT_INTERVAL, INTERVALS, isSilent, Lines, mmss, names, People, PIECE_MS } from './coachlib.js';
import { createEditor } from './editor.js';
import { startScreen } from './startscreen.js';
import { shareSection } from './sharecheck.js';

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
    localStorage.setItem(KEY, JSON.stringify({ packId: S.packId, interval: S.interval, source: S.source, speak: S.speak, onTop: S.onTop, orientation: S.orientation }));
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
  orientation: saved.orientation === 'landscape' ? 'landscape' : 'portrait',
  namesText: '',
  people: new People(), // the names to hide, and their tags
  layouts: [{ id: 'default', name: 'Default', layout: defaultLayout() }],
  layoutId: 'default',
  layout: defaultLayout(), // the cards in use (a saved layout, or one used without saving)
  engine: null, // the model for meetings; null: same as Kriya
  view: 'home', // home | detail | editor
  cards: {}, // id → what applyCards made of the last update
  layoutDue: false, // the cards or names changed while the session was starting
  changed: new Set(), // cards edited in the meeting, until their next update
  connected: false,
  phase: 'setup', // setup | starting | live | paused | stopping | ended
  coach: 'idle', // the server's status: thinking | idle | paused | stopped
  sessionId: '',
  startedAt: 0,
  nudges: [],
  heard: [],
  note: '',
  error: '',
  errorEngine: false, // the error is the chosen engine's: offer "Same as Kriya"
};
const lines = new Lines();
const running = () => ['starting', 'live', 'paused'].includes(S.phase);
/** The chosen engine could not start it: Kriya may not have this session, so everything waits for "Use Same as Kriya". */
const refused = () => S.phase === 'starting' && S.errorEngine;
const back = (text) => S.people.back(text);

/** JSON from this Kriya, or an Error with its words (and .status). */
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const r = await panelFetch(path, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Kriya answered ${r.status}`), { status: r.status });
  return j;
}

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
/** What Kriya never said it got (the connection dropped); one it has after all is ignored there. */
const resend = () => lines.sent.forEach(send);
const send = (m) => (ws?.readyState === 1 ? (ws.send(JSON.stringify(m)), true) : false);

function onMessage(m) {
  switch (m.type) {
    case 'auth.ok':
      S.connected = true;
      wsRetry = 0;
      // After a reconnect, the running session carries on (session.start with its id resumes it).
      if (S.sessionId && running()) send(startMsg());
      if (S.phase === 'stopping') { // Stop was pressed with no connection: what was heard, then the stop
        send(startMsg());
        resend();
        send({ type: 'session.stop', sessionId: S.sessionId });
      }
      return paintTop();
    case 'push.ack':
      if (m.sessionId === S.sessionId) lines.ack(m.seq);
      return;
    case 'session.ready':
      if (m.sessionId !== S.sessionId) return;
      if (S.phase === 'starting') S.phase = 'live';
      resend();
      if (S.layoutDue) sendLayout();
      if (S.errorEngine) fail('');
      return paintLive();
    case 'status':
      if (m.sessionId !== S.sessionId) return;
      S.coach = m.state;
      if (m.state === 'stopped' && S.phase !== 'ended') endSession();
      return paintLive();
    case 'nudges':
      if (m.sessionId !== S.sessionId || !m.items?.length) return;
      for (const n of S.nudges) n.old = true;
      S.nudges.unshift(...m.items.map((n) => ({ ...n, text: back(n.text), why: n.why ? back(n.why) : '', at: elapsed(), now: !!m.now, master: !!m.master })));
      S.nudges = S.nudges.slice(0, 30);
      speakTop(m.items.find((n) => n.priority === 1) ?? m.items[0], m.seq);
      return paintLive();
    case 'cards':
      if (m.sessionId !== S.sessionId || !Array.isArray(m.cards)) return;
      return onCards(m);
    case 'layout': // the assistant changed or picked the cards, asked in the chat
      if (m.sessionId !== S.sessionId || !m.layout) return;
      api('/api/coach/layouts').then((l) => ((S.layouts = l.layouts), paintSetup())).catch(() => {});
      return useLayout(cleanLayout(eachText(m.layout, back)), m.layoutId, false);
    case 'master.asked':
      S.nudges = addMasterAsked(S.nudges, { text: back(m.question), at: elapsed() }).slice(0, 30);
      return paintLive();
    case 'master.answer':
      S.nudges = addMasterAnswer(S.nudges, { text: back(m.text), at: elapsed() }).slice(0, 30); // question first
      return paintLive();
    case 'note.draft':
      S.note = back(m.text);
      return paintLive();
    case 'error':
      if (m.sessionId && m.sessionId !== S.sessionId) return; // of a session that is over here: its own reason stays on screen
      if (m.code === 'rate-limited') return toast(m.message, { status: 'warn' });
      if (m.code === 'engine') return fail(m.message, true); // the session stays
      if (S.phase === 'starting') backToSetup();
      if (S.phase === 'stopping') endSession(), paintLive(); // it has ended there already
      return fail(m.message);
  }
}

function fail(text, engine = false) {
  S.error = text;
  S.errorEngine = engine;
  paintTop();
}

/** The chosen engine doesn't work: this session, and the next ones, run on Kriya's own. The page stays as it is. */
async function useKriyaEngine() {
  fail('');
  S.engine = null;
  if (S.sessionId && running()) send({ ...startMsg(), engine: null });
  $live.querySelector('[data-act=now]')?.focus();
  try {
    await api('/api/coach/prefs', { engine: null }, 'PUT');
  } catch (e) {
    toast(`Only for this meeting: the choice was not saved (${e.message}).`, { status: 'warn' });
  }
}

/** New content for some of the cards: the others, the details page being read and the editor stay as they are. */
function onCards(m) {
  const before = S.cards;
  S.cards = applyCards(S.cards, m, { restore: back });
  const got = S.layout.cards.filter((c) => S.cards[c.id] !== before[c.id]);
  for (const c of got) S.changed.delete(c.id);
  if (S.view === 'detail' && got.some((c) => c.id === S.detailId)) $detail.offer(S.cards[S.detailId]);
  const fresh = got.filter((c) => S.cards[c.id].items.some((i) => i.fresh));
  if (fresh.length) $say.textContent = `New: ${fresh.map((c) => c.title).join(', ')}`;
  // Read aloud: the first new line of the first card that has one (once per update, speakTop).
  const top = fresh[0] && S.cards[fresh[0].id].items.find((i) => i.fresh);
  if (top) speakTop(top, m.seq);
  paintDeck();
}

// ---------------------------------------------------------------- listening: the mic (and the computer's sound)

let mic = null;
let sys = null;
let actx = null;
const recs = [];
let pushTimer = 0;
let clockTimer = 0;
void desk?.coachMic?.(false).catch(() => {}); // a page loaded anew uses no microphone yet
const elapsed = () => (S.startedAt ? (Date.now() - S.startedAt) / 1000 : 0);

const MIME = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';

async function startAudio() {
  await desk?.coachMic?.(true).catch(() => {}); // COMPANION1: Companion, if open, lets go of the microphone for the meeting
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
    lines.add({ t, speaker, text: S.people.out(said) });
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
  void desk?.coachMic?.(false).catch(() => {});
  actx?.close().catch(() => {});
  actx = null;
  paintLevel(0);
}

// ---------------------------------------------------------------- the session

const sentLayout = () => eachText(S.layout, (t) => S.people.out(t));
const startMsg = () => ({ type: 'session.start', sessionId: S.sessionId, title: S.people.out(S.title), intervalSec: S.interval, packId: S.packId || null, layout: sentLayout(), ...(S.engine ? { engine: S.engine } : {}), hide: S.people.hide() });
/** The cards or the names to hide changed in the meeting: Kriya uses them from the next update on. */
function sendLayout() {
  if (!S.sessionId || !running()) return;
  S.layoutDue = S.phase === 'starting'; // Kriya has no session to change yet: it goes once it has (session.ready)
  if (!S.layoutDue) send({ type: 'layout.update', sessionId: S.sessionId, layout: sentLayout(), hide: S.people.hide() });
}

/** The names to hide, before or during a meeting: also for what was heard and not sent yet. */
function setNames(text) {
  S.namesText = text;
  if (!running()) return;
  S.people.set(names(text));
  lines.map((t) => S.people.out(t));
  sendLayout();
}

/** Other cards: from the editor (id null: used without saving), picked in the form, or (tell: false) from Kriya. */
function useLayout(layout, id, tell = true) {
  for (const c of changedCards(S.layout, layout)) {
    delete S.cards[c];
    S.changed.add(c);
  }
  for (const c of Object.keys(S.cards)) if (!layout.cards.some((x) => x.id === c)) delete S.cards[c];
  S.layout = layout;
  $start.refresh();
  if (tell) sendLayout();
  if (id && !tell) S.layoutId = id;
  else if (id) {
    S.layoutId = id;
    api('/api/coach/prefs', { layoutId: id }, 'PUT').catch((e) => e.status !== 404 && toast(`The choice of layout was not saved: ${e.message}`, { status: 'warn' }));
  }
  paintLive();
}

async function start(engine) {
  S.engine = engine;
  S.error = '';
  S.errorEngine = false;
  S.layoutDue = false;
  S.people = new People().set(names(S.namesText));
  S.cards = {};
  S.changed.clear();
  S.sessionId = crypto.randomUUID();
  S.nudges = [];
  S.heard = [];
  S.note = '';
  S.coach = 'idle';
  lines.pending = [];
  lines.sent = [];
  lines.seq = 0;
  S.phase = 'starting';
  S.startedAt = Date.now();
  paintAll();
  $deck.querySelector('button')?.focus(); // the form is gone, and the focus with it
  try {
    await startAudio();
  } catch (e) {
    endSession();
    S.phase = 'setup';
    S.sessionId = '';
    const why = `The microphone could not start: ${e.message}. Allow Kriya to use the microphone and try again.`;
    fail(why);
    paintAll();
    throw new Error(why);
  }
  if (!send(startMsg())) fail('Not connected to Kriya yet: the session starts as soon as it is.');
  pushTimer = setInterval(() => push(false), S.interval * 1000);
  clockTimer = setInterval(() => (paintClock(), met()), 1000);
}

function push(now) {
  if (!S.sessionId || S.phase === 'paused' || refused()) return;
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
  if (refused()) return send({ type: 'session.stop', sessionId: S.sessionId }), endSession(), paintLive(); // nothing to wait for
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
  met();
  stopAudio();
  clearInterval(pushTimer);
  clearInterval(clockTimer);
  S.phase = 'ended';
}

// A window closed in a meeting: the session ends here (its note draft is in Settings → Meeting Coach → Sessions).
addEventListener('pagehide', () => {
  if (S.sessionId && running()) {
    push(false);
    send({ type: 'session.stop', sessionId: S.sessionId });
  }
});

let audioEl = null;
let spoken = null; // the update last read aloud: one line per update, however it comes (nudges or cards)
async function speakTop(top, seq) {
  if (!S.speak || !top || (seq && spoken === `${S.sessionId} ${seq}`)) return;
  spoken = `${S.sessionId} ${seq}`;
  try {
    const r = await panelFetch('/api/voice/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: back(top.text) }) });
    if (!r.ok) return;
    audioEl?.pause();
    audioEl = new Audio(URL.createObjectURL(await r.blob()));
    await audioEl.play();
  } catch {}
}

// ---------------------------------------------------------------- the packs (made in the chat), the saved choices

/** The layouts, the model for meetings and the shape saved in this Kriya (an older one has none: the defaults stay). */
async function loadChoices() {
  const [layouts, prefs] = await Promise.all([api('/api/coach/layouts').catch(() => null), api('/api/coach/prefs').catch(() => null)]);
  if (layouts?.layouts?.length) {
    S.layouts = layouts.layouts;
    const id = prefs?.layoutId ?? layouts.current;
    const l = S.layouts.find((x) => x.id === id) ?? S.layouts.find((x) => x.id === 'default') ?? S.layouts[0];
    if (S.phase === 'setup' && S.view === 'home') (S.layoutId = l.id), (S.layout = cleanLayout(l.layout));
  }
  if (!saved.orientation && prefs?.orientation === 'landscape') shape('landscape', false);
  paintSetup();
}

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

// ---------------------------------------------------------------- the page: made once, changed in place

const $say = h('p', { class: 'k-sr', role: 'status' }); // read out by a screen reader: which cards are new
const $err = h('p', { class: 'coach-err coach-wide', role: 'alert', hidden: true });
const $setup = h('section', { class: 'coach-form coach-wide', 'data-coach-setup': '' });
const $level = h('div', { class: 'coach-level coach-wide', 'aria-hidden': 'true' }, h('span'));
const $clock = h('span', { class: 'coach-clock', 'data-coach-clock': '' }, '00:00');
const $heard = h('ul', { class: 'coach-lines', 'data-coach-heard': '' });
const MET = 'kriya.coach.met'; // when a meeting last ran, in any window of this browser
const met = () => {
  try {
    localStorage.setItem(MET, String(Date.now()));
  } catch {}
};
/** The start screen may count down: the first time it is shown in this window, never right after a meeting. The computer's sound needs a click. */
const mayCount = () => S.phase === 'setup' && !S.sessionId && S.source === 'mic' && Date.now() - (Number(localStorage.getItem(MET)) || 0) > 120_000;
const $form = h('div', { class: 'coach-form-fields' });
const $start = startScreen({ api, start, mayCount, usesFiles: () => S.layout.cards.some((c) => c.sources.some((s) => s.path)) });
$setup.append($start, $form); // first: a countdown to the microphone must be in sight
const $share = shareSection(desk); // "Hide from screen sharing": in the form, and in the meeting
const $deck = createDeck({ onOpen: (id) => show('detail', id) });
const $detail = createDetail({ onBack: () => show('home') });
const $editor = createEditor({ api, filesWhy: () => $start.filesWhy(), onUse: useLayout, onClose: () => show('home'), onLayouts: (l) => ((S.layouts = l), l.some((x) => x.id === S.layoutId) || (S.layoutId = 'default')) });
for (const el of [$deck, $detail, $editor]) el.classList.add('coach-wide');

// The top: the name, the connection, the shape, the cards, the pin.
const $conn = h('span', { class: 'coach-conn' });
const $shape = segmented({ label: 'Window shape', name: 'orientation', size: 'sm', value: S.orientation, options: [{ value: 'landscape', title: 'Landscape: cards side by side', icon: 'columns-3' }, { value: 'portrait', title: 'Portrait: cards stacked', icon: 'rows-3' }], onChange: (o) => shape(o) });
const $edit = button({ label: 'Edit cards', variant: 'icon', size: 'sm', icon: 'pencil', attrs: { 'data-act': 'edit-cards' }, onClick: () => show('editor') });
const $pin = desk?.coachOnTop ? button({ label: 'Keep on top', variant: 'icon', size: 'sm', icon: 'pin', attrs: { 'data-act': 'on-top' }, onClick: () => ((S.onTop = !S.onTop), keep(), desk.coachOnTop(S.onTop), paintTop()) }) : null;
const $top = h('header', { class: 'coach-top' }, h('h1', {}, 'Meeting Coach'), $conn, h('span', { class: 'grow' }), $shape, $edit, $pin);

// The session: its state and buttons.
const $state = h('span', { class: 'coach-state' });
const act = (label, name, onClick, more = {}) => button({ label, size: 'sm', attrs: { 'data-act': name }, onClick, ...more });
const $now = act('Suggest now', 'now', () => push(true), { variant: 'primary', icon: 'sparkles' });
const $pause = act('Pause', 'pause', () => pause(), { icon: 'mic-off' });
const $resume = act('Resume', 'pause', () => resume(), { icon: 'play' });
const $stop = act('Stop', 'stop', () => stop(), { variant: 'danger-quiet', icon: 'circle-stop' });
const $bar = h('div', { class: 'coach-bar' }, $state, $clock, h('span', { class: 'grow' }), $now, $pause, $resume, $stop);

// Under the cards: the note draft, the nudges with the questions to Kriya, what was heard, the names to hide.
const $note = h('div', { class: 'coach-wide', 'data-coach-note': '', hidden: true });
const $nudgeList = h('ul', { class: 'coach-nudges' });
const $nudges = h('section', { class: 'coach-wide coach-more', hidden: true }, h('h2', {}, 'Suggestions and answers from Kriya'), $nudgeList);
const $heardNone = h('p', { class: 'coach-empty' }, 'Nothing yet.');
const $heardBox = disclosure({ summary: 'What it heard', attrs: { class: 'coach-wide' } }, $heard, $heardNone);
const HIDE_HINT = 'Kriya gets [Person A], [Person B]… instead, also for names inside your files and context pack. The names show only here. A name spelled another way is not found: add that spelling too.';
const $liveNames = h('input', { class: 'k-input', type: 'text', maxlength: '600', name: 'live-names', placeholder: 'Names, with commas between them', onchange: (e) => (setNames(e.target.value), toast('Names to hide changed.')) });
const $namesBox = disclosure({ summary: 'Names to hide', attrs: { class: 'coach-wide' } }, field({ label: 'Names to hide', hint: HIDE_HINT, control: $liveNames }));

const $live = h('section', { class: 'coach-live', 'data-coach-live': '' }, $bar, $level, $note, $deck, $nudges, $heardBox, $namesBox);
$root.replaceChildren($top, $err, $live, $detail, $editor, $setup, $say);

const swapText = (el, node) => el.firstChild?.isEqualNode(node) || el.replaceChildren(node);

function paintTop() {
  const c = S.connected ? chip('Connected to Kriya', 'ok', { dot: true }) : chip('Connecting…', 'off', { dot: true });
  c.dataset.coachConn = S.connected ? 'on' : 'off';
  swapText($conn, c);
  if ($pin) {
    $pin.setAttribute('aria-pressed', String(S.onTop));
    $pin.title = S.onTop ? 'Stop keeping on top' : 'Keep on top';
    $pin.setAttribute('aria-label', $pin.title);
  }
  if (($err.dataset.text ?? '') === `${S.errorEngine} ${S.error}`) return;
  $err.dataset.text = `${S.errorEngine} ${S.error}`;
  $err.hidden = !S.error;
  $err.replaceChildren(...[S.error, S.errorEngine ? button({ label: 'Use Same as Kriya', size: 'sm', attrs: { 'data-act': 'engine-same' }, onClick: useKriyaEngine }) : null].filter(Boolean));
}

/** Landscape (cards side by side) or portrait (stacked): the page, the desktop app's window or the pop-up, and saved. */
function shape(o, save = true) {
  S.orientation = o;
  $shape.value = o;
  document.body.dataset.orientation = o;
  if (desk?.coachOrientation) desk.coachOrientation(o);
  else if (save && !desk && window.name === 'kriya-meeting-coach') {
    const { width, height } = popupSize(o);
    window.resizeTo(width + (window.outerWidth - window.innerWidth), height + (window.outerHeight - window.innerHeight));
    // Keep it on the screen: a strip opened where the narrow window was would run off the right edge.
    window.moveTo(Math.max(0, Math.min(window.screenX, screen.availWidth - width)), Math.max(0, Math.min(window.screenY, screen.availHeight - height)));
  }
  if (!save) return;
  keep();
  api('/api/coach/prefs', { orientation: o }, 'PUT').catch(() => {}); // this window remembers it by itself too
}

let homeScroll = 0;
let editFrom = null;
/** The cards (home), one card's details, or the editor. The focus goes along, and comes back to where it was. */
function show(view, id) {
  const from = S.view;
  if (view === from && view !== 'home') return;
  if (from === 'home') homeScroll = scrollY;
  if (view === 'editor') editFrom = document.activeElement; // before its button hides
  S.view = view;
  paintLive();
  if (view === 'detail') {
    S.detailId = id;
    $detail.show(S.layout.cards.find((c) => c.id === id), S.cards[id], { on: running(), changed: S.changed.has(id) });
    scrollTo(0, 0);
    return $detail.focusBack();
  }
  if (view === 'editor') {
    scrollTo(0, 0);
    return $editor.open({ layouts: S.layouts, id: S.layoutId, layout: S.layout });
  }
  scrollTo(0, homeScroll);
  if (from === 'detail') $detail.close(), $deck.focus(S.detailId);
  if (from === 'editor') (editFrom?.isConnected && editFrom.checkVisibility() ? editFrom : $edit).focus();
}
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && S.view === 'detail' && !e.defaultPrevented && !document.querySelector('dialog[open]')) show('home');
});

let setupKey = '';
let ready = false; // the packs, cards and choices are read: a meeting may start
let shownFor = ''; // the phase the start screen was opened for
function paintSetup() {
  $setup.hidden = S.view !== 'home' || (S.phase !== 'setup' && S.phase !== 'ended');
  if (S.phase !== 'setup' && S.phase !== 'ended') shownFor = '';
  if ($setup.hidden) return;
  if (shownFor !== S.phase && ready) {
    // Back at the form: another meeting, or a start that failed.
    $start.label(S.phase === 'ended' ? 'Start another session' : 'Start the coach');
    $start.show();
  }
  if (ready) shownFor = S.phase;
  // Drawn again only when what it lists changed: something that arrives late never takes a field's focus.
  const key = JSON.stringify([S.phase, $share.parentElement === $form, S.packs, S.layouts.map((l) => [l.id, l.name]), S.layoutId, S.layout]);
  if (key === setupKey) return;
  setupKey = key;
  const at = $setup.contains(document.activeElement) ? document.activeElement.name || document.activeElement.dataset.act : null;
  const sel = h('select', { class: 'k-input', name: 'pack', 'data-coach-pack': '', onchange: (e) => ((S.packId = e.target.value), keep()) },
    h('option', { value: '' }, 'No context pack'),
    S.packs.map((p) => h('option', { value: p.id, selected: p.id === S.packId }, `${p.name}${p.meetingType ? ` · ${p.meetingType}` : ''}`)));
  const refresh = button({ label: 'Refresh the packs', variant: 'icon', icon: 'refresh-cw', attrs: { 'data-act': 'refresh-packs' }, onClick: () => loadPacks().then(() => toast(`${S.packs.length} context pack${S.packs.length === 1 ? '' : 's'}`)) });
  const title = h('input', { class: 'k-input', type: 'text', name: 'title', maxlength: '80', placeholder: 'e.g. Acme renewal call', value: S.title, oninput: (e) => (S.title = e.target.value) });
  const who = h('input', { class: 'k-input', type: 'text', name: 'names', maxlength: '600', placeholder: 'e.g. Asha, Ravi Kumar, Acme', value: S.namesText, oninput: (e) => setNames(e.target.value) });
  const own = !S.layouts.some((l) => l.id === S.layoutId && JSON.stringify(cleanLayout(l.layout)) === JSON.stringify(S.layout));
  const cards = h('select', { class: 'k-input', name: 'layout', 'data-coach-layout': '', onchange: (e) => {
    const l = S.layouts.find((x) => x.id === e.target.value);
    if (l) useLayout(cleanLayout(l.layout), l.id);
  } },
    own ? h('option', { value: '', selected: true }, 'Not saved: this time only') : null,
    S.layouts.map((l) => h('option', { value: l.id, selected: !own && l.id === S.layoutId }, l.id === 'default' ? 'Default' : l.name)));
  $form.replaceChildren(...[
    S.phase === 'ended' ? null : h('p', { class: 'coach-hint coach-wide' }, 'Listens to your meeting and keeps a few cards up to date: what to ask, terms explained, what to be careful about.'),
    field({ label: 'Context pack', hint: 'Make one in the chat: “I’m meeting a client tomorrow… make a context pack”.', control: h('div', { class: 'coach-pack-row' }, sel, refresh) }),
    field({ label: 'Cards', hint: S.layout.cards.map((c) => c.title).join(' · '), control: h('div', { class: 'coach-pack-row' }, cards, button({ label: 'Edit', icon: 'pencil', attrs: { 'data-act': 'setup-edit-cards' }, onClick: () => show('editor') })) }),
    field({ label: 'Meeting', optional: true, control: title }),
    field({ label: 'Listen to', control: segmented({ label: 'Listen to', name: 'source', value: S.source, options: [{ value: 'mic', label: 'Microphone' }, { value: 'both', label: 'Mic + call sound' }], onChange: (v) => ((S.source = v), keep()) }), hint: 'Mic + call sound: for an online call, your microphone is “Me” and the computer’s sound is “Them”.' }),
    field({ label: 'Update every', control: segmented({ label: 'Update every', name: 'interval', value: S.interval, options: INTERVALS.map((s) => ({ value: s, label: `${s / 60} min` })), onChange: (v) => ((S.interval = v), keep()) }) }),
    $share,
    disclosure({ summary: 'Privacy and voice' },
      field({ label: 'Names to hide', optional: true, hint: HIDE_HINT, control: who }),
      toggle({ label: 'Read the newest suggestion aloud (headphones)', checked: S.speak, name: 'speak', onChange: (v) => ((S.speak = v), keep()) })),
  ].filter(Boolean));
  if (at) ($setup.querySelector(`[name="${at}"]`) ?? $setup.querySelector(`[data-act="${at}"]`))?.focus();
}

function paintClock() {
  $clock.textContent = mmss(elapsed());
}
function paintLevel(rms) {
  $level.firstChild.style.width = `${Math.min(100, Math.round(rms * 600))}%`;
}

function paintHeard() {
  const end = $heard.scrollHeight - $heard.scrollTop - $heard.clientHeight < 24; // reading further up: it stays there
  $heard.replaceChildren(...S.heard.slice(-40).map((l) => h('li', {}, h('span', { class: 'who' }, `${mmss(l.t)} ${l.speaker === 'me' ? 'Me' : 'Them'}`), l.text)));
  $heardNone.hidden = !!S.heard.length;
  if (end) $heard.scrollTop = $heard.scrollHeight;
}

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

function paintDeck() {
  $deck.paint(S.layout, S.cards, { on: running(), changed: S.changed });
}

let drawnNote = '';
function paintLive() {
  paintSetup();
  document.body.dataset.view = S.view;
  $detail.hidden = S.view !== 'detail';
  $editor.hidden = S.view !== 'editor';
  $edit.hidden = S.view === 'editor';
  const on = running();
  document.body.dataset.session = S.phase === 'setup' ? 'off' : on ? 'on' : 'over';
  $live.hidden = S.phase === 'setup';
  if ($live.hidden) return;
  const [words, tone] = { starting: ['Starting…', 'neutral'], live: S.coach === 'thinking' ? ['Updating…', 'ok'] : ['Listening', 'ok'], paused: ['Paused', 'warn'], stopping: ['Writing the note draft…', 'neutral'], ended: ['Session ended', 'neutral'] }[S.phase];
  swapText($state, chip(words, tone, { dot: on }));
  const had = document.activeElement;
  $now.hidden = $stop.hidden = !on;
  $now.disabled = S.phase !== 'live';
  $pause.hidden = !on || S.phase === 'paused';
  $pause.disabled = S.phase === 'starting';
  $resume.hidden = S.phase !== 'paused';
  if (had === $pause && $pause.hidden && on) $resume.focus();
  if (had === $resume && $resume.hidden && on) $pause.focus();
  $level.hidden = !on;
  const home = S.view === 'home';
  $deck.hidden = !home;
  $note.hidden = !home || !S.note;
  if (S.note !== drawnNote) {
    drawnNote = S.note;
    $note.replaceChildren(h('div', { class: 'coach-row' }, h('h2', { class: 'grow', tabindex: '-1' }, 'Note draft'), copyButton({ text: S.note })), h('pre', { class: 'coach-note' }, S.note));
  }
  $nudges.hidden = !home || !S.nudges.length;
  S.nudges.forEach((n) => (n.key ??= crypto.randomUUID()));
  keyed($nudgeList, S.nudges, { key: (n) => n.key, create: nudgeEl, update: (el, n) => void el.classList.toggle('old', !!n.old) });
  if (S.phase === 'ended' && home && document.activeElement === document.body) (S.note ? $note.querySelector('h2') : $deck.querySelector('button'))?.focus();
  $heardBox.hidden = !home;
  $namesBox.hidden = !home || !on;
  if (on && $share.parentElement !== $live) $live.append($share); // the form, which had it, is away in a meeting
  if ($live.contains($share)) $share.classList.toggle('coach-away', !home);
  if (document.activeElement !== $liveNames) $liveNames.value = S.namesText;
  if (home) paintDeck();
  paintHeard();
}

function paintAll() {
  paintTop();
  paintLive();
}

shape(S.orientation, false);
paintAll();
connect();
void Promise.all([loadPacks(), loadChoices()]).then(() => ((ready = true), paintSetup()));
setInterval(() => ($deck.tick(), S.view === 'detail' && $detail.tick()), 10_000);
if (desk?.coachOnTop) desk.coachOnTop(S.onTop);
