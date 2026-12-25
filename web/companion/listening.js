// Companion's listening, shared by the windows that listen all the time (web/companion/companion.js, Kriya Universe's
// web/universe/universe.js): the microphone open or shut at its source, its level and its troubles, one sentence at a
// time, Kriya's own voice never heard, and one listener in a whole browser. The rules are companionlib.js createEar.
//   L: the window's own state; this writes mic, micLabel, live, gotIt, heard, note, speaking, other.
//   o: { paint(), note(text), sentence(text) → Promise, label, kind, meter: the element with the bars }
import { handsFree, handsFreeState, hushListening, isSpeaking, micError, micTrack, onHandsFree, onListenChunk, onSpeaking, onTake, onVoice, releaseMic, setHandsFree, speak, startListening, stopListening, voice } from '../voice.js';
import { keepDrop } from '../voicekeep.js';
import { createEar, silenceWatch } from './companionlib.js';

export function wireListening(L, { paint, note, sentence, label, kind, meter }) {
  let began = 0; // when the sentence being heard began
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

  function startTake() {
    if (!ear.listening || heardOthers.size) return;
    began = performance.now();
    L.note = '';
    void startListening({ label, kind, deliver: sentence });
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
  return { ear, silence, say, oneListener, began: () => began };
}
