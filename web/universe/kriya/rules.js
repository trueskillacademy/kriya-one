// Kriya's window in the OS view, without a page (test/kriyawindow.test.ts runs this in node): where it stands, what it says
// it is doing, what its conversation shows, which buttons a request has, and what is read aloud. The page part is
// window.js; talking is talk.js; the server's side is server/universe.ts.

/** The window's sizes, and the lines at the top that it keeps clear of: the desk's own line, and an app's title line. */
export const WIDE = 348;
export const FLOAT = 314;
export const MINI = 60;
export const TOP = 34;
export const HIGH = 92;

export const FORMS = [['left', 'Fix to the left'], ['right', 'Fix to the right'], ['float', 'Small window'], ['mini', 'Icon only']];
export const WAYS = [['hands', 'Hands-free'], ['hold', 'Hold'], ['press', 'Press, press']];
/** What each way means, for the voice settings behind the gear. */
export const wayHint = (w, phone) => ({ hands: 'I listen all the time', hold: phone ? 'Hold the round button while you talk' : 'Hold Space or the round button while you talk', press: phone ? 'Tap to start, tap again to send' : 'Press to start, press again to send' })[w];

const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where the small window or the icon stands: { x, y }, in its area. at: [x, y] as parts of the area, where the person put
 * it, or null: the small window at the top right below an app's title line, the icon at the bottom right in the dock's
 * band. cell: what the person is in (a cell, a text), in the area's pixels: the window steps aside for it.
 */
export function placeAt({ form, at, size, area, cell = null, front = false }) {
  const fit = (x, y) => ({ x: Math.round(Math.max(6, Math.min(x, area.w - size.w - 6))), y: Math.round(Math.max(TOP + 4, Math.min(y, area.h - size.h - 6))) });
  const home = at ? fit(at[0] * area.w, at[1] * area.h) : form === 'float' ? fit(area.w - size.w - (front ? 22 : 16), front ? HIGH + 4 : 48) : fit(area.w - 80, area.h - 76);
  const free = (p) => !cell || !hit({ ...p, ...size }, cell);
  if (free(home)) return home;
  const gap = 12;
  const beside = [[cell.x - size.w - gap, home.y], [cell.x + cell.w + gap, home.y], [home.x, cell.y + cell.h + gap], [home.x, cell.y - size.h - gap]].map(([x, y]) => fit(x, y));
  return beside.find(free) ?? home;
}
/** Dropped close to where it stands by itself: it goes back there, and follows the window's size again. */
export const nearHome = ({ form, x, y, size, area }) => form === 'float' && x > area.w - size.w - 46 && y < 130;

/** "Sheets, Budget.xlsx", or the desktop. front: desk.front(). */
export const looking = (front) => (front ? [front.name, front.title && front.title !== front.name ? front.title : ''].filter(Boolean).join(', ') : 'your desktop');
/** What the person points at, in words, or ''. */
export function pointing(front, state) {
  const s = front?.selection;
  const label = typeof s === 'string' ? s : s?.label ?? (state?.selection?.app === front?.id ? state?.selection?.label : '');
  return label ? String(label).slice(0, 80) : '';
}

// ---------------------------------------------------------------- talking

const working = (s) => s?.phase === 'working';
/**
 * The state in one word, and two lines for it. l: { way, muted, take, live, gotIt, mic, note, sending, speaking, phone, lost,
 * ear: companionlib earView of the same l }, s: the server's state, busy: Kriya works on something that is not from here.
 */
export function voiceView(l, s, busy = false) {
  const v = (state, title, sub) => ({ state, title, sub });
  if (l.lost) return v('muted', 'No connection', 'I try again by myself.');
  if (l.paused) return v('muted', 'Paused', 'I do not listen or speak until the desk goes on.');
  if (l.take && l.mic === 'opening') return v('ready', 'Opening the microphone', 'Talk when it says Recording');
  // A take is open: what is said now is kept, and sent when it ends. Red, and its own word (listening is green: nobody talks).
  if (l.take || (l.way === 'hands' && l.rec)) return v('recording', 'Recording', l.live ? `“${l.live}”` : endHint(l));
  if (l.gotIt) return v('thinking', 'Got it', 'Writing it down');
  if (l.speaking) return v('speaking', 'Speaking', l.way === 'hands' ? 'I listen again after this' : '');
  if (l.muted) return v('muted', 'Muted', l.note || 'I cannot hear you');
  // The microphone's own troubles, and who else has it, in Companion's words.
  if (['refused', 'missing', 'failed', 'silent'].includes(l.mic) || l.hold || l.app || l.other || l.away) return v('muted', l.ear.title, l.ear.heard);
  // Classic's words (web/app/voice-ui.js). Before “Working”: it is short, and nothing is heard until it is over.
  if (l.way === 'hands' && l.mic === 'calibrating') return v('calibrating', 'Calibrating background noise…', 'Stay quiet for a moment');
  if (working(s) || l.sending) return v('thinking', s?.job?.parts?.length ? 'Working' : 'Thinking', l.note || (s?.job && s.job.title !== 'Thinking' ? stepLine(s) : ''));
  if (busy && l.way !== 'hands') return v('thinking', 'Thinking', l.note || 'About something else. You can talk to me.');
  if (l.way === 'hands') {
    if (l.mic === 'opening') return v('ready', l.ear.title, l.ear.heard);
    return v('listening', 'Listening', l.note || (l.measured ? 'Calibrated. Just talk' : busy ? 'I am busy with something else too' : 'Just talk'));
  }
  const how = l.phone ? `${l.way === 'hold' ? 'Hold' : 'Tap'} the round button and talk` : l.way === 'hold' ? 'Hold Space and talk' : 'Press Space and talk';
  return v('ready', 'Ready', l.note || how);
}
/**
 * Hands-free, behind the gear: the measuring of the room. l: as for voiceView.
 * { state: 'measuring' | 'ready' | 'failed' | 'off', title, sub }; failed: it could not measure, and sub says why.
 */
export function measureView(l) {
  if (l.muted) return { state: 'off', title: 'Microphone off', sub: 'I measure the room’s noise when you turn it on' };
  if (['refused', 'missing', 'failed', 'silent'].includes(l.mic) || l.hold || l.app || l.other || l.away) return { state: 'failed', title: 'I could not measure the room’s noise', sub: l.ear.heard };
  if (['opening', 'calibrating'].includes(l.mic)) return { state: 'measuring', title: 'Measuring the room’s noise…', sub: l.speaking ? 'I go on when I have finished speaking' : 'Stay quiet for a moment' };
  if (l.mic !== 'listening') return { state: 'off', title: 'Microphone off', sub: '' };
  return { state: 'ready', title: 'Ready', sub: 'The room’s noise is measured. Just talk' };
}
/** How a sentence that is being said ends. */
export const endHint = (l) => l.asks || (l.way === 'hands' ? 'I send it when you pause' : l.way === 'hold' ? 'Let go when you are done' : `${l.phone ? 'Tap' : 'Press'} again when you are done`);
/** Kriya thinks or works, on whatever it is: then Stop is there. s: the server's state, l: talk.js L, master: Kriya's session. */
export const isBusy = (s, l, master) => working(s) || (s?.phase === 'asking' && s.job?.state === 'running') || !!l?.sending || master?.status === 'working' || !!master?.op;
/** The step that runs, in a few words. */
export function stepLine(s) {
  const p = s?.job?.parts?.findLast?.((x) => x.s === 'working');
  return p?.t || s?.job?.title || 'One moment';
}
/** OSVOICE1: throwing a recording away while it runs: by the small ✕ beside its state, and by Esc. */
export const DISCARD = { button: true, esc: true };
/** What the round button does now, for the ones who can't see it. */
export const orbLabel = (l) => (l.muted ? 'Unmute' : l.way === 'hands' ? 'Mute' : l.take ? 'End talking' : l.way === 'hold' ? 'Hold to talk' : 'Start talking');

/** Is this reply read aloud here? Only one to something that was said here by voice; never "that was not for me". */
export const readsAloud = (m, s) => m?.role === 'assistant' && !m.meta?.progress && !m.meta?.background && !m.meta?.notRequest && !/^\s*NO_REQUEST/i.test(m.text ?? '') && !!s?.job?.here && s.job.via === 'voice';

/** A question of Kriya's that waits, not one of Companion's (its own window says that). */
const asks = (m) => m.role === 'event' && m.meta?.kind === 'approval' && m.meta.approval?.status === 'pending' && !m.meta.approval.companion;
/**
 * Does this window say this new message? An answer, a question that waits, or an error. The server names the window it is for
 * (server/inbox.ts): the one that asked, or for a result that was waited for the one the person is at now. No other says it.
 * c: { me: this page's name, spoken: the last thing said here was said by voice, mine: this page sent what Kriya works on,
 *      works: that job runs, or did a moment ago (else this answers something else), focused, lastSent, now, windowMs }
 */
export function readsHere(m, s, c) {
  const meta = m?.meta ?? {};
  if (meta.progress || meta.background || meta.held || meta.notRequest || /^\s*NO_REQUEST/i.test(m?.text ?? '')) return false;
  const answer = m?.role === 'assistant';
  if (!answer && !asks(m) && !(m.role === 'event' && meta.error)) return false;
  if (meta.origin) return meta.origin.includes(`panel:${c.me}`) && (meta.awaited === 'spoken' || c.spoken || readsAloud(m, s));
  // For no window in particular: the page that sent it was loaded again, or the server is an older one.
  return answer ? readsAloud(m, s) && (c.mine || c.focused) && c.works !== false : !!c.spoken && c.now - c.lastSent <= c.windowMs;
}
const ended = (t) => (/[.!?…]$/.test(t) ? t : `${t}.`);
/** What is said of it. brief(text): an answer without a spoken part, in short. */
export function spokenWords(m, brief) {
  if (m.role === 'assistant') return m.meta?.say ?? brief(m.text);
  if (!asks(m)) return m.text;
  const a = m.meta.approval;
  return `Approval needed: ${ended(a.title)}${a.universe ? '' : ' Double-press to answer.'}`;
}

// ---------------------------------------------------------------- the conversation

/** Kriya can't answer until this is done: the button, and where it is in Settings (Classic's links, web/app/chat.js). */
const FIX = { 'no-engine': { label: 'Sign in to an AI', tab: 'signins/accounts' }, 'engine-plan': { label: 'Choose another AI', tab: 'assistant/engines' } };
/** A chat message as a row here: { id, who: 'you' | 'kriya' | 'line' | 'ask', … }, or null: not for this window. */
export function row(m, state) {
  const meta = m.meta ?? {};
  if (m.role === 'user') return { id: m.id, who: 'you', text: m.text, files: meta.attachments ?? [], here: !!meta.universe };
  if (m.role === 'assistant') return /^\s*NO_REQUEST/i.test(m.text) ? null : { id: m.id, who: 'kriya', text: m.text, soft: !!meta.progress, ...(meta.say ? { say: meta.say } : {}) };
  if (m.role === 'activity') return meta.steps?.length ? { id: m.id, who: 'steps', meta: { steps: meta.steps } } : null;
  if (meta.kind === 'approval') {
    const a = meta.approval ?? {};
    // The one of an app is the question below the conversation; decided ones stay as a line.
    if (a.status === 'pending') return a.universe || state?.ask?.id === a.id ? null : { id: m.id, who: 'ask', text: a.title ?? m.text, detail: a.details ?? '', to: a.outward?.recipients ?? [], warnings: a.warnings ?? [], approval: a.id };
    return { id: m.id, who: 'line', text: `${{ approved: 'You said yes', cancelled: 'No longer needed' }[a.status] ?? 'You said no'}: ${a.title ?? m.text}` };
  }
  if (meta.kind === 'compact') return { id: m.id, who: 'line', text: 'Older messages are folded into a summary.' };
  return m.text ? { id: m.id, who: 'line', text: m.text, bad: !!meta.error, worker: meta.workerId ?? null, ...(FIX[meta.kind] ? { fix: FIX[meta.kind] } : {}) } : null;
}
/** A message sent while Kriya works has a row of its own under it: taken in, or waiting (web/sentmark.js). */
export const rows = (chat, state) => chat.flatMap((m) => {
  const r = row(m, state);
  return !r ? [] : r.who === 'you' && m.meta?.sent ? [r, { id: `${m.id}:sent`, who: 'sent', sent: m.meta.sent, here: r.here }] : [r];
});
/** The small window: the last words of each side, and the steps between them. */
export function lastTwo(all) {
  const i = all.findLastIndex((r) => r.who === 'you');
  const sent = all[i + 1]?.who === 'sent' ? [all[i + 1]] : [];
  const after = all.slice(i + 1).filter((r) => r.who !== 'sent' && (r.who !== 'line' || r.bad));
  const steps = after.findLast((r) => r.who === 'steps');
  const last = after.at(-1);
  return [...(i >= 0 ? [all[i], ...sent] : []), ...(steps && steps !== last ? [steps] : []), ...(last ? [last] : [])];
}

/**
 * What is below the conversation: a question, the running request, or what can be done with the last one.
 * { kind: 'ask' | 'work' | 'cut' | 'done' | 'note', title, sub, warnings, to, acts: [[id, label, look]], next } or null.
 */
export function below(s, front, seen = false) {
  if (!s) return null;
  const next = (s.waiting ?? []).map((w) => ({ id: w.id, text: w.text }));
  if (s.phase === 'asking' && s.ask) {
    const told = `${s.ask.question} ${s.ask.detail}`.toLowerCase();
    const to = (s.ask.recipients ?? []).filter((x) => !told.includes(x.toLowerCase()));
    const about = !s.ask.voiceAllowed && s.ask.target && !told.includes(s.ask.target.toLowerCase()) ? `For: ${s.ask.target}. ` : '';
    return { kind: 'ask', title: s.ask.question, sub: `${to.length ? `To ${to.join(', ')}. ` : ''}${about}${s.ask.detail ?? ''}`.trim(), warnings: s.ask.warnings ?? [], acts: [['yes', s.ask.voiceAllowed ? 'Yes, send it' : 'Yes, do it', 'go'], ['no', 'Deny', 'deny']], next };
  }
  // What it does is in the line at the top and in the steps: only what can be done is here.
  if (working(s)) return { kind: 'work', title: '', sub: '', warnings: [], acts: away(s, front, false), next };
  if (s.phase === 'cut') return { kind: 'cut', title: 'Kriya was restarted before this was done', sub: `“${s.cut}”`, warnings: [], acts: [['cut-go', 'Do it again', 'go'], ['cut-leave', 'Leave it', '']], next };
  const acts = [...(s.undo ? [['undo', 'Undo', '']] : []), ...(s.redo ? [['redo', 'Put it back', '']] : []), ...(s.phase !== 'note' && s.job?.goOn ? [['go-on', 'Go on', 'go']] : []), ...away(s, front, seen)];
  if (s.phase === 'note' && s.note) return { kind: 'note', title: s.note.title, sub: s.note.sub ?? '', warnings: [], acts, next };
  if (s.phase === 'stopped' || s.phase === 'failed') return { kind: 'note', title: s.phase === 'stopped' ? 'Stopped' : s.job.title, sub: s.phase === 'stopped' ? (s.job.title !== 'Stopped' ? s.job.title : s.job.steps ? 'What was finished is still there.' : 'Nothing was changed.') : '', warnings: [], acts, next };
  return acts.length || next.length ? { kind: 'done', title: '', sub: '', warnings: [], acts, next } : null;
}
/** "Show me": the last change is somewhere the person does not look. */
function away(s, front, seen) {
  const last = s.job?.sent?.at(-1)?.app;
  return last && last !== front?.id && !seen && s.job.state !== 'undone' ? [['show', 'Show me', '']] : [];
}

/** "2 workers are busy, 1 waits for you", or ''. */
export function crew(workers, given = []) {
  const busy = workers.filter((w) => ['working', 'starting'].includes(w.status)).length;
  const asks = workers.filter((w) => w.status === 'waiting').length;
  if (!busy && !asks) return '';
  return [busy ? `${busy} ${busy === 1 ? 'worker is' : 'workers are'} busy${given.length ? ` (${given.map((g) => g.name).join(', ')})` : ''}` : '', asks ? `${asks} ${asks === 1 ? 'waits' : 'wait'} for an answer` : ''].filter(Boolean).join(', ');
}
