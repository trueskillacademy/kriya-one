// The cues after a send (thinking, not landed, the waiting ticks), sent() that every request to the assistant goes
// through, and the bell button that turns all beeps on or off.
import { cueQuietMs, cueSettings, playCue, setCueSetting, stopThinking, unlockCue } from '/ui/cue.js';
import { icon } from '/ui/icons.js';
import { isSpeaking, onSpeaking, onTake, setCueGate } from '/ui/voice.js';
import { toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';
import { activityBeat } from '/ui/app/timers.js';

// ---------------- the cues after a send ----------------
// For audio-only use, so the silence after a send is never ambiguous (as in the Android app), one sound only: "thinking"
// when the assistant's turn starts on it (however long it waited in the inbox: the master drains it only when idle, so a
// message sent mid-turn starts at the next idle → working), or "not landed" when nothing comes back in time; and
// optional quiet ticks while it waits. For what was said (typed too with the setting). Landing has no sound of its own.
const ACK_MS = 6_000; // from a send (or the audio going up) to the server's answer
const TRANSCRIBE_MS = 30_000; // from the audio being all up to its transcript (and 0.1 s more per second of a long take)
const TICK_MS = 5_000;
const MAX_QUEUED_MS = 30 * 60_000;
export let lastSent = 0; // when this tab last sent something (the conversation window for unclassified messages)
let takeSeq = 0; // the send being watched
let ackT = null; // the not-landed timer
let posting = 0; // the send whose request is out (its take number)
let queued = null; // landed, the turn hasn't started: { at, tickAt }
let queueTickT = null;
function stopQueueTick() {
  if (queueTickT) (clearInterval(queueTickT), (queueTickT = null));
}
function startQueueTick() {
  if (queueTickT || !queued) return;
  queueTickT = setInterval(() => {
    if (!queued) return stopQueueTick();
    if (Date.now() - queued.at > MAX_QUEUED_MS) return ((queued = null), stopQueueTick());
    if (Date.now() - queued.tickAt < TICK_MS) return;
    queued.tickAt = Date.now();
    if (cueSettings.ticks) playCue('tick');
  }, 1000);
}
let thinkingAfterSpeech = 0;
const START_GRACE_MS = 1000; // after a landing, what was held during the take waits this long for the thinking cue
let graceUntil = 0;
const cueFor = (voice) => voice || cueSettings.typed;
/** A send from this tab is out or landed, and its turn hasn't started (updates.js: its reply comes first). */
export const sendPending = () => !!posting || !!queued;

/** Nothing back within ms: the not-landed tone (a late landing still gets its thinking cue). */
function expectAck(ms) {
  clearTimeout(ackT);
  ackT = setTimeout(() => notLanded(true), ms);
}
function notLanded(late = false) {
  clearTimeout(ackT);
  ackT = null;
  playCue('not-landed');
  if (late && cueSettings.on) toast('No answer from the assistant\'s server yet: it may not have got the message', 4000);
}

/** Wrap a request that hands the assistant something to do (voice: it was said): thinking at its turn. */
export function sent(p, voice = false) {
  lastSent = S.askedAt = Date.now();
  if (!cueFor(voice)) return p;
  const take = (posting = ++takeSeq);
  expectAck(ACK_MS);
  return p.then(
    (r) => (posting === take && ((posting = 0), landed(true)), r),
    (err) => {
      if (posting === take) (posting = 0), notLanded();
      throw err;
    },
  );
}

/** The server has it (a sent request answered, a review posted): no sound, the thinking cue comes when it starts. */
export function landed(voice) {
  if (!cueFor(voice)) return;
  clearTimeout(ackT);
  ackT = null;
  queued = { at: Date.now(), tickAt: Date.now() };
  startQueueTick();
  // What was said during the take waits a moment: if the turn starts at once, its thinking cue comes first.
  if (cueSettings.on && cueSettings.thinking) graceUntil = Date.now() + START_GRACE_MS;
}

export function turnStarted() {
  // "working" before the request's answer: it landed and started.
  if (posting) (posting = 0), landed(true);
  if (!queued) return;
  const fresh = Date.now() - queued.at < MAX_QUEUED_MS;
  queued = null;
  stopQueueTick();
  graceUntil = 0;
  if (!fresh || !cueSettings.thinking) return;
  // Don't talk over a spoken reply: play once it ends (if that's soon).
  if (isSpeaking()) thinkingAfterSpeech = Date.now();
  else playCue('thinking');
}

// The bell: all the beeps on or off (the details are in the voice settings menu).
const $cueBtn = document.getElementById('btn-cue');
function renderCueBtn() {
  const on = cueSettings.on;
  $cueBtn.classList.toggle('off', !on);
  $cueBtn.replaceChildren(icon(on ? 'bell' : 'bell-off'));
  $cueBtn.setAttribute('aria-pressed', String(on));
  $cueBtn.title = on ? 'Beeps on: a beep when a take starts, a soft double beep when the assistant starts on what you said' : 'Beeps off';
}
export function setBeeps(on) {
  setCueSetting('on', on);
  if (!on) stopThinking();
  renderCueBtn();
  if (on) playCue('tick'); // a preview
}
$cueBtn.onclick = () => setBeeps(!cueSettings.on);
renderCueBtn();

/** Boot (app.js): listen to the voice's milestones, tick while a send waits, unlock audio on the first gesture. */
export function wireCues() {
  onSpeaking((on) => {
    if (on) return stopThinking(); // the reply: the thinking cue has done its job
    if (!thinkingAfterSpeech) return;
    const soon = Date.now() - thinkingAfterSpeech < 8000;
    thinkingAfterSpeech = 0;
    if (soon && cueSettings.thinking) setTimeout(() => playCue('thinking'), 150);
  });
  // What the agent says during a take waits for it to end, then for the new turn's thinking cue (first, then the voice).
  setCueGate(() => Math.max(cueQuietMs(), graceUntil - Date.now()));
  // The recording's own milestones: a new take or a cancel stops the thinking cue and forgets what was waiting.
  onTake((what, info) => {
    // Speaking to the assistant (a hands-free take too) is activity for the break reminders.
    if (what === 'start' || what === 'text') activityBeat.poke();
    if (what === 'start' || what === 'cancelled' || what === 'text') {
      if (what !== 'text') (stopThinking(), (posting = 0), takeSeq++, (graceUntil = 0));
      clearTimeout(ackT);
      ackT = null;
    } else if (what === 'sending' || what === 'progress') expectAck(ACK_MS);
    else if (what === 'transcribing') expectAck(TRANSCRIBE_MS + (info?.secs ?? 0) * 100);
    else if (what === 'failed') notLanded();
  });
  // Browsers only let audio start after a user gesture: create the AudioContext on the first one (a clicker key counts).
  const unlock = () => {
    unlockCue();
    for (const ev of ['pointerdown', 'keydown']) window.removeEventListener(ev, unlock, true);
  };
  for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, unlock, true);
}
