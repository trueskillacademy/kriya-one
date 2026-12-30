// Companion's listening, shared by the windows that listen themselves (web/companion/companion.js, Kriya's window in the OS
// view: web/universe/kriya/talk.js): the microphone open or shut at its source, its level and its troubles, one sentence at a
// time, Kriya's own voice never heard, and one listener in a whole browser. The rules are companionlib.js createEar.
// Three ways to talk (ways): 'hands' (all the time, each sentence by itself), 'hold' (from down to up) and 'press' (press to
// start, press to end). In the last two the microphone is shut at its source except while a sentence is being said.
//   L: the window's own state; this writes mic, micLabel, live, gotIt, heard, other, take (being said now, with hold or press),
//      rec (hands-free: a take is open, from the moment the gate opens it until it ends or is dropped).
//   o: { paint(), note(text), sentence(text, take id) → Promise, label, kind, meter: the element with the bars,
//     asClassic: hands-free measures the room as Classic's does: every time the microphone opens, and nobody talks meanwhile
//     (without it, Companion's: once, and what is said meanwhile is kept, web/handsfree.js keepHeard),
//     keepFailed: a sentence that could not be written down or sent stays on this device (web/voicefailed.js: Resend) }
import { askVoice, handsFree, handsFreeState, hushListening, listensFor, micError, micTrack, onHandsFree, onListenChunk, onTake, onVoice, recalibrateHandsFree, releaseMic, setHandsFree, startListening, stopListening, TAB, voice } from '../voice.js';
import { keepDrop } from '../voicekeep.js';
import { createEar, silenceWatch } from './companionlib.js';

export const UNCLEAR = 'I heard you, but couldn’t make out the words. Say it again.';

/**
 * The last word is still on its way when the person lets go: from the microphone to this page it takes a moment (more with
 * a Bluetooth headset), and many let go while they say it. So the recording runs on for this long.
 */
export const TAIL_MS = 300;

export function wireListening(L, { paint, note, sentence, label, kind, meter, keepFailed = false, asClassic = false }) {
  let began = 0; // when the sentence being heard began
  let ending = null; // it was ended; the last bit of it is still being recorded (TAIL_MS)
  let sending = false; // the microphone goes off, and what was said until then still goes out (ways.mute)
  /**
   * Something else of this page has the microphone: a text box that is being dictated into (web/universe/newapp/speak.js). Its
   * recording is not dropped and its microphone not shut from here.
   */
  const borrowed = () => (voice.state !== 'idle' && !!voice.target && voice.target.kind !== kind) || (handsFree() && !listensFor(startTake));
  const letMicGo = () => borrowed() || releaseMic();
  const mic = {
    async open({ calibrate }) {
      await setHandsFree(true, startTake, asClassic ? { calibrate: true, shortWords: true } : { calibrate, keepHeard: true });
      return handsFree() ? '' : micError() || (navigator.mediaDevices ? 'Error' : 'NotFoundError');
    },
    /** At once, at the source: a sentence being recorded or written down is dropped with it (not by ways.mute). */
    shut() {
      clearTimeout(ending);
      ending = null;
      if (borrowed()) return;
      if (voice.state === 'rec' || (voice.state === 'busy' && !sending)) void stopListening(false);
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
        L.gotIt = sending && voice.state === 'busy';
      }
      paint();
    },
  });

  function watchTrack() {
    const t = micTrack();
    if (!t || t.companion) return;
    t.companion = true;
    L.micLabel = t.label;
    t.addEventListener('ended', () => t === micTrack() && (L.take ? (ways.cancel(), (L.mic = 'missing'), paint()) : ear.lost('NotFoundError')));
  }
  navigator.mediaDevices?.addEventListener?.('devicechange', () => ['missing', 'failed'].includes(L.mic) && ear.retry());

  const silence = silenceWatch();
  const bars = [...meter.children];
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

  const nothing = () => L.muted || note(UNCLEAR); // muted over nothing but the room's noise: nothing is wrong
  /** agoMs: how long ago the sentence began, when the detector could not start it at once. */
  function startTake(agoMs = 0) {
    if (!ear.listening || heardOthers.size) return;
    began = performance.now() - agoMs; // a “yes” from before a question is no answer to it
    void startListening({ label, kind, deliver: sentence, nothing });
  }
  onVoice((v) => {
    if (v.target && v.target.kind !== kind) return;
    const live = v.state === 'rec' ? v.live : '';
    const rec = v.state === 'rec' && way === 'hands';
    const got = v.state === 'busy' || !!ending;
    if (live === L.live && got === L.gotIt && rec === !!L.rec) return;
    L.rec = rec;
    L.live = live;
    if (got !== L.gotIt && got) L.heard = '';
    L.gotIt = got;
    paint();
  });
  onTake((what, info) => {
    if (what !== 'failed' || (info?.target && info.target.kind !== kind)) return;
    if (keepFailed) return note('That was not sent. Your recording is kept: press Resend.');
    if (info?.id) void keepDrop(info.id);
    note('I couldn’t write that down. Say it again.');
  });

  // ---- Kriya's own voice, from another window of this Kriya (web/voice.js claims each line on this channel).
  const heardOthers = new Map(); // who → when their claim lapses
  const others = new BroadcastChannel('upa-voice');
  function hush() {
    for (const [k, until] of heardOthers) if (until < Date.now()) heardOthers.delete(k);
    const on = heardOthers.size > 0;
    // Kriya began while a sentence was being recorded: it would be in it, so that sentence is dropped.
    if (on && voice.state === 'rec' && !borrowed()) void stopListening(false), note('Kriya spoke in another window just then. Say it again.');
    hushListening(on);
  }
  others.onmessage = (e) => {
    const { tab, on, sound } = e.data ?? {};
    // This page's own voice comes back on the channel too: it is not another window's. A press while it reads aloud stops it
    // and listens (it used to be swallowed, with no word about it).
    if (typeof tab !== 'string' || tab === TAB) return;
    // Its claim comes as soon as it wants to speak, long before the first sound: deaf only while it sounds (told every 5 s).
    if (on && sound) heardOthers.set(tab, Date.now() + 7_000);
    else heardOthers.delete(tab);
    hush();
  };
  setInterval(() => heardOthers.size && hush(), 2000);

  // Which speech-to-text is in use, known before the first sentence and when it changes, as in the main panel.
  void askVoice();
  setInterval(askVoice, 60_000);

  /** One listener in a whole browser too. Resolves once it is known whether this window is the one. */
  async function oneListener() {
    // Where no desktop app keeps the windows apart: the page that holds this lock listens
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
  }

  // ---- hold to talk, and press to start and to end
  let way = 'hands';
  /** Why it may not listen now, apart from the way: null, or the reason (createEar). */
  const shut = () => ['start', 'muted', 'away', 'hold', 'app', 'other', 'closing', 'paused'].find((w) => ear.has(w)) ?? null;
  const recording = () => voice.state === 'rec' && voice.target?.kind === kind;
  /** The take ended, however: the microphone goes off at its source, once nothing of the sentence is recorded any more. */
  function letGo() {
    if (!L.take) return;
    L.take = false;
    L.mic = 'off';
    // After what called this: the recorder is stopped there first, so that its last part is in the sentence.
    queueMicrotask(() => L.take || way === 'hands' || letMicGo());
    paint();
  }
  /** Why the microphone did not start, in createEar's words. */
  async function whyNot() {
    if (!navigator.mediaDevices) return 'missing';
    const p = await navigator.permissions?.query({ name: 'microphone' }).catch(() => null);
    if (p?.state === 'denied') return 'refused';
    return (await navigator.mediaDevices.enumerateDevices().catch(() => [])).some((d) => d.kind === 'audioinput') ? 'failed' : 'missing';
  }
  onVoice((v) => {
    if (!L.take || v.state === 'rec') return;
    L.failed = v.status === 'Microphone unavailable' || v.status === 'The microphone needs HTTPS';
    letGo();
  });
  const ways = {
    get way() {
      return way;
    },
    set(w) {
      if (!['hands', 'hold', 'press'].includes(w) || w === way) return;
      ways.cancel();
      way = w;
      ear.set('way', w !== 'hands');
    },
    shut,
    /** Begins a sentence. False: it may not listen now, or one is being said or written down. */
    start() {
      if (way === 'hands' || shut() || heardOthers.size || L.take || voice.state !== 'idle') return false;
      began = performance.now();
      L.take = true;
      L.mic = 'opening'; // it can take a second: what is said before it listens is not heard, so it says so
      L.note = '';
      void startListening({ label, kind, deliver: sentence, nothing, untilEnd: true, atOnce: asClassic }).then(async () => {
        if (voice.state !== 'rec') {
          // Let go while the microphone was still opening: it opened after that, for nobody. It goes off now.
          if (!L.take && way !== 'hands') letMicGo();
          if (!L.failed) return;
          L.failed = false;
          L.mic = await whyNot();
          paint();
        } else if (!L.take) ending || (void stopListening(false), letMicGo());
        else (L.mic = 'listening'), paint(), watchTrack();
      });
      paint();
      return true;
    },
    /** Ends it and sends it. A touch shorter than a word sends nothing: false. */
    end() {
      if (!L.take) return true;
      if (performance.now() - began < 300) return ways.cancel(), false;
      // Let go before the microphone was open: nothing was heard, so nothing is sent.
      if (L.mic === 'opening') return ways.cancel(), note('The microphone was still opening. Wait for “Recording”, then talk.'), true;
      if (voice.state !== 'rec') return letGo(), true;
      L.take = false;
      L.mic = 'off';
      L.gotIt = true;
      ending = setTimeout(() => {
        ending = null;
        void stopListening(true); // reads the last part first, then the microphone goes off
        queueMicrotask(() => L.take || way === 'hands' || letMicGo());
      }, TAIL_MS);
      paint();
      return true;
    },
    cancel() {
      if (!L.take) return;
      if (voice.state === 'rec') void stopListening(false);
      letGo();
    },
    /**
     * Ends what is being recorded and sends it, in every way of talking; hands-free too, which otherwise ends it at the pause.
     * now: without waiting for the last bit of a word (the microphone is about to go off). False: nothing was recorded.
     */
    finish({ now = false } = {}) {
      if (!recording()) return false;
      if (L.take && (!now || L.mic === 'opening')) return L.mic !== 'opening' && ways.end() ? true : (ways.cancel(), false);
      clearTimeout(ending);
      ending = null;
      void stopListening(true);
      if (L.take) letGo();
      else if (way !== 'hands') queueMicrotask(letMicGo);
      return true;
    },
    /** Throws away what is being recorded, in every way of talking. False: nothing was. */
    discard() {
      if (L.take) return ways.cancel(), true;
      if (way !== 'hands' || !recording()) return false;
      void stopListening(false);
      return true;
    },
    /** Muted: the microphone goes off at once, and what was said until then, or is still being written down, is sent. */
    mute(on) {
      if (on) ways.finish({ now: true });
      sending = on;
      ear.set('muted', on);
      sending = false;
    },
  };
  /**
   * The room is measured again (Classic's Re-calibrate). A take that is open is dropped first: with the room louder than
   * before it may be nothing but the room, and it would never end; the room is only heard between takes. False: not now.
   */
  function recalibrate() {
    if (way !== 'hands' || ear.state !== 'open' || !handsFree() || borrowed()) return false;
    if (voice.state === 'rec') void stopListening(false);
    silence.reset();
    if (L.mic === 'silent') L.mic = 'calibrating';
    return recalibrateHandsFree();
  }
  return { ear, ways, silence, oneListener, recalibrate, began: () => began };
}
