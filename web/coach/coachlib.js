// NAT-MEETPACK1 · the Meeting Coach window's pure logic (no DOM, so node --test runs it: test/meetpack-desktop.test.ts).
//   names / deidentify / restore   the names the user lists are sent as [Person A], [Person B]… and put back on screen
//   People                         those names during a session: a name keeps its tag when the list changes
//   Lines                          the lines heard since the last push, numbered pushes (seq), "Suggest now"
//   isSilent                       a recorded piece whose loudest moment is below the room's floor is not transcribed
//   mmss                           a clock

import { hideNames } from './hidenames.js';

/** "Asha, Ravi Kumar; Acme" → ['Asha', 'Ravi Kumar', 'Acme']: in the order typed (deidentify tries the longest first). */
export function names(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text ?? '').split(/[,;\n]/)) {
    const n = raw.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (n.length < 2 || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out.slice(0, 40);
}

const tagOf = (i) => `[Person ${i < 26 ? String.fromCharCode(65 + i) : `${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}`}]`;

/** The tag for each name, in the order the user typed them (so [Person A] is the first name listed). */
export function tagMap(list) {
  return new Map(list.map((n, i) => [n, tagOf(i)]));
}

/** What goes to Kriya: every listed name as its tag. */
export const deidentify = (text, map) => hideNames([...map].map(([name, tag]) => ({ name, tag })))(text);

/** What the user sees: the tags back as the names (only on this screen; Kriya keeps the tags). */
export function restore(text, map) {
  let s = String(text ?? '');
  for (const [n, tag] of map) s = s.split(tag).join(n);
  return s;
}

/**
 * The names to hide of one session. The list may change in the meeting: a name keeps the tag it got (Kriya knows it by
 * that tag), a new one gets the next, and a removed one is no longer hidden but still shown where its tag comes back.
 */
export class People {
  constructor() {
    this.all = []; // [{ key, name, tag }], every name of the session
    this.active = new Map(); // name → tag, the list now
  }
  set(list) {
    this.active = new Map();
    for (const name of list) {
      const key = name.toLowerCase();
      let p = this.all.find((x) => x.key === key);
      if (!p) this.all.push((p = { key, tag: tagOf(this.all.length) }));
      p.name = name;
      this.active.set(name, p.tag);
    }
    return this;
  }
  hide() {
    return [...this.active].map(([name, tag]) => ({ name, tag }));
  }
  out(text) {
    return deidentify(text, this.active);
  }
  back(text) {
    return restore(text, new Map(this.all.map((p) => [p.name, p.tag])));
  }
}

/** The lines heard since the last push, and the next push's number. */
export class Lines {
  constructor() {
    this.pending = [];
    this.sent = []; // pushes Kriya hasn't said it got: sent again after a dropped connection
    this.seq = 0;
  }
  add(line) {
    const text = String(line?.text ?? '').trim();
    if (!text) return false;
    this.pending.push({ t: Math.max(0, Math.round(Number(line.t) * 10) / 10 || 0), speaker: line.speaker === 'me' ? 'me' : 'them', text });
    return true;
  }
  /** Every waiting line's text through fn (a name hidden after it was heard). */
  map(fn) {
    for (const l of [...this.pending, ...this.sent.flatMap((m) => m.lines)]) l.text = fn(l.text);
  }
  /** Kriya has push `seq`. */
  ack(seq) {
    this.sent = this.sent.filter((m) => m.seq !== seq);
  }
  /** The next push (null when there is nothing to send and it isn't a "Suggest now"). */
  take(sessionId, { now = false, fromSec, toSec } = {}) {
    if (!this.pending.length && !now) return null;
    const seq = ++this.seq;
    if (!this.pending.length) return { type: 'nudge.request', sessionId, seq };
    const lines = this.pending.splice(0);
    const m = { type: 'transcript.push', sessionId, seq, lines, ...(now ? { now: true } : {}), ...(Number.isFinite(fromSec) ? { fromSec } : {}), ...(Number.isFinite(toSec) ? { toSec } : {}) };
    this.sent.push(m);
    return m;
  }
}

/** A piece whose loudest RMS stayed under the floor: silence, not worth the speech-to-text. */
export const isSilent = (peakRms, floor = 0.012) => !(Number(peakRms) > floor);

export const mmss = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** The protocol's intervals (seconds) the window offers, and its default. */
export const INTERVALS = [60, 120, 300];
export const DEFAULT_INTERVAL = 120;
/** How long each recorded piece is before it goes to speech-to-text (a whole file each: MediaRecorder restarted). */
export const PIECE_MS = 12_000;

/** The live list is newest first. A question to Kriya goes on top and stays open until its answer comes. */
export function addMasterAsked(list, { text, at }) {
  return [{ kind: 'asked', text, at, open: true }, ...list];
}

/** The answer is shown right under its question, the pair moved to the top (nudges may have come in between), so
 * the question always reads first. An answer with no open question on screen goes on top by itself. */
export function addMasterAnswer(list, { text, at }) {
  const answer = { kind: 'answer', text, at };
  const i = list.findIndex((n) => n.kind === 'asked' && n.open);
  if (i < 0) return [answer, ...list];
  const asked = { ...list[i], open: false };
  return [asked, answer, ...list.slice(0, i), ...list.slice(i + 1)];
}
