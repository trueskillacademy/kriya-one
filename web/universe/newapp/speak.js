// Speaking into a text box instead of typing ("Add New App", What should it do?). It goes on until Stop: Kriya's hands-free
// listener (web/voice.js) hears it, each part between two pauses is written down by itself, and its words go into the box
// where the cursor is. They go nowhere else: never to the chat, never as a command.
//   One listener: Kriya's own (web/universe/kriya/talk.js lend) lends the microphone and listens again afterwards if it did before;
//   a meeting, dictation, an app's microphone, a locked screen or another view ends this.
import { icon } from '../../icons.js';
import { silenceWatch } from '../../companion/companionlib.js';
import { asrLoadingText, asrReady } from '../../voicestatus.js';
import { keepDrop, keptAudio, keptTakes } from '../../voicekeep.js';
import { handsFree, handsFreeState, listensFor, micAvailable, micError, micTrack, onHandsFree, onListenChunk, onTake, onVoice, pendingAudio, releaseMic, setHandsFree, startListening, stopListening, transcribe, voice, voiceStatusSeen } from '../../voice.js';
import { talkNow } from '../kriya/talknow.js';
import { textInto } from './spoken.js';

const KIND = 'box'; // web/voicefailed.js leaves these alone
const LISTENS = 'Listening. Pauses are fine. Press Stop when you are done.';
const TYPE = 'You can type instead.';
const WHY = {
  meeting: 'Meeting Coach is using the microphone. Press Speak again when the meeting is over.',
  dictation: 'You are dictating somewhere else. Press Speak again when that is done.',
  locked: 'It stopped when the screen was locked. Your words are here. Press Speak to go on.',
  hidden: 'It stopped when you left this page. Your words are here. Press Speak to go on.',
  other: `Kriya listens in another window. Close that one first. ${TYPE}`,
  gone: 'The microphone was unplugged or turned off. Your words are here. Connect it, then press Speak.',
  refused: `Kriya may not use the microphone. Allow it in the microphone settings of this browser or computer, then press Speak again. ${TYPE}`,
  missing: `No microphone was found. Connect one, then press Speak again. ${TYPE}`,
  failed: `The microphone did not start. Another program may be using it. ${TYPE}`,
  secure: `The microphone works only on this computer or over a secure address (https). ${TYPE}`,
  service: `Speech is not set up, or it does not answer now. See Settings, under Voice & speech. ${TYPE}`,
};
const PROBLEM = { NotAllowedError: 'refused', SecurityError: 'refused', NotFoundError: 'missing', OverconstrainedError: 'missing' };

/**
 * box: the <textarea>. button, line: empty elements this fills (the button is Speak or Stop; the line says what goes on).
 * name: what is spoken into, for the sign that says who has the microphone.
 * Returns { get on, finish(): stops, and resolves when every word is in the box: true, or false when some could not be written
 * down, close(): the form goes away; the last words still come into the box }.
 */
export function speakInto(box, { button, line, name = 'The description of your new app' }) {
  const text = textInto(box);
  let on = false;
  let opening = false;
  let piece = null; // the part that is being said or written down
  let writing = 0;
  let failed = []; // { piece, audio(): Promise<Blob>, id }
  let note = null; // { text, bad }
  let closed = false;
  let ended = Promise.resolve();
  let lent = null;
  let silent = false;
  const silence = silenceWatch();
  const me = { name, stop: (why) => void stop(why) };

  button.innerHTML = '<span class="na-lv" aria-hidden="true"><i></i><i></i><i></i></span><span class="tx"></span>';
  button.prepend(icon('mic'));
  const words = button.querySelector('.tx');
  const bars = [...button.querySelectorAll('i')];
  line.innerHTML = '<span role="status"></span><button type="button" class="na-btn" hidden>Try again</button>';
  const [said, again] = line.children;
  function paint() {
    button.toggleAttribute('data-on', on);
    words.textContent = on ? 'Stop' : 'Speak';
    button.setAttribute('aria-label', on ? 'Stop listening' : 'Speak instead of typing');
    const t = on ? (opening ? 'Turning the microphone on…' : silent ? 'The microphone is on, but no sound comes in. Is it muted?' : asrReady() ? LISTENS : `${asrLoadingText()}. You can talk already: it is written down once it is ready.`)
      : writing ? 'Writing down the last words…'
        : note?.text ?? (failed.length ? 'Some of what you said could not be written down. It is kept until you close this.' : '');
    if (said.textContent !== t) said.textContent = t;
    line.toggleAttribute('data-bad', on ? silent : !writing && (!!note?.bad || !!failed.length));
    line.hidden = !t;
    again.hidden = on || !!writing || !failed.length;
  }
  const say = (why, bad = true) => ((note = why ? { text: WHY[why] ?? why, bad } : null), paint());

  // ---- one part, from the first word to the pause
  function begin() {
    if (!on || voice.state !== 'idle') return;
    piece = text.piece();
    const mine = piece;
    void startListening({ label: me.name, kind: KIND, deliver: (t) => (mine.end(t), ''), nothing: () => mine.end('') });
  }
  const mine = (v) => v.target?.kind === KIND;
  const offs = [
    onVoice((v) => {
      if (mine(v) && v.state === 'rec' && v.live && !v.live.startsWith('…')) piece?.live(v.live); // “…”: only the end of a long part
      if (on) paint();
    }),
    onTake((what, info) => {
      if (what !== 'failed' || info?.target?.kind !== KIND) return;
      const p = piece;
      if (info.text) return void (p?.end(info.text), keepDrop(info.id)); // written down, and only not put in
      failed.push({ piece: p ?? text.piece(), id: info.id, audio: () => keptAudio(info.id) });
      paint();
    }),
    // Let go of by someone else (the page was hidden by the launchpad).
    onHandsFree((h) => on && !opening && !h.on && void stop('hidden')),
    onListenChunk((chunk, rate) => {
      if (!on) return;
      const now = silence.feed(chunk, rate);
      if (now !== silent) (silent = now), paint();
      let sum = 0;
      for (const x of chunk) sum += x * x;
      const l = Math.min(1, Math.sqrt(sum / chunk.length) * 8);
      bars.forEach((b, i) => b.style.setProperty('--l', Math.max(0.2, l * (i === 1 ? 1 : 0.7)).toFixed(2)));
    }),
  ];
  const seen = () => document.visibilityState === 'hidden' && on && void stop('hidden');
  document.addEventListener('visibilitychange', seen);

  async function start() {
    if (on || writing) return;
    on = opening = true;
    silent = false;
    note = null;
    silence.reset();
    paint();
    const why = await open().catch(() => 'failed');
    opening = false;
    if (!on) return letGo(); // stopped meanwhile
    if (!why) return paint();
    on = false;
    letGo();
    say(why);
  }
  /** '' or why not (a word of WHY, or a sentence). */
  async function open() {
    if (!micAvailable()) return window.isSecureContext ? 'missing' : 'secure';
    const talk = talkNow();
    const taken = talk?.micTaken();
    if (taken) return WHY[taken] ? taken : `${taken} is using the microphone. Stop it there first, then press Speak again. ${TYPE}`;
    lent = talk;
    await talk?.lend(me);
    if (!on) return '';
    const s = await fetch('/api/voice/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null), () => null);
    voiceStatusSeen(s);
    if (!s || (!s.asr && !s.fallback?.down?.asr)) return 'service';
    if (!on) return '';
    // What is said while the room is measured is kept, and what is said while a part is being written down too.
    await setHandsFree(true, begin, { calibrate: true, keepHeard: true });
    if (!handsFree()) return PROBLEM[micError()] ?? 'failed';
    const t = micTrack();
    t?.addEventListener('ended', () => t === micTrack() && on && void stop('gone'));
    return '';
  }
  /** The microphone goes off at its source, and Kriya listens again if it did. */
  function letGo() {
    if (listensFor(begin)) releaseMic();
    const t = lent;
    lent = null;
    t?.giveBack(me);
  }
  /** At once; what was said until now is still written down (ended). */
  function stop(why) {
    if (!on) return ended;
    on = false;
    writing++;
    if (voice.state === 'rec' && mine(voice)) void stopListening(true); // reads what it has first, then the microphone goes off
    const rest = listensFor(begin) ? pendingAudio() : null;
    letGo();
    note = why ? { text: WHY[why] ?? `Another app uses the microphone now. Your words are here. ${TYPE}`, bad: false } : null;
    paint();
    ended = (async () => {
      while (voice.state !== 'idle' && mine(voice)) await new Promise((r) => setTimeout(r, 30));
      if (rest) await write({ piece: text.piece(), audio: async () => rest });
      writing--;
      paint();
      if (closed) tidy();
    })();
    return ended;
  }
  /** One recording into its place; what fails is kept for Try again. */
  async function write(f) {
    try {
      f.piece.end(await transcribe(await f.audio(), { detached: true }));
      if (f.id) void keepDrop(f.id);
    } catch {
      failed.push(f);
    }
  }
  again.onclick = async () => {
    const list = failed;
    failed = [];
    writing++;
    paint();
    button.focus();
    for (const f of list) await write(f);
    writing--;
    paint();
    if (closed) tidy();
  };
  function tidy() {
    for (const f of failed) if (f.id) void keepDrop(f.id);
    failed = [];
    text.close();
    offs.forEach((f) => f());
    document.removeEventListener('visibilitychange', seen);
  }
  // Recordings of a form that is gone (the page was closed in the middle) are for nobody.
  void keptTakes().then((all) => all.filter((r) => r.kind === KIND && r.status === 'failed').forEach((r) => void keepDrop(r.id)), () => {});

  button.onclick = () => void (on ? stop() : start());
  paint();
  return {
    get on() {
      return on;
    },
    stop,
    async finish() {
      await stop();
      return !failed.length;
    },
    close() {
      closed = true;
      void stop();
      if (!writing) tidy();
      return ended;
    },
    state: () => ({ on, opening, writing, phase: handsFreeState().phase }),
  };
}
