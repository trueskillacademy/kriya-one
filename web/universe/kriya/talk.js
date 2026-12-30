// Talking and typing to Kriya in the OS view: the microphone (web/companion/listening.js), the three ways to talk, the keys,
// the clicker, reading a reply aloud, and the requests to the server (server/universe.ts). One of these per page, whatever
// is drawn: the window on a computer, the conversation and the round button on a phone (window.js).
import { bridgeTv, clickerFromHost, initClicker, onClickerPins } from '/ui/clicker.js';
import { createMusicVolume } from '/ui/clickervolume.js';
import { earView, meaning } from '/ui/companion/companionlib.js';
import { UNCLEAR, wireListening } from '/ui/companion/listening.js';
import { readCueSettings } from '/ui/cue.js';
import { onDeskAction } from '/ui/desk.js';
import { dictateAction, dictationHas, initDictate, isDictatePhrase, openDictation, stopDictating, watchLive } from '/ui/dictate.js';
import { onScreen } from '/ui/onscreen.js';
import { activeReport } from '/ui/panelactive.js';
import { denyBody } from '/ui/pendingapprovals.js';
import { saveTv, tvParam, tvSaved } from '/ui/tvchoice.js';
import { cued, nothingStarts, turnStarted, wireTurnCues } from '/ui/turncues.js';
import { sendSendsRecording } from '/ui/voiceprefs.js';
import { api, ORIGIN } from '/ui/app/api.js';
import { onAppMic } from '/ui/app/appmic.js';
import { gist } from '/ui/app/dom.js';
import { isSpeaking, onHandsFree, onSpeaking, onTake, onVoice, repeatSpoken, setLastSpoken, speak, stopListening, stopSpeaking, voice } from '/ui/voice.js';
import { approvalFromChat, clickerApprove, clickerChanges, couldMean, initVoiceApprovals } from '/ui/voiceapprove.js';
import { initVoiceFailed } from '/ui/voicefailed.js';
import { createFeed } from './feed.js';
import { talkIs, talkNow } from './talknow.js';
import { DISCARD, isBusy, readsHere, spokenWords, voiceView } from './rules.js';
import { osUpdates } from './updates.js';
import { wireVoiceOnly } from './voiceonly.js';

const KEY = 'kriya-os-talk';
const shell = window.kriyaUniverse ?? null; // the desktop app around the page; none in a browser

/** Is the keyboard in something that takes text? Then Space is a space. */
export const typing = (a = document.activeElement) => !!a && (a.matches('textarea, select, iframe, [role="textbox"]') || a.isContentEditable || (a.matches('input') && !['button', 'checkbox', 'radio', 'range', 'submit'].includes(a.type)));

export function talkFor(desk) {
  return talkNow() ?? talkIs(createTalk(desk));
}

function createTalk(desk) {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(KEY)) ?? {};
    } catch {
      return {};
    }
  })();
  const keep = (patch) => {
    Object.assign(saved, patch);
    try {
      localStorage.setItem(KEY, JSON.stringify(saved));
    } catch {}
  };
  const painters = new Set();
  const paint = () => {
    if (L.live) L.draft = L.live;
    else if (!L.take && !L.gotIt && !L.sending) L.draft = '';
    painters.forEach((f) => f());
  };
  const feed = createFeed(desk);
  // Hands-free begins muted. It listens by itself only where the person left it listening and this page may use the
  // microphone already (as Classic's hands-free does), see the end of this function.
  const L = {
    step: 'session', way: ['hands', 'hold', 'press'].find((w) => w === (desk.osPrefs?.get().talk ?? saved.way)) ?? 'hold', muted: false,
    mic: 'off', micLabel: '', hold: null, app: null, other: false, otherSays: 'Kriya listens in another window.', away: null, closing: false, take: false,
    heard: '', live: '', draft: '', gotIt: false, // draft: the words of the sentence so far, until it is a message
    note: '', measured: false, sending: 0, // measured: the room was, just now
    speaking: false, aloud: saved.aloud !== false, phone: !!desk.phone,
  };
  if (L.way === 'hands') L.muted = true;
  const offPhone = desk.on('phone', () => ((L.phone = !!desk.phone), paint()));
  let S = null; // the server's state (server/universe.ts state)
  let askAt = Infinity;
  let workedAt = 0; // when a request from the OS view was last seen running
  // What hands-free hears, on the bars of every round button there is (window.js draws them).
  const meter = { children: [1, 2, 3, 4].map((n) => ({ style: { setProperty: (k, v) => document.querySelectorAll(`.k-lv i:nth-child(${n})`).forEach((i) => i.style.setProperty(k, v)) } })) };

  const { ear, ways, oneListener, recalibrate, began } = wireListening(L, { paint, note: (t) => note(t), sentence: (t, take) => sentence(t, take), label: 'Kriya', kind: 'universe', meter, keepFailed: true, asClassic: true });
  ways.set(L.way);
  if (L.muted) ear.set('muted', true);

  function note(text) {
    L.note = text;
    paint();
    clearTimeout(note.t);
    if (text) note.t = setTimeout(() => L.note === text && note(''), 6000 + text.length * 40);
  }

  // The end of the measuring is told, for a moment.
  onHandsFree((h) => {
    if (h.phase === 'listening' && h.on) (L.measured = true), clearTimeout(measuredT), (measuredT = setTimeout(() => ((L.measured = false), paint()), 2500));
    else L.measured = false;
    paint();
  });
  let measuredT = 0;

  // ---- what the server says
  const mine = new Set(); // the requests sent from this page
  let over = null; // the word about Kriya that was about work which is over by now
  const master = () => (feed.master && feed.master === over ? { ...over, status: 'idle' } : feed.master);
  function take(s) {
    if (!s || typeof s.rev !== 'number' || (S && S.boot === s.boot && s.rev < S.rev)) return;
    if (s.ask?.id !== S?.ask?.id) (askAt = s.ask ? performance.now() : Infinity), s.ask && S && L.note && note('');
    // Its work here is over: what it told last about being busy was about that. The next word from it says more.
    // Only for a moment: it tells of a change only, so when it went straight on with something else, no word comes.
    if (S?.phase === 'working' && s.phase !== 'working' && master()?.status === 'working') (over = feed.master), setTimeout(() => ((over = null), paint()), 1500);
    // Several requests that waited begin as one job, under the first one's id: one of them was from this page.
    const waited = S?.waiting?.some((r) => mine.has(r.id));
    if (waited && s.phase === 'working' && s.job?.here && !mine.has(s.job.id) && !(s.waiting ?? []).some((r) => mine.has(r.id))) mine.add(s.job.id);
    if (S?.job?.state === 'running' || s.job?.state === 'running') workedAt = Date.now();
    S = s;
    paint();
  }
  const refresh = () => desk.api('/api/universe/state').then(take, () => {});
  const off = desk.on('state', (s) => (s?.phase ? take(s) : void refresh()));
  void refresh();
  // Where the person is now, for the server: a result they wait for is said there, and a clicker's press goes there.
  const report = activeReport({ api, seen: () => onScreen() && !L.closing });
  const heardOf = [desk.on('touched', () => report()), onClickerPins(() => report(true))];
  const hear = (target, types, f) => types.forEach((t) => (target.addEventListener(t, f, { passive: true }), heardOf.push(() => target.removeEventListener(t, f))));
  hear(window, ['focus', 'blur'], () => setTimeout(report, 0));
  hear(window, ['storage'], (e) => (report(), e.key?.startsWith('upa.cue') && readCueSettings())); // Settings, in a frame or another window, chose a machine's clicker
  hear(document, ['visibilitychange'], () => report());
  let wasFocus = null; // back in the window while an app's frame has the keyboard: told by the pointer
  hear(document, ['pointerover'], () => document.hasFocus() !== wasFocus && ((wasFocus = !wasFocus), report()));
  const post = async (path, body = {}) => {
    const r = await desk.api(`/api/universe/${path}`, { method: 'POST', body });
    if (r?.state) take(r.state);
    return r;
  };
  const ask = (path, body) => post(path, body).catch((e) => (note(plainError(e)), null));
  const plainError = (e) => (e?.code || e?.status ? String(e.error ?? e.message) : 'Kriya didn’t answer. Try again.');

  // ---- a request
  let spokenTurn = false; // the last thing from this page was said by voice: what comes of it is said too
  let lastSent = 0;
  const conversation = (byVoice) => ((spokenTurn = byVoice), (lastSent = Date.now()));
  let gaveUp = 0; // Stop while a message was still on its way: it is not tried again
  /**
   * Sent once, however often it has to be tried: the server counts an id once. Resolves false when it was refused.
   * o: { files: [{ path, name }], take: the recording it was said in (sent again, it is still one message) }
   */
  async function say(text, via = 'typed', o = {}) {
    if (!String(text ?? '').trim() && !o.files?.length) return false;
    const landed = {};
    const p = deliver(text, via, o, landed);
    // The beeps after it (web/turncues.js). Not taken is an error there, not here; a recording says so itself (onTake).
    const beeps = cued(p.then((ok) => ok || (o.take ? (landed.nothing = true) : Promise.reject(new Error('not taken')))), via === 'voice').catch(() => {});
    const ok = await p;
    await beeps;
    if (landed.nothing) nothingStarts();
    else if (landed.joins) turnStarted();
    return ok;
  }
  async function deliver(text, via, { files = [], take: from = '' }, landed) {
    const said = String(text ?? '').trim();
    if (via === 'typed') stopSpeaking();
    conversation(via === 'voice');
    note('');
    L.sending++;
    paint();
    const id = from || crypto.randomUUID();
    mine.add(id);
    const until = gaveUp;
    try {
      for (let i = 0; i < 4; i++) {
        try {
          const busy = feed.busy;
          const r = await post('say', { text: said, id, via, ...(files.length ? { attachments: files.map((a) => ({ path: a.path, name: a.name })) } : {}), ...(from ? { take: from } : {}) });
          if (r.act) act(r.act);
          else if (r.how === 'small' && r.stopped === false) note('Nothing is running.');
          else if (r.how === 'small' && r.done === false) note(r.title);
          if (r.how === 'small' || r.how === 'duplicate') landed.nothing = true;
          else if (r.how === 'started' && busy) landed.joins = true; // the turn that runs takes it: no other one starts for it
          return true;
        } catch (e) {
          if (e?.code || e?.status) return note(plainError(e)), false;
          await new Promise((r) => setTimeout(r, 700 * (i + 1)));
          if (until !== gaveUp) return note('Not sent.'), false;
        }
      }
      note('That did not reach Kriya. Try again.');
      return false;
    } finally {
      L.sending--;
      paint();
    }
  }
  /** A small thing that is only about the screen. */
  function act(a) {
    if (a.do === 'open') desk.openApp(a.app, a.tab ? { tab: a.tab } : {});
    else if (a.do === 'close') (a.app ?? desk.front()?.id) && desk.closeApp(a.app ?? desk.front().id);
    else if (a.do === 'next') {
      const open = desk.apps().filter((x) => x.open);
      const i = open.findIndex((x) => x.front);
      if (open.length) desk.openApp(open[(i + a.by + open.length) % open.length].id);
    }
  }
  // ---- approvals by voice and by the clicker (web/voiceapprove.js, as in Classic): the one on the screen, the one that was
  // named, or the only one that waits; never a guess, and never one that came after the person began to speak.
  const knownAt = new Map(); // approval → when this page first heard of it (0: it was there before)
  const known = (first) => {
    for (const a of feed.pending()) if (!knownAt.has(a.id)) knownAt.set(a.id, first ? 0 : performance.now());
  };
  const onDesk = () => (L.full ? null : desk.canvasItem?.() ?? null);
  let next = null; // what the next sentence is for: { at, deliver(text) → what is told }
  const NEXT_MS = 10_000; // hands-free: it has to begin within this
  function listenFor(says, deliver) {
    if (L.way === 'hands' && L.muted) mute(false);
    next = { at: performance.now(), deliver };
    if (L.way === 'hands') note(`${says}.`);
    else if ((L.asks = says), !begin()) listenDone();
    paint();
  }
  const listenDone = () => ((next = null), (L.asks = ''));
  /**
   * The clicker's double press: the answer to what waits for one, or something about the page or the app that is on the
   * screen, as in Classic; else it talks. With both, a clear decision is the answer and all else is about the page.
   */
  function answer() {
    const waits = feed.pending();
    const at = onDesk();
    const item = at && !waits.some((a) => a.itemId === at) ? feed.canvas.items.find((i) => i.id === at) : null;
    if (L.take || voice.state !== 'idle' || S?.ask || (!waits.length && !item)) return toggle();
    const ids = new Set(waits.map((a) => a.id));
    const how = 'Say “approve”, or “request changes” and what to change';
    const about = item && `About “${gist(item.title)}”`;
    listenFor(!waits.length ? about : item ? `${about}, or “approve”` : how, async (said) => {
      const only = (a) => ids.has(a.id);
      const r = await approvalFromChat(said, { only });
      if (r) return ''; // it has said so itself (tell)
      if (item) {
        await cued(desk.api(`/api/canvas/${encodeURIComponent(item.id)}/send`, { method: 'POST', body: { text: said, voice: true } }), true);
        return `Sent about ${item.title}.`;
      }
      return feed.pending().some(only) ? `Nothing was decided. ${how}.` : 'That was decided already.';
    });
  }
  /** A question of an app is answered in the window, where its words are: never by the clicker, and no other one meanwhile. */
  const pressed = (f) => () => (S?.ask ? note('Click it in Kriya’s window.') : f());

  /** What was said. Stop, and the answer to a question on the screen, never go to a model. */
  const wasSaid = new Set(); // recordings that got as far as a message: sent again, they are that message
  async function sentence(said, take) {
    heard = true;
    if (take && wasSaid.has(take)) return spoken(said, take);
    if (ways.shut() && !L.muted) return ''; // muted: it was said before that
    if (isDictatePhrase(said)) return listenDone(), note(''), void openDictation(), '';
    const to = next && began() >= next.at - 300 && (L.way !== 'hands' || began() - next.at < NEXT_MS) ? next : null;
    if (to || (next && performance.now() - next.at > NEXT_MS)) listenDone();
    const m = meaning(said, { ask: S?.ask, askAt, began: began(), phase: S?.phase });
    if (m.do === 'note') return note(m.text || UNCLEAR), '';
    note('');
    if (m.do === 'stop') void stop();
    else if (m.do === 'answer') void ask('answer', { id: m.id, yes: m.yes, via: 'voice', said });
    else {
      const words = (e) => String(e.message ?? e);
      if (to) {
        conversation(true);
        const t = await to.deliver(said).catch(words);
        if (t) note(t);
        return '';
      }
      const late = (a) => (knownAt.get(a.id) ?? Infinity) > began();
      if (feed.pending().some(late) && couldMean(said, feed.pending().filter(late))) return note('That came before the question. Say it again.'), '';
      let wrong = '';
      const r = await approvalFromChat(said).catch((e) => (wrong = words(e)));
      if (r) wrong && note(wrong), conversation(true);
      else if (desk.sayTo?.(said)) note('That went to the review in front.');
      else return spoken(said, take);
    }
    return '';
  }
  /**
   * To Kriya, with the files that wait in the box, and with the text in it when Send ended the recording: one message.
   * Not taken: the recording is kept, with Resend (web/voicefailed.js), and the rest is back in the box.
   */
  async function spoken(said, take) {
    if (take) wasSaid.add(take);
    const took = await Promise.all(boxes.map((b) => b.take()));
    const files = took.flatMap((t) => t.files);
    if (await say([...took.map((t) => t.text), said].filter(Boolean).join('\n\n'), 'voice', { files, take })) return '';
    boxes.forEach((b, i) => b.back(took[i]));
    throw new Error(L.note || 'That did not reach Kriya.');
  }
  // The message boxes (composer.js): { take() → { files, text }, back({ files, text }) }. A page has the window's and the
  // phone's, one of them on the screen; what waits in either goes along.
  const boxes = [];
  async function stop() {
    updates.stop();
    stopSpeaking();
    gaveUp++;
    const r = await ask('stop');
    if (r && !r.stopped) note('Nothing is running.');
  }
  const decide = (yes) => S?.ask && ask('answer', { id: S.ask.id, yes, via: 'click' });
  /** Kriya's other questions (publishing, a worker's), as on their cards in Classic. */
  const approve = (id, yes) => desk.api(`/api/approvals/${id}`, { method: 'POST', body: yes ? { decision: 'approve', comment: null } : denyBody() }).catch((e) => note(plainError(e)));
  initVoiceApprovals({
    api: (path, body) => desk.api(path, body === undefined ? {} : { method: 'POST', body }), sent: cued, pending: feed.pending, focusedItemId: onDesk,
    speak, speakOn: () => L.aloud && !L.paused, toast: note, voiceTurn: () => conversation(true),
    startListening: ({ deliver }) => listenFor('Say what should change', deliver),
  });

  // What could not be written down or sent: at the end of the conversation, with Resend, as in Classic.
  // Sent again later it is only words for Kriya: a late “yes” answers nothing that came since.
  initVoiceFailed({ api, toast: note, rerender: paint, own: (r) => (r.kind === 'universe' ? spoken : null) });

  // ---- reading a reply aloud
  let early = '';
  let loaded = false;
  // Another window has the microphone (L.other): only what the server sends to this one is said here.
  const canRead = (m) => L.aloud && !L.paused && (!L.other || !!m.meta?.origin) && !lent && !L.closing && document.visibilityState !== 'hidden';
  const forHere = (m) => readsHere(m, S, { me: ORIGIN, spoken: spokenTurn, mine: mine.has(S?.job?.id), works: S?.job?.state === 'running' || Date.now() - workedAt < 5000, focused: document.hasFocus(), lastSent, now: Date.now(), windowMs: (feed.config?.replyWindow ?? 60) * 1000 });
  feed.on((what, x) => {
    if (what === 'open') report(true);
    if (what === 'turn') turnStarted();
    if (what === 'desk') void deskAction(x);
    if (what !== 'busy' && what !== 'early') known(!loaded), (loaded = feed.loaded);
    if (what === 'early' && canRead(x) && (S?.job?.state === 'running' || x.meta?.origin) && forHere({ role: 'assistant', text: x.say, meta: x.meta })) (early = x.say), void speak(x.say);
    if (what === 'new' && x.role === 'user') L.draft = L.live;
    if (what === 'new' && forHere(x)) {
      const words = spokenWords(x, gist);
      if (x.role === 'assistant') setLastSpoken(words);
      if (x.meta?.awaited === 'spoken') spokenTurn = true; // the conversation goes on here
      if (early !== words && canRead(x)) void speak(words);
      if (x.role === 'assistant') early = '';
    } else if (what === 'new' && x.role === 'assistant' && x.meta?.origin && x.meta.say) setLastSpoken(x.meta.say); // another window or device says it: Repeat says it here
    if (what === 'clicker') clickerFromHost(x.ev, { machine: x.machine, label: x.label, mine: !x.to || x.to === ORIGIN, ...(x.route !== undefined ? { route: x.route } : {}) });
    paint();
  });
  onSpeaking?.((on) => ((L.speaking = on ?? isSpeaking()), paint()));
  // What Kriya said by herself: it waits in a pill, or is read when nobody talks (updates.js).
  const updates = osUpdates({ desk, L, feed, working: () => S?.phase === 'working', typing, paint });
  painters.add(updates.look);

  wireTurnCues({ toast: note });

  // ---- the UPA Desk pauses (desk.pause, web/desk.js): not a sound and no microphone here until it goes on.
  async function deskAction(e) {
    const pad = e.args && typeof e.args === 'object' && 'gamepad' in e.args ? (await import('/ui/gamepad.js')).setPadEnabled : undefined;
    await onDeskAction(e, { post: (body) => desk.api('/api/desk/result', { method: 'POST', body }).catch(() => {}), pause, resume, gamepad: pad });
  }
  function pause() {
    if (L.paused) return;
    L.paused = true;
    ways.cancel();
    if (voice.state !== 'idle' && voice.target?.kind === 'universe') void stopListening(false);
    ear.set('paused', true);
    updates.stop();
    stopSpeaking();
    note('Paused.');
  }
  function resume() {
    if (!L.paused) return;
    L.paused = false;
    ear.set('paused', false);
    note('');
    updates.schedule();
  }

  // ---- the two actions every button, key and clicker does
  let wake = false;
  function down() {
    if (dictationHas()) return;
    if (L.muted) return (wake = true), mute(false);
    wake = false;
    if (L.way === 'hands') return mute(true);
    if (L.way === 'press' && L.take) return end();
    begin();
  }
  function up() {
    if (L.way === 'hold' && !wake) end();
    wake = false;
  }
  /** For what has no "let go": the clicker, and the shortcut that works everywhere. */
  function toggle() {
    if (dictationHas()) return;
    if (L.muted || L.way === 'hands') return mute(!L.muted);
    if (L.take) end();
    else begin();
  }
  function begin() {
    if (L.paused) return note('Paused.'), false;
    stopSpeaking();
    if (ways.start()) return true;
    const why = ways.shut();
    if (why && why !== 'muted') note(earView(L).heard);
    return false;
  }
  function end() {
    if (!ways.end()) note(L.phone ? 'Hold the button while you talk.' : 'Hold it while you talk.');
  }
  const cancel = () => ways.discard();
  /**
   * Send, while a recording runs: it ends at once and goes to Kriya. over(nothing): when that is done; nothing: there was
   * nothing said in it. False: nothing is being recorded (or Settings → Voice says that Send does not send recordings).
   */
  let ended = null;
  let heard = false; // the recording came to something: words, or a recording that is kept, or it was called off
  const recording = () => voice.state === 'rec' && voice.target?.kind === 'universe' && sendSendsRecording();
  function finish(over) {
    if (!recording()) return false;
    heard = false;
    if (!ways.finish()) return false;
    ended = over;
    return true;
  }
  onTake((what) => {
    if (what === 'failed' || what === 'cancelled') (heard = true), listenDone(); // sent again later, it is only words
  });
  onVoice((v) => {
    if (v.state === 'idle' && next && L.way !== 'hands') listenDone(); // nothing was heard: the next sentence is not meant for it
    if (v.state !== 'idle' || !ended) return;
    const f = ended;
    ended = null;
    f(!heard);
  });
  /** On: what is being said is sent first. */
  function mute(on) {
    if (on) stopSpeaking();
    else ways.cancel();
    L.muted = on;
    if (L.way === 'hands' && !lentWay) keep({ open: !on });
    if (on) L.live = '';
    note('');
    ways.mute(on);
    paint();
  }
  // Voice-only mode takes a way to talk for as long as it is open: not a choice, so it is not kept.
  let lentWay = null; // { way, muted }: as it was
  function borrow(w) {
    if (!w && !lentWay) return;
    const was = lentWay;
    lentWay ??= { way: L.way, muted: L.muted };
    L.way = w ?? was.way;
    ways.set(L.way);
    if (L.muted !== (w ? false : was.muted)) mute(!L.muted);
    if (!w) lentWay = null;
    paint();
  }
  function setWay(w) {
    if (lentWay) return void ((lentWay.way = w), (lentWay.muted = false), keep({ way: w }), desk.osPrefs?.keep('talk', w)); // counts when that is closed
    if (w === L.way) return L.muted && mute(false);
    L.way = w;
    keep({ way: w });
    desk.osPrefs?.keep('talk', w);
    ways.set(w);
    mute(false); // chosen by a click: hands-free starts to listen with it
  }

  // ---- keys: Space while nothing takes text, and Ctrl+Alt+K everywhere in the page
  const menuOpen = () => !!document.querySelector('dialog[open], [role="menu"]:not([hidden]), .kw-pop');
  let space = false;
  let walks = false; // the focus was last moved with the keyboard, not by a click
  addEventListener('pointerdown', () => (walks = false), true);
  let combo = false;
  const K = (e) => e.code === 'KeyK' && e.ctrlKey && e.altKey && !e.metaKey;
  /** From the desk too: an app's frame hands over the keys that are the desk's. */
  function key(e, isDown) {
    if (!isDown) return combo && ((combo = false), up()), undefined;
    if (!combo) (combo = true), down();
  }
  addEventListener('keydown', (e) => {
    if (e.isTrusted === false || dictationHas()) return; // secure dictation has the keys (web/dictate.js)
    if (e.key === 'Tab' || e.key.startsWith('Arrow')) walks = true;
    if (K(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) key(e, true);
      return;
    }
    if (e.code === 'Space' && !e.ctrlKey && !e.altKey && !e.metaKey && !typing() && !document.querySelector('dialog[open], [role="menu"]:not([hidden])')) {
      // Someone who walks with the keyboard presses the button they are on; after a click on a button, Space talks.
      if (!space && walks && document.activeElement?.matches(':is(button, a, [role="tab"], summary, [tabindex="0"]):not(.k-orb)')) return;
      e.preventDefault();
      if (!e.repeat && !space) (space = true), down();
      return;
    }
    if (e.key === 'Escape' && DISCARD.esc && !menuOpen() && cancel()) e.stopPropagation();
  }, true);
  addEventListener('keyup', (e) => {
    if (combo && (e.code === 'KeyK' || e.key === 'Control' || e.key === 'Alt')) key(e, false);
    if (space && e.code === 'Space') {
      e.preventDefault();
      space = false;
      up();
    }
  }, true);
  // The key is let go somewhere else: what was said so far is not sent.
  addEventListener('blur', () => {
    if (!space && !combo) return;
    space = combo = false;
    if (L.way === 'hold') cancel();
  });

  // ---- the clicker, with the buttons that mean something here
  // While it records, its talk button (and F8) sends what was said, as in Classic. Enter in the message box is Send, and Esc is
  // the listener above: a menu that is open has it first.
  initClicker({
    tab: ORIGIN, talkToAssistant: toggle, talkToItem: answer, toast: note, step: (by) => act({ do: 'next', by }), paneFullscreen: () => !!L.full && !isBusy(S, L, master()) && !isSpeaking(), cancel: () => cancel() || void stop(),
    repeat: () => (isSpeaking() ? stopSpeaking() : repeatSpoken()), approve: pressed(clickerApprove), changes: pressed(clickerChanges), playUpdates: updates.toggle, dictate: () => void openDictation(), dictating: dictationHas, dictateAction,
    volume: createMusicVolume({ items: () => feed.canvas.items, focus: () => desk.canvasItem?.() ?? feed.canvas.focus, api }),
    keeps: (e) => (e.key === 'Enter' ? !!e.target.closest?.('.k-ask') : e.key === 'Escape' && (voice.state === 'rec' || menuOpen())),
  });

  // ---- the desktop app around it
  // The shortcut that works in every program, while this page is hidden: one sentence, press to start and press to end, in
  // every way of talking. Classic is quiet meanwhile (desktop/universewin.mjs), so only one listens.
  let outside = false;
  function talkOutside() {
    if (outside) return end();
    outside = true;
    if (L.way === 'hands') ways.set('press'); // first: hands-free must not begin to listen by itself
    if (L.muted) ear.set('muted', false);
    ear.set('closing', false);
    if (!begin()) outsideDone();
  }
  /** Said, written down and handed over (or thrown away): as it was before. */
  function outsideDone() {
    outside = false;
    ear.set('closing', true);
    if (L.muted) ear.set('muted', true);
    ways.set(L.way);
    void shell.call('talk-done');
  }
  painters.add(() => outside && !L.take && !L.gotIt && setTimeout(() => outside && !L.take && !L.gotIt && outsideDone(), 0));
  // An installed app has the microphone (web/app/appmic.js): this doesn't listen, or both would take the same words.
  // So does a text box of Kriya's own that is being dictated into (lend, below): it is stopped when anything else needs the
  // microphone, before that is told that the microphone is free.
  let appName = null;
  let lent = null; // { name, stop(why) }
  let lending = null; // the one that gets it next, as soon as what was said to Kriya is written down
  function appHasMic() {
    L.app = lent?.name ?? appName;
    if (L.app) ways.cancel();
    ear.set('app', !!L.app);
    paint();
  }
  onAppMic((name) => {
    appName = name;
    if (name) lent?.stop('app');
    appHasMic();
  });
  /** Why nobody may listen here now: 'meeting', 'dictation', 'locked', 'other', 'hidden', the name of an app, or null. */
  const micTaken = () => (L.hold ? (L.hold === 'meeting' ? 'meeting' : 'dictation') : L.away ? 'locked' : L.other ? 'other' : L.closing ? 'hidden' : appName ?? (dictationHas() ? secret.name : null));
  /** The microphone is lent to o until giveBack(o): hands-free is off, and comes back then if it was on. Resolves when it is free. */
  async function lend(o) {
    lending = o;
    // What was said to Kriya and is just being written down still goes to Kriya.
    for (const end = Date.now() + 15_000; voice.state === 'busy' && Date.now() < end; ) await new Promise((r) => setTimeout(r, 40));
    if (lending !== o) return; // given back before it had it
    lending = null;
    lent = o;
    stopSpeaking();
    appHasMic();
    while (ear.state === 'opening') await new Promise((r) => setTimeout(r, 30));
  }
  function giveBack(o) {
    if (lending === o) lending = null;
    if (lent !== o) return;
    lent = null;
    appHasMic();
  }
  // Secure dictation (web/dictate.js): it records and sends by itself, to its own address. Nobody listens or speaks here
  // meanwhile, so what is said for it is no sentence for Kriya, and nothing of it is shown or kept.
  const secret = { name: 'Secure dictation', stop: (why) => stopDictating({ close: why === 'hidden' || why === 'locked' }) };
  async function lendSecret() {
    // A text box is being spoken into: the secret could be written into it. That one is left alone, and this doesn't open.
    if ([lent, lending].some((o) => o && o !== secret)) throw new Error('not opened. A text box is listening, and your secret could land in it. Stop it there first, then open this again.');
    if (L.closing || L.away) throw new Error('not opened, because this page is hidden or locked.');
    await lend(secret);
  }
  initDictate({ focusedItem: () => feed.canvas.items.find((i) => i.id === desk.canvasItem?.()), toast: note, onlyLive: true, lend: lendSecret, giveBack: () => giveBack(secret) });
  heardOf.push(desk.on('touched', watchLive), desk.on('apps', watchLive), desk.on('front', watchLive), feed.on((what) => what === 'all' && watchLive()));

  /** Nobody is there any more: who has the microphone stops, and secure dictation that is only opening doesn't open. */
  const noMic = (why) => (lent?.stop(why), secret.stop(why));

  // A TV: its computer's clicker helper gives the presses (web/clicker.js), as with Classic's TV layout. One stored choice.
  const tv = () => tvParam() ?? tvSaved();
  const setTv = (on) => (saveTv(on), bridgeTv(tv()), paint());
  bridgeTv(tv());
  hear(window, ['storage'], (e) => e.key === 'upa.tv' && (bridgeTv(tv()), paint()));

  shell?.onEvent((m) => {
    if (m.type === 'talk') m.hidden ? talkOutside() : toggle();
    if (m.type === 'hold') {
      L.hold = m.who ?? null;
      ear.set('hold', !!m.who);
      if (m.who) lent?.stop(m.who === 'meeting' ? 'meeting' : 'dictation'), ways.cancel(), void shell.call('mic-closed'); // the meeting or the dictation waits for this
      paint();
    }
    if (m.type === 'away') (L.away = m.why ?? null), m.why && ways.cancel(), ear.set('away', !!m.why), m.why && noMic('locked'), paint();
    if (m.type === 'shown') {
      if (outside) (outside = false), L.muted && ear.set('muted', true), ways.set(L.way);
      // Not seen: Classic listens now, or nobody. Never both.
      if (!m.on) ways.cancel();
      ear.set('closing', !m.on);
      L.closing = !m.on;
      if (!m.on) noMic('hidden');
      report();
      paint();
    }
  });
  void (async () => {
    if (!shell) await oneListener(); // in the desktop app the shell keeps the windows apart
    else {
      const info = (await shell.call('info').catch(() => null)) ?? {};
      L.soundSettings = !!info.soundSettings;
      L.hold = info.hold ?? null;
      L.away = info.away ?? null;
      if (info.shown === false) (L.closing = true), ear.set('closing', true); // started in the tray: not seen yet
      ear.set('hold', !!L.hold);
      ear.set('away', !!L.away);
    }
    ear.set('start', false);
    paint();
    if (L.way === 'hands' && L.muted && saved.open && !L.other && !L.closing && document.visibilityState === 'visible') {
      const p = await navigator.permissions?.query({ name: 'microphone' }).catch(() => null);
      if (p?.state === 'granted' && L.muted && L.way === 'hands') mute(false);
    }
  })();

  const me = {
    tv, setTv,
    sendNow: () => ways.finish(),
    L, feed, updates, lend, giveBack, micTaken, say, borrow, stop, decide, approve, ask, down, up, toggle, cancel, finish, recording, mute, recalibrate, setWay, key, note, paint,
    get S() {
      return S;
    },
    busy: () => isBusy(S, L, master()),
    /** What Kriya works on that was said, or typed on this page: the screen stays awake for the answer. Its id, or null. */
    answering() {
      if (talkNow() === null) return null;
      if (L.sending) return 'sending';
      if (S?.phase !== 'working') return null;
      if (S.job?.here && (S.job.via === 'voice' || mine.has(S.job.id))) return S.job.id;
      return S.waiting?.find((r) => mine.has(r.id))?.id ?? null;
    },
    staged: (o) => void boxes.push(o),
    setAloud: (on) => ((L.aloud = on), keep({ aloud: on }), on ? updates.schedule() : stopSpeaking(), paint()),
    view: () => voiceView({ ...L, ear: earView({ ...L, hint: '' }), lost: feed.lost }, S, master()?.status === 'working' && !['working', 'asking'].includes(S?.phase)),
    on: (f) => (painters.add(f), () => painters.delete(f)),
    close() {
      ways.cancel();
      ear.set('closing', true);
      noMic('hidden');
      updates.close();
      stopSpeaking();
      feed.close();
      off?.();
      offPhone?.();
      heardOf.forEach((f) => f?.());
      painters.clear();
      talkIs(null);
    },
  };
  me.voiceOnly = wireVoiceOnly(me);
  return me;
}
