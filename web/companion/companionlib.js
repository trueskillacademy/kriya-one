// COMPANION1 · Companion's rules, without a page (test/companion.test.ts runs them in node): the start step and its
// countdown, what a spoken sentence means, when the microphone may be open, and what the window shows for each state.
// The window itself is companion.js; the server's side is server/companion.ts.
import { setupBox } from './setup.js';

// ---------------------------------------------------------------- the start step

export const COUNT_S = 3;

/**
 * What the start step begins with, from GET /api/companion/options: { mode, model, effort, why }.
 *   soon   the last choice is there: it starts by itself after COUNT_S
 *   first  never started before: waits for Start
 *   gone   the last model can't be used any more: another is chosen, and it waits
 *   none   no model at all
 */
export function startFrom(o) {
  const models = o?.models ?? [];
  if (!models.length) return { mode: 'none', model: '', effort: '', why: '' };
  const last = o.last;
  const there = last && models.find((m) => m.id === last.model);
  if (last?.available === true && there) return { mode: 'soon', model: there.id, effort: effortFor(there, last.effort), why: '' };
  const m = models[0];
  if (last) return { mode: 'gone', model: m.id, effort: effortFor(m, last.effort), why: last.why || `${last.label || 'The model you used last'} can’t be used any more.` };
  return { mode: 'first', model: m.id, effort: effortFor(m, 'medium'), why: '' };
}

/** The wanted effort if this model has it, else medium, else its first; '' for a model without efforts. */
export function effortFor(model, want) {
  const list = model?.efforts ?? [];
  return list.includes(want) ? want : list.includes('medium') ? 'medium' : list[0] ?? '';
}

/** The countdown: tick(left) once a second, go() at 0. stop() before that and it never starts by itself. */
export function countdown({ seconds = COUNT_S, tick, go, every = (f) => setInterval(f, 1000), clear = clearInterval }) {
  let left = seconds;
  let on = true;
  const stop = () => {
    if (on) clear(t);
    on = false;
  };
  const t = every(() => {
    if (!on) return;
    left -= 1;
    if (left > 0) return tick(left);
    stop();
    go();
  });
  tick(left);
  return { stop, running: () => on };
}

// ---------------------------------------------------------------- what a sentence means

const plain = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const STOP = /^(?:(?:kriya|please) )*stop(?: (?:stop|it|now|please|kriya))*$/;
const CARRY_ON = /^(?:(?:yes|kriya|please) )*(?:carry on|go on|continue)(?: please)?$/;
// Stricter than the main panel's (web/voiceapprove.js): the microphone is always open here, so only these words are a yes.
// The server takes the same ones and no others (server/companionrules.ts isSpokenYes).
const YES = /^(?:kriya )?(?:(?:yes )?approve|yes send it)(?: please)?$/;
const NEARLY_YES = /^(?:(?:it|yes|yeah|yep|ok|okay|sure|alright|please|approved?|accept|confirm|go ahead|do it|(?:send|delete|pay|remove)(?: (?:it|them|that))?) ?)+$/;
const NO = /^(?:no|nope|cancel|(?:no )?(?:dont|do not)(?: (?:do|send|delete|pay|remove))?(?: (?:it|them|that))?|no thank(?:s| you))(?: please)?$/;

export const isStop = (text) => STOP.test(plain(text));

/** A sentence that starts this long before the voice detector fires still counts as begun then (it needs ~0.22 s). */
export const DETECT_MS = 300;

/**
 * What to do with a spoken sentence. ctx: { ask: the question on screen or null, askAt: when it was drawn, began: when
 * the voice detector fired for this sentence (same clock), phase, waiting }.
 * { do: 'stop' | 'carry-on' | 'say' } | { do: 'answer', yes, id } | { do: 'note', text }: shown, sent nowhere.
 */
export function meaning(text, { ask = null, askAt = 0, began = Infinity, phase = 'idle', waiting = [] } = {}) {
  const t = plain(text);
  if (!t) return { do: 'note', text: '' };
  if (STOP.test(t)) return { do: 'stop' };
  if (ask) {
    if (NO.test(t)) return { do: 'answer', yes: false, id: ask.id };
    if (YES.test(t) || NEARLY_YES.test(t)) {
      if (!ask.voiceAllowed) return { do: 'note', text: 'This needs a click. A spoken yes is not enough.' };
      if (!YES.test(t)) return { do: 'note', text: 'To send it, say “Yes, send it”.' };
      // Said before the question was on screen: it can't have been an answer to it.
      if (began - DETECT_MS < askAt) return { do: 'note', text: 'That came before the question. Say it again to send.' };
      return { do: 'answer', yes: true, id: ask.id };
    }
  }
  if (CARRY_ON.test(t) && waiting.length && ['paused', 'stopped'].includes(phase)) return { do: 'carry-on' };
  return { do: 'say' };
}

// ---------------------------------------------------------------- the microphone

/**
 * Whether the microphone may be open now. Reasons to keep it shut: not started yet ('start'), 'muted', 'away' (locked or
 * asleep), 'hold' (a meeting or dictation uses it), 'other' (Companion listens in another window), 'closing'. mic: { open({ calibrate }) → Promise<'' | problem>,
 * shut() }: shut() stops the recording at its source, at once. One open at a time, and an open that finishes after the
 * reason came is shut again. onChange() after every change.
 */
export function createEar({ mic, onChange = () => {} }) {
  const why = new Set(['start']);
  let state = 'shut'; // shut | opening | open
  let problem = '';
  let calibrated = false;
  let dropped = false; // shut while it was opening: what then comes back is not used
  async function settle() {
    if (why.size) {
      if (state === 'opening') dropped = true;
      else state = 'shut';
      mic.shut();
      return onChange();
    }
    if (state !== 'shut') return onChange();
    state = 'opening';
    problem = '';
    onChange();
    const p = await mic.open({ calibrate: !calibrated }).catch((e) => e?.name || 'Error');
    if (why.size || dropped) {
      dropped = false;
      state = 'shut';
      mic.shut();
      return why.size ? onChange() : settle();
    }
    problem = p || '';
    state = p ? 'shut' : 'open';
    if (!p) calibrated = true;
    onChange();
  }
  return {
    set(reason, on) {
      if (on === why.has(reason)) return;
      if (on) why.add(reason);
      else why.delete(reason);
      void settle();
    },
    has: (reason) => why.has(reason),
    /** May what is being heard now still be used? */
    get listening() {
      return !why.size;
    },
    get state() {
      return state;
    },
    get problem() {
      return problem;
    },
    /** The microphone went away by itself (unplugged). */
    lost(name) {
      if (state !== 'open') return;
      state = 'shut';
      problem = name;
      mic.shut();
      onChange();
    },
    retry() {
      if (state === 'opening') return;
      state = 'shut';
      mic.shut();
      calibrated = false;
      return settle();
    },
  };
}

/** No sound at all for `ms` (a switched-off or wrong microphone; a quiet room is never this quiet): feed() says so. */
export function silenceWatch({ ms = 10_000, floor = 1e-5 } = {}) {
  let quiet = 0;
  return {
    feed(chunk, rate) {
      for (const v of chunk) if (v > floor || v < -floor) return (quiet = 0), false;
      quiet += (chunk.length / rate) * 1000;
      return quiet >= ms;
    },
    reset: () => void (quiet = 0),
  };
}

// ---------------------------------------------------------------- what the window shows

const HINT = 'Just say what you want done.';
const short = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const effortLabel = (e) => cap(String(e));

/** The microphone's row: { ear, icon, title, heard, mute: whether the button is there }. */
export function earView(l) {
  const says = l.heard ? `“${l.heard}”` : l.hint ?? HINT;
  if (l.step !== 'session') return { ear: 'wait', icon: 'mic-off', title: 'Microphone off', heard: l.step === 'start' ? 'It turns on when you start.' : '', mute: false };
  if (l.closing) return { ear: 'off', icon: 'mic-off', title: 'Microphone off', heard: 'Kriya is still working.', mute: false };
  if (l.away) return { ear: 'wait', icon: 'mic-off', title: 'Microphone off', heard: l.away === 'sleep' ? 'The computer was asleep.' : 'The screen is locked.', mute: false };
  if (l.muted) return { ear: 'off', icon: 'mic-off', title: 'Muted', heard: l.working ? 'Kriya can’t hear you. The work goes on.' : 'Kriya can’t hear you.', mute: true };
  if (l.hold) return { ear: 'wait', icon: l.hold === 'meeting' ? 'users' : 'keyboard', title: 'Not listening', heard: l.hold === 'meeting' ? 'Meeting Coach is using the microphone. I listen again when the meeting ends.' : 'You are dictating. I listen again after that.', mute: true };
  if (l.other) return { ear: 'wait', icon: 'mic-off', title: 'Not listening', heard: l.otherSays ?? 'Companion is open in another window and listens there.', mute: true };
  if (l.mic === 'refused') return { ear: 'bad', icon: 'mic-off', title: 'No microphone', heard: 'This computer does not let Kriya use the microphone.', mute: false };
  if (l.mic === 'missing') return { ear: 'bad', icon: 'mic-off', title: 'No microphone', heard: 'I can’t find a microphone. Plug one in, then try again.', mute: false };
  if (l.mic === 'failed') return { ear: 'bad', icon: 'mic-off', title: 'No microphone', heard: 'The microphone did not start. Another app may be using it.', mute: false };
  if (l.mic === 'silent') return { ear: 'bad', icon: 'mic', title: 'I hear nothing', heard: 'The microphone is on, but no sound comes in.', mute: true };
  if (l.mic === 'opening') return { ear: 'on', icon: 'mic', title: 'Turning the microphone on', heard: 'Speak when it says Listening.', mute: true };
  if (l.mic === 'calibrating') return { ear: 'cal', icon: 'mic', title: 'Calibrating to the room', heard: 'Stay quiet for a moment.', mute: true };
  if (l.rec) return { ear: 'rec', icon: 'mic', title: 'Recording', heard: l.live ? `“${l.live}”` : 'I send it when you pause.', mute: true };
  if (l.gotIt) return { ear: 'on', icon: 'mic', title: 'Got it', heard: l.heard ? says : 'Writing it down…', mute: true };
  return { ear: 'on', icon: 'mic', title: 'Listening', heard: l.live ? `“${l.live}”` : l.note || says, mute: true };
}

const PAUSED = { locked: 'Paused while the screen was locked', sleep: 'Paused while the computer was asleep', restart: 'Paused: Kriya was restarted', closed: 'Paused when Companion was closed' };
const canStop = (s) => s.phase === 'working' || (s.phase === 'asking' && s.steps.some((x) => x.state === 'running'));
export const isWorking = (s) => !!s && (s.phase === 'working' || s.phase === 'asking' || s.waiting.some((w) => w.kind === 'next' && !w.held));

/** The microphone's trouble comes first in the lower box: { title, acts } or null. */
export function micTrouble(l) {
  if (l.muted || l.hold || l.other || l.away || l.closing) return null;
  if (['refused', 'missing', 'failed'].includes(l.mic)) return { acts: [...(l.soundSettings ? [['sound', 'Open sound settings', 'go']] : []), ['retry', 'Try again', l.soundSettings ? '' : 'go']] };
  if (l.mic === 'silent') return { title: l.micLabel ? `Using: ${l.micLabel}` : '', acts: [['retry', 'Calibrate again', 'go'], ...(l.soundSettings ? [['sound', 'Open sound settings', '']] : [])] };
  return null;
}

/**
 * The work's box: { icon ('spin' for going on), title, sub, stop, many, next, acts: [[id, label, look]], fine } or null.
 * asks: it waits for the user's answer. Nothing is ever spoken, so the box itself has to be noticed (companion.css).
 */
function workView(s, l) {
  const steps = s.steps ?? [];
  const running = steps.filter((x) => x.state === 'running');
  const done = steps.filter((x) => x.state !== 'running');
  const next = s.waiting.map((w) => ({ id: w.id, text: `${w.kind === 'unfinished' ? 'Unfinished' : 'Next'}: ${short(w.text, 60)}` }));
  if (l.closing) return { icon: 'spin', title: running[0]?.text ?? 'Working on it', sub: '', acts: [['close-finish', 'Finish, then close', 'go'], ['close-stop', 'Stop and close', ''], ['close-keep', 'Keep open', '']] };
  if (s.phase === 'asking' && s.ask) {
    const voice = s.ask.voiceAllowed;
    // Everyone it goes to is named, whatever the worker wrote into its question.
    const told = `${s.ask.question} ${s.ask.detail}`.toLowerCase();
    const to = (s.ask.recipients ?? []).filter((r) => !told.includes(r.toLowerCase()));
    // So is what a click would delete or pay: the worker's own title may not say it.
    const about = !voice && s.ask.target && !told.includes(s.ask.target.toLowerCase()) ? `For: ${s.ask.target}.` : '';
    return {
      icon: 'circle-help', title: s.ask.question, sub: [to.length ? `To ${to.join(', ')}.` : '', about, s.ask.detail].filter(Boolean).join(' '), warnings: s.ask.warnings ?? [], alert: true, asks: true, stop: canStop(s), next,
      acts: [['yes', voice ? 'Yes, send it' : 'Yes, do it', 'go'], ['no', 'No', '']],
      fine: !voice ? 'This needs a click. A spoken yes is not enough.' : l.mic === 'listening' && !l.muted && !l.hold && !l.other ? 'Or say “Yes, send it”.' : '',
    };
  }
  if (s.phase === 'working') {
    const many = running.length > 1 ? [...done.slice(-1), ...running].map((x) => ({ text: x.text, state: x.state })) : null;
    const before = done.at(-1);
    return { icon: 'spin', title: many ? `Doing ${running.length} things at once` : running[0]?.text ?? 'Working on it', sub: many || !before ? '' : `${before.state === 'failed' ? 'Did not work' : 'Done'}: ${short(before.text, 60)}`, stop: true, many, next };
  }
  if (s.phase === 'paused') {
    const w = s.waiting.find((x) => x.kind === 'unfinished') ?? s.waiting[0];
    return { icon: 'clock', title: PAUSED[s.pausedBy] ?? 'Paused', sub: w ? short(w.text) : '', acts: [['carry-on', 'Carry on', 'go'], ['leave', 'Leave it', '']] };
  }
  if (s.phase === 'stopped') return { icon: 'circle-stop', title: 'Stopped', sub: 'It may be half done. Ask me to undo it or go on.', acts: [['undo', 'Undo it', ''], ...(s.waiting.length ? [['carry-on', 'Go on', '']] : [])] };
  if (s.phase === 'error') return { icon: 'triangle-alert', title: 'That didn’t work', sub: s.error ?? '', alert: true, acts: s.waiting.length ? [['carry-on', 'Carry on', ''], ['leave', 'Leave it', '']] : [] };
  if (s.phase === 'notready') return { icon: 'triangle-alert', title: 'Kriya can’t work right now', sub: s.error ?? '', alert: true, acts: [['again', 'Choose a model', 'go']] };
  if (s.result) {
    const asks = /\?["”')]*$/.test(s.result.text.trim());
    return { icon: asks ? 'circle-help' : 'check', title: short(s.result.text, 600), sub: s.result.file ?? '', next, ...(asks ? { alert: true, asks } : {}) };
  }
  return null;
}

const START_LINE = { first: () => 'Ready when you are.', soon: (n) => `Starting in ${n}`, hold: () => 'Waiting for you.', gone: () => 'Choose a model to go on.', none: () => 'No model is ready.' };

/** Everything the window shows. s: the server's state (or null); l: what the window knows (see companion.js). */
export function view(s, l) {
  const ear = earView({ ...l, working: isWorking(s) });
  if (l.step === 'loading') return { ...ear, work: { icon: 'spin', title: l.why || 'One moment…', acts: [] } };
  if (l.step === 'failed') return { ...ear, work: { icon: 'triangle-alert', title: 'Companion can’t start', sub: l.why, alert: true, acts: [['reload', 'Try again', 'go']] } };
  if (l.step === 'start' && !l.start) return { ...ear, work: { acts: [] } }; // Companion's own window: <kriya-start>
  if (l.step === 'start') {
    const st = l.start;
    const soon = st.mode === 'soon';
    const acts = st.mode === 'none' ? [['reload', 'Look again', 'go']] : [['start', soon ? 'Start now' : 'Start', 'go'], ...(soon ? [['wait', 'Don’t start yet', '']] : [])];
    return { ...ear, start: { ...st, line: START_LINE[st.mode](l.left) }, work: { icon: st.why ? 'triangle-alert' : '', title: st.why, sub: st.mode === 'none' ? 'Sign in to an engine in Kriya’s settings first.' : '', acts, alert: st.mode === 'gone' } };
  }
  const trouble = micTrouble(l);
  let work = s ? workView(s, l) : null;
  if (trouble && !work) work = trouble;
  else if (trouble) ear.acts = trouble.acts;
  if (!work && !l.away) work = setupBox(l.desktop, { access: l.accessSettings });
  if (l.lost) work = { ...(work ?? {}), fine: 'No connection to Kriya. Trying again…' };
  return { ...ear, work };
}
