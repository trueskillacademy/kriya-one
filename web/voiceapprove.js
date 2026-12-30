// Approvals by voice, hands-free (voice is the main way to approve). Three ways in:
//   - a spoken message to the assistant that is a decision: "approve", "yes, go ahead", "approve the kriya desktop
//     installation", "request changes: shorter". It decides the approval on screen (the focused item's), the one its
//     words name, or the single pending one, and says so; with several pending and none on screen or named it asks
//     which and decides nothing. Ordinary talk ("change the title", a bare "yes") is a message as before.
//   - the clicker's approve / changes: the approval on screen at once; otherwise (an approval with no canvas item, a
//     host worker's, or another item's) the newest pending one, its title said back first, and a second press within
//     CONFIRM_MS confirms (changes then listens for what to change).
//   - from the phone, the master decides it (decide_approval_by_voice, server/canvas.ts).
// Each approval is decided at most once from here (the server refuses a second decision too).
// The parsing is pure, so test/voiceapprove.test.ts checks it without a browser.

const LEAD = String.raw`(?:(?:yes|yeah|yep|ok(?:ay)?|sure|alright|right)[\s,.!]+)?(?:please\s+)?`;
const APPROVE = new RegExp(String.raw`^\s*${LEAD}(?:approved?(?:\s+(?:it|that|this))?|go ahead|looks good|ship it|lgtm|accept(?:ed)?(?:\s+(?:it|that|this))?)(?=$|[\s,.!:;-])(.*)$`, 'is');
const NO = String.raw`(?:(?:no|nope|not yet)[\s,.!]+)?(?:please\s+)?`;
// "request changes …" takes what follows; a bare "changes" only before a pause ("changes to the plan…" is just talk).
const CHANGES = new RegExp(String.raw`^\s*${NO}(?:request(?:ed)?|make|needs?)\s+changes?(?=$|[\s,.!:;-])(.*)$`, 'is');
const BARE_CHANGES = new RegExp(String.raw`^\s*${NO}changes(?:\s+requested)?(\s*(?:[,.!:;-].*)?)$`, 'is');
const SEP = /^\s*(?:[,.!:;-]+\s*|\s+but\s+|\s+with\s+the\s+comment\s+)/i;
const tidy = (s) => s.replace(/^(?:but|and)\s+/i, '').replace(/[\s.!,;:-]+$/, '').trim() || null;

/**
 * A spoken line that decides an approval: { decision: 'approve' | 'changes', comment, ref } or null (just talk).
 * ref: the words right after "approve" that may name the approval ("approve the kriya desktop worker").
 */
export function parseSpoken(text) {
  const t = String(text ?? '');
  let m = t.match(APPROVE);
  if (m) {
    const rest = m[1] ?? '';
    if (!rest.trim() || /^[\s.!]+$/.test(rest)) return { decision: 'approve', comment: null, ref: null };
    if (SEP.test(rest)) return { decision: 'approve', comment: tidy(rest.replace(SEP, '')), ref: null };
    // Words straight after the keyword: a title, or nothing we know ("go ahead with the research": just talk).
    return { decision: 'approve', comment: null, ref: tidy(rest) };
  }
  m = t.match(CHANGES) ?? t.match(BARE_CHANGES);
  if (m) return { decision: 'changes', comment: tidy((m[1] ?? '').replace(/^\s*[,.!:;-]+\s*/, '')), ref: null };
  return null;
}

const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'on', 'in', 'it', 'this', 'that', 'please', 'and', 'my', 'me', 'run', 'approve', 'approved', 'yes', 'go', 'ahead', 'ok', 'okay', 'request', 'changes', 'change']);
const words = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
/** How much of `said` names `title`: the share of its meaningful words found in the title ("install" ~ "installation"). */
export function titleScore(said, title) {
  const ref = words(said).filter((w) => !STOP.has(w));
  if (!ref.length) return 0;
  const t = words(title);
  const hit = (w) => t.some((x) => x === w || (w.length >= 4 && x.length >= 4 && x.slice(0, 5) === w.slice(0, 5)));
  return ref.filter(hit).length / ref.length;
}
const NAMES = 0.6;

/**
 * Which pending approval a parsed line decides. pending: newest first; focusedItemId: the item on screen.
 * { approval, named?, onScreen? } | { ask: [approvals] } | { none: true } (nothing pending) | null (not a decision).
 */
export function resolveApproval(parsed, pending, focusedItemId) {
  if (!parsed) return null;
  if (!pending.length) return { none: true };
  if (parsed.ref) {
    const scored = pending.map((a) => ({ a, s: titleScore(parsed.ref, a.title) })).filter((x) => x.s >= NAMES).sort((x, y) => y.s - x.s);
    if (!scored.length) return null;
    if (scored.length > 1 && scored[1].s === scored[0].s) return { ask: scored.filter((x) => x.s === scored[0].s).map((x) => x.a) };
    return { approval: scored[0].a, named: true };
  }
  const shown = focusedItemId ? pending.find((a) => a.itemId && a.itemId === focusedItemId) : null;
  if (shown) return { approval: shown, onScreen: true };
  if (pending.length === 1) return { approval: pending[0] };
  return { ask: pending };
}

const list = (as) => (as.length === 2 ? `${as[0].title}, and ${as[1].title}` : as.map((a) => a.title).join(', '));

// ---- in the panel ----

const CONFIRM_MS = 10_000;
let deps = null; // web/app/controls.js, web/universe/kriya/talk.js: { api, sent, pending, focusedItemId, speak, speakOn, toast, startListening, voiceTurn }
const deciding = new Set(); // approval ids with a decision on its way or made from here
let armed = null; // { id, kind, until }: the clicker said this title back; the same press again confirms

export function initVoiceApprovals(d) {
  deps = d;
}

/** Say (when spoken replies are on) and show. */
function tell(text, ms = 3500) {
  deps.toast(text, ms);
  if (deps.speakOn()) void deps.speak(text);
}

async function decide(a, decision, comment, extra = {}) {
  if (deciding.has(a.id)) return false;
  deciding.add(a.id);
  try {
    await deps.sent(deps.api(`/api/approvals/${a.id}`, { decision, comment, voice: true, ...extra }), true);
    return true;
  } catch (e) {
    deciding.delete(a.id);
    throw e;
  }
}

/** Does this line decide one of these, or could it mean one? (the OS view: one that came after it was begun) */
export const couldMean = (text, pending) => {
  const r = resolveApproval(parseSpoken(text), pending, null);
  return !!(r?.approval || r?.ask);
};

const open = () => deps.pending().filter((a) => !deciding.has(a.id));

/**
 * A spoken message to the assistant: if it decides an approval, do that and return what to show; null to send it
 * as a message as usual. only(approval): the ones that can be meant (the OS view: those that were there when the person
 * began to speak, or pressed to answer).
 */
export async function approvalFromChat(text, { only = () => true } = {}) {
  if (!deps) return null;
  const parsed = parseSpoken(text);
  const r = resolveApproval(parsed, open().filter(only), deps.focusedItemId());
  if (!r || r.none) return null;
  if (r.ask) {
    tell(`${r.ask.length} approvals are waiting: ${list(r.ask)}. Which one? Say approve and its name.`, 6000);
    return 'Not sent: which approval?';
  }
  const a = r.approval;
  if (parsed.decision === 'changes' && !parsed.comment) {
    tell(`What should change on ${a.title}? Say request changes, then what to change.`, 5000);
    return 'Not sent: what should change?';
  }
  await decide(a, parsed.decision, parsed.comment, { via: 'chat' });
  const said = parsed.decision === 'approve' ? `Approved: ${a.title}.` : `Sent your changes on ${a.title}.`;
  tell(said, 3000);
  return said;
}

/** The clicker's target: the approval on screen, else the newest pending one (said back first). */
function target() {
  const all = open();
  const shown = all.find((a) => a.itemId && a.itemId === deps.focusedItemId());
  return shown ? { a: shown, onScreen: true } : all[0] ? { a: all[0], onScreen: false } : null;
}
/** Not on screen: the first press says the title, the same press again within CONFIRM_MS goes ahead. */
function confirmed(a, kind, ask) {
  if (armed && armed.id === a.id && armed.kind === kind && Date.now() < armed.until) {
    armed = null;
    return true;
  }
  armed = { id: a.id, kind, until: Date.now() + CONFIRM_MS };
  const others = open().length - 1;
  tell(`${ask}${others > 0 ? ` (${others} more waiting)` : ''}`, CONFIRM_MS);
  return false;
}

export function clickerApprove() {
  const t = target();
  if (!t) return deps.toast('No approval waiting');
  if (!t.onScreen && !confirmed(t.a, 'approve', `Approve “${t.a.title}”? Press approve again to confirm.`)) return;
  decide(t.a, 'approve', null).then(
    () => tell(`Approved: ${t.a.title}`, 2500),
    (e) => deps.toast(`Not approved: ${e.message}`, 4000),
  );
}

/** Request changes: what to change is said (as on Android), and sent with the decision. */
export function clickerChanges() {
  const t = target();
  if (!t) return deps.toast('No approval waiting');
  if (!t.onScreen && !confirmed(t.a, 'changes', `Request changes on “${t.a.title}”? Press again, then say what should change.`)) return;
  const a = t.a;
  void deps.startListening(
    {
      label: `${a.title} · changes`,
      kind: 'item',
      deliver: async (text) => {
        deps.voiceTurn();
        await decide(a, 'changes', text);
        if (deps.speakOn()) void deps.speak('Sent your changes.');
        return 'Sent your changes.';
      },
    },
    'say what should change · press again to send',
  );
}
