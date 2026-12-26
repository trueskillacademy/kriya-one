// Kriya Universe's rules, without a page (test/universelib.test.ts runs them in node): where the screen goes, how much
// room Kriya's window leaves, which app is next, and what Kriya's window shows for each state. The page is universe.js,
// the server's side server/universe.ts. The microphone's row is Companion's (web/companion/companionlib.js).
import { earView, micTrouble } from '../companion/companionlib.js';

/** The band at the bottom that belongs to the bar of apps; the same number is in universe.css. */
export const DOCK = 88;

/**
 * The work moves on to an app. The person comes along only if they were watching: not when they are in another app, and
 * not when the keyboard is in the app on the screen, as they may be typing there.
 * at: { front, kAt: where Kriya was last seen working (null: not yet), hands: the keyboard is in the app on the screen }
 */
export function follows(at, id) {
  const watching = at.kAt === null || at.front === null || at.front === at.kAt;
  return watching && !(at.hands && at.front !== null && at.front !== id);
}

/** The next open app, in the order of the bar. */
export function nextApp(order, open, front, by) {
  const on = order.filter((x) => open.includes(x));
  if (!on.length) return null;
  const i = on.indexOf(front);
  return on[(i < 0 ? 0 : i + by + on.length) % on.length];
}

const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Where Kriya's window (or its small button) stands: { x, y }. at: { right, top }, where the person wants it; it stays inside
    the desk, above the bar of apps. cell: the cell the person is in, or null: the window steps aside for it, and is back as
    soon as the cell is somewhere else. No place beside it: hides is true. */
export function standAt({ at, size, desk, cell }) {
  const maxX = Math.max(0, desk.w - size.w);
  const maxY = Math.max(0, desk.h - DOCK - size.h);
  const fit = (x, y) => ({ x: Math.round(Math.max(0, Math.min(x, maxX))), y: Math.round(Math.max(0, Math.min(y, maxY))) });
  const home = fit(desk.w - size.w - at.right, at.top);
  const free = (p) => !cell || !hit({ ...p, ...size }, cell);
  if (free(home)) return home;
  const gap = 12;
  const beside = [[cell.x - size.w - gap, home.y], [cell.x + cell.w + gap, home.y], [home.x, cell.y + cell.h + gap], [home.x, cell.y - size.h - gap]].map(([x, y]) => fit(x, y));
  return beside.find(free) ?? { ...home, hides: true };
}

/** What makes the small window open by itself: a question that waits for the person. Its name, or null. */
export const needs = (s, l) => (s?.phase === 'asking' && s.ask ? `ask:${s.ask.id}` : l.step === 'start' && l.start?.mode !== 'soon' ? `start:${l.start?.mode}` : null);

/** The small round button: { icon, look: '' | 'ask' | 'busy' | 'new', stop, label }. v: view(); seen: the result the person has seen;
    note: one line that is told nowhere else ("I couldn't make out the words"). */
export function small(v, need, seen, note = '') {
  const w = v.work;
  const title = w?.title ?? '';
  const [look, icon, says] = need ? ['ask', 'circle-help', `has a question${title ? `: ${title}` : ''}`]
    : w?.stop || w?.icon === 'spin' ? ['busy', '', `works${title ? `: ${title}` : ''}`]
    : note ? ['new', 'circle-help', note]
    : w && title && resultKey(v) !== seen ? ['new', w.icon || 'check', title]
    : ['', '', ''];
  return { look, icon, stop: !!w?.stop, label: ['Kriya', says.replace(/\.$/, ''), v.title].filter(Boolean).join('. ') };
}
export const resultKey = (v) => (v.work && !v.work.stop ? `${v.work.icon}|${v.work.title}|${v.work.sub ?? ''}` : '');

/** Words to compare names by (as server/universeapps.ts plain). */
export const plain = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[’'`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const short = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const ICON = { working: 'spin', starting: 'spin', done: 'check', stopped: 'circle-stop', failed: 'triangle-alert', waiting: 'clock' };

/** The work's box, as Companion's: { icon, title, sub, stop, rows, next, acts, fine, sent, alert, warnings } or null. */
function workView(s, l) {
  const next = s.waiting.map((w) => ({ id: w.id, text: `Next: ${short(w.text, 60)}` }));
  const j = s.job;
  const rows = j?.parts.length ? j.parts.map((p) => ({ app: p.app, name: l.nameOf(p.app), icon: ICON[p.s] ?? 'clock', text: p.t, show: p.s !== 'waiting' && l.front !== p.app })) : null;
  const sent = j?.sent.length ? j.sent.map((x) => ({ app: l.nameOf(x.app), label: x.label })) : null;
  const undo = s.undo && j?.steps ? [['undo', 'Undo it', '']] : [];
  if (s.phase === 'asking' && s.ask) {
    const voice = s.ask.voiceAllowed;
    const told = `${s.ask.question} ${s.ask.detail}`.toLowerCase();
    const to = s.ask.recipients.filter((r) => !told.includes(r.toLowerCase()));
    const about = !to.length && s.ask.target && !told.includes(s.ask.target.toLowerCase()) ? `For: ${s.ask.target}.` : '';
    return {
      icon: 'circle-help', title: s.ask.question, sub: [to.length ? `To ${to.join(', ')}.` : '', about, s.ask.detail].filter(Boolean).join(' '), warnings: s.ask.warnings, alert: true, asks: true, stop: true, next,
      acts: [['yes', voice ? 'Yes, send it' : 'Yes, do it', 'go'], ['no', 'No', '']],
      fine: !voice ? 'This needs a click. A spoken yes is not enough.' : l.mic === 'listening' && !l.muted && !l.hold && !l.other ? 'Or say “Yes, send it”.' : '',
    };
  }
  if (s.phase === 'working') return { icon: 'spin', title: j.title || 'Working on it', sub: '', stop: true, rows, next };
  if (s.phase === 'note') return { icon: s.note.icon, title: s.note.title, sub: s.note.sub ?? '', acts: s.redo ? [['redo', 'Put it back', '']] : [] };
  if (s.phase === 'cut') return { icon: 'clock', title: 'Kriya was restarted in the middle of this', sub: short(s.cut), acts: [['cut-go', 'Go on', 'go'], ['cut-leave', 'Leave it', '']] };
  if (s.phase === 'notready') return { icon: 'triangle-alert', title: 'Kriya can’t work right now', sub: s.error ?? '', alert: true, acts: [['again', 'Choose a model', 'go']] };
  if (s.phase === 'stopped') return { icon: 'circle-stop', title: j.title || 'Stopped', sub: j.steps ? 'What was finished is still there.' : 'Nothing was changed.', rows, acts: [['go-on', 'Go on', 'go'], ...undo], sent };
  if (s.phase === 'failed') return { icon: 'triangle-alert', title: 'That didn’t work', sub: j.title, alert: true, rows, acts: [['go-on', 'Go on', ''], ...undo], sent };
  if (s.phase === 'done') return { icon: 'check', title: short(j.title, 400), sub: '', rows: rows && rows.length > 1 ? rows : null, sent };
  return null;
}

const START = { first: () => 'Ready when you are.', soon: (n) => `Starting in ${n}`, hold: () => 'Waiting for you.', gone: () => 'Choose a model to go on.', none: () => 'No model is ready.' };

/** Everything Kriya's window shows. s: the server's state (or null); l: what the page knows. */
export function view(s, l) {
  const hint = l.muted ? '' : 'Just say what you want done.';
  const ear = earView({ ...l, hint, otherSays: 'Kriya is open in another window and listens there.', working: s?.phase === 'working' });
  if (l.step === 'session' && l.muted) ear.heard = l.note || (l.heard ? `“${l.heard}”` : 'Type what you want done, or unmute and say it.');
  if (l.step === 'start' || l.step === 'loading') ear.heard = '';
  if (l.step === 'loading') return { ...ear, work: { icon: 'spin', title: l.why || 'One moment…', acts: [] } };
  if (l.step === 'failed') return { ...ear, heard: '', work: { icon: 'triangle-alert', title: 'Kriya can’t start here', sub: l.why, alert: true, acts: [['reload', 'Try again', 'go']] } };
  if (l.step === 'start') {
    const st = l.start;
    const soon = st.mode === 'soon';
    const acts = st.mode === 'none' ? [['reload', 'Look again', 'go']] : [['start', soon ? 'Start now' : 'Start', 'go'], ...(soon ? [['wait', 'Don’t start yet', '']] : [])];
    return { ...ear, start: { ...st, line: START[st.mode](l.left) }, work: { icon: st.why ? 'triangle-alert' : '', title: st.why, sub: st.mode === 'none' ? 'Sign in to an engine in Kriya’s settings first.' : '', acts, alert: st.mode === 'gone' } };
  }
  const trouble = micTrouble(l);
  let work = s ? workView(s, l) : null;
  if (trouble && !work) work = trouble;
  else if (trouble) ear.acts = trouble.acts;
  if (l.lost) work = { ...(work ?? {}), fine: 'No connection to Kriya. Trying again…' };
  return { ...ear, work, ask: true };
}

/** The orange line in Kriya's window: where the last change is, when it is not on the screen. Rows say it while there are any. */
export function elsewhere(s, front, seen) {
  if (!s?.job || s.phase === 'working' || s.phase === 'asking') return null;
  const last = s.job.sent.at(-1)?.app;
  return last && last !== front && !seen && s.job.state !== 'undone' ? last : null;
}

/** The Undo button in the top line: { label, on }. */
export const undoView = (s) => (s?.phase === 'working' || s?.phase === 'asking' ? { label: 'Stop and undo', on: true } : s?.undo ? { label: `Undo: ${s.undo}`, on: true } : { label: 'Undo Kriya’s work', on: false });
