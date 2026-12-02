// Phone macros (Kriya item 84, docs/PHONE-MACROS.md): small, versioned scripts per app ("whatsapp.send_message"),
// run in ONE verb call with no model in the loop, like a Selenium script. Each step is one of the phone bridge's own
// batch steps (open, close, tap, type, wait_for, scroll_to, back, key, …: host/pb_drive.go `act`), aimed at elements
// by text / resource id / content description (never coordinates), and followed by an `expect` check polled on the
// screen until it holds (the chat header shows {contact}, the field holds {text}). The first failed expectation stops
// the run and says where (the step, the screen, a screenshot) so the agent carries on by hand.
//
// Safety: a step marked `gate: "send"` (or any tap whose target reads like Send / Pay / Post: the send guard of
// device_tap, lib/ui.mjs isOutward) stops with "ready to send" and a screenshot unless the run has an APPROVED
// approval_id (outward_check, action android-device.send, target the app's package); only then is that one tap sent
// to the bridge with approved:true, and its `expect` checks the sent bubble. The bridge refuses an unapproved outward
// tap by itself too.
//
// Plain functions over an injected driver, so the tests run them against recorded screens (test/macro-world.mjs):
//   drv.dump() → {nodes, pkg}            drv.act(steps, {approved}) → {steps, failed, nodes, pkg, sensitive}
//   drv.screenshot() → path              drv.outwardCheck(approvalId, target)  (throws when not approved)
//   drv.resolvePackage(name) → pkg       drv.sleep(ms)  drv.now()  (optional; real time by default)
// and a small key-value store (store.get / store.set) for what the OTP relay has seen and the pending gates.
import { isOutward, label, tapElement } from './ui.mjs';
import { sensitiveScreen } from './sensitive.mjs';

// ---------------------------------------------------------------- the format
export const ACTIONS = ['open', 'close', 'tap', 'type', 'wait_for', 'scroll_to', 'scroll', 'back', 'back_until', 'home', 'key', 'wait', 'hide_keyboard', 'read', 'call', 'wait_new'];
const STEP_KEYS = new Set([...ACTIONS, 'id', 'note', 'expect', 'timeout_s', 'gate', 'ready', 'optional', 'if', 'unless', 'url', 'into', 'verify', 'retries', 'keep_keyboard', 'enter', 'long', 'dir', 'times', 'max', 'reopen', 'in_row_of', 'pick', 'extract', 'as', 'time', 'newer_than', 'with', 'every_s']);
const SEL_KEYS = new Set(['text', 'text_contains', 'text_starts', 'desc', 'id', 'hint', 'any', 'within', 'clickable', 'edit', 'pick']);
const EXPECT_KINDS = ['visible', 'gone', 'field', 'focused', 'app', 'last'];
const NAME = /^[a-z][a-z0-9_]{0,40}$/;
const VAR = /\{([a-z_][a-z0-9_]*)\}/gi;
export const MAX_STEPS = 40;

/** A full macro id: "whatsapp.send_message". */
export const macroId = (m) => `${m.app}.${m.name}`;

/** Every {name} a value mentions (deep). */
function refs(v, out = new Set()) {
  if (typeof v === 'string') for (const m of v.matchAll(VAR)) out.add(m[1]);
  else if (Array.isArray(v)) v.forEach((x) => refs(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => refs(x, out));
  return out;
}

function checkSelector(s, where, errs) {
  if (typeof s === 'string') { if (!s.trim()) errs.push(`${where}: an empty selector`); return; }
  if (!s || typeof s !== 'object' || Array.isArray(s)) { errs.push(`${where}: a selector is text or {text, id, desc, …}`); return; }
  if ('x' in s || 'y' in s) { errs.push(`${where}: no coordinates: aim at the element by text, id or desc`); return; }
  for (const k of Object.keys(s)) if (!SEL_KEYS.has(k)) errs.push(`${where}: unknown selector key "${k}"`);
  if (s.any) { if (!Array.isArray(s.any) || !s.any.length) errs.push(`${where}: any is a list of selectors`); else s.any.forEach((x, i) => checkSelector(x, `${where}.any[${i}]`, errs)); }
  else if (!['text', 'text_contains', 'text_starts', 'desc', 'id', 'hint'].some((k) => s[k] != null)) errs.push(`${where}: a selector needs text, text_contains, text_starts, desc, id or hint`);
  if (s.within) checkSelector(s.within, `${where}.within`, errs);
  if (s.pick && !['first', 'last', 'top', 'bottom'].includes(s.pick)) errs.push(`${where}: pick is first, last, top or bottom`);
}

function checkExpect(e, where, errs) {
  const list = Array.isArray(e) ? e : [e];
  list.forEach((x, i) => {
    const w = `${where}[${i}]`;
    if (!x || typeof x !== 'object') return errs.push(`${w}: an expectation is an object`);
    const kinds = EXPECT_KINDS.filter((k) => k in x);
    if (kinds.length !== 1) return errs.push(`${w}: one of ${EXPECT_KINDS.join(', ')}`);
    const k = kinds[0];
    if (k === 'app') { if (typeof x.app !== 'string') errs.push(`${w}: app is a package`); return; }
    if (k === 'focused' && x.focused === true) return;
    checkSelector(x[k], `${w}.${k}`, errs);
    if ((k === 'field' || k === 'last') && x.equals == null && x.contains == null) errs.push(`${w}: ${k} needs equals or contains`);
  });
}

/**
 * Check a macro; returns it normalised ({app, name, version, package, params, steps, …}) or throws one Error listing
 * every problem. `known`: other macros' ids, for `call` / `wait_new` (unchecked when null); `returnsOf(id)`: what a
 * called macro returns (its `returns`), so later steps may use them (without it, names after a call go unchecked).
 */
export function parseMacro(raw, { known = null, returnsOf = null } = {}) {
  const errs = [];
  const m = typeof raw === 'string' ? JSON.parse(raw) : structuredClone(raw ?? {});
  if (!NAME.test(m.app ?? '')) errs.push('app: lowercase letters, digits and _ (like "whatsapp")');
  if (!NAME.test(m.name ?? '')) errs.push('name: lowercase letters, digits and _ (like "send_message")');
  m.version = m.version == null ? 1 : m.version;
  if (!Number.isInteger(m.version) || m.version < 1) errs.push('version: a whole number from 1');
  if (m.package != null && !/^[A-Za-z][\w]*(\.[A-Za-z0-9_]+)+$/.test(m.package)) errs.push('package: an Android package name');
  m.params = m.params ?? {};
  if (typeof m.params !== 'object' || Array.isArray(m.params)) errs.push('params: {name: {required, default, description}}');
  for (const [k, p] of Object.entries(m.params)) if (!NAME.test(k) || (p && typeof p !== 'object')) errs.push(`params.${k}: a lowercase name with {required?, default?, description?}`);
  if (!Array.isArray(m.steps) || !m.steps.length || m.steps.length > MAX_STEPS) errs.push(`steps: 1 to ${MAX_STEPS}`);
  // names a step may use: params, package, then what earlier steps set (read `as`, call / wait_new outputs)
  const names = new Set([...Object.keys(m.params ?? {}), 'package']);
  let lenient = false;
  (m.steps ?? []).forEach((s, i) => {
    const w = `steps[${i}]${s?.id ? ` (${s.id})` : ''}`;
    if (!s || typeof s !== 'object') return errs.push(`${w}: a step is an object`);
    const acts = ACTIONS.filter((a) => a in s);
    if (acts.length !== 1) return errs.push(`${w}: exactly one of ${ACTIONS.join(', ')}`);
    for (const k of Object.keys(s)) if (!STEP_KEYS.has(k)) errs.push(`${w}: unknown key "${k}"`);
    const a = acts[0];
    if (['tap', 'wait_for', 'back_until', 'read'].includes(a)) checkSelector(s[a], `${w}.${a}`, errs);
    if (a === 'type') { if (typeof s.type !== 'string') errs.push(`${w}: type is the text`); if (s.into) checkSelector(s.into, `${w}.into`, errs); }
    if (a === 'scroll_to' && typeof s.scroll_to !== 'string') errs.push(`${w}: scroll_to is the text to bring into view`);
    if ((a === 'open' || a === 'close') && typeof s[a] !== 'string') errs.push(`${w}: ${a} is an app (package or {package})`);
    if (a === 'read') { if (!NAME.test(s.as ?? '')) errs.push(`${w}: read needs as (a name)`); if (s.in_row_of) checkSelector(s.in_row_of, `${w}.in_row_of`, errs); if (s.time) checkSelector(s.time, `${w}.time`, errs); if (s.extract && !['otp', 'text'].includes(s.extract)) errs.push(`${w}: extract is otp or text`); }
    if (a === 'call' || a === 'wait_new') {
      const target = a === 'call' ? s.call : s.wait_new?.macro;
      if (typeof target !== 'string') errs.push(`${w}: ${a === 'call' ? 'call is a macro id' : 'wait_new: {macro, with, value, key}'}`);
      else if (known && !known.includes(target)) errs.push(`${w}: no macro "${target}"`);
      if (a === 'wait_new' && (!NAME.test(s.wait_new?.value ?? '') || typeof s.wait_new?.key !== 'string')) errs.push(`${w}: wait_new needs value (the output to compare) and key (where the last seen one is kept)`);
    }
    if (s.gate != null && (s.gate !== 'send' || a !== 'tap')) errs.push(`${w}: gate is "send", on a tap step`);
    if (s.ready != null) { if (s.gate == null) errs.push(`${w}: ready is for a gate step`); checkExpect(s.ready, `${w}.ready`, errs); }
    if (s.expect != null) checkExpect(s.expect, `${w}.expect`, errs);
    if (!lenient) for (const r of refs(s)) if (!names.has(r)) errs.push(`${w}: {${r}} is not a param or an earlier step's output`);
    // what this step makes available to the later ones
    if (a === 'read') { names.add(s.as); names.add(`${s.as}_text`); names.add(`${s.as}_from`); }
    if (a === 'call' || a === 'wait_new') {
      const target = a === 'call' ? s.call : s.wait_new?.macro;
      const outs = returnsOf ? returnsOf(target) : null;
      if (outs) outs.forEach((o) => names.add(o)); else lenient = true;
      if (a === 'wait_new' && s.wait_new?.value) names.add(s.wait_new.value);
    }
  });
  if (errs.length) throw new Error(`macro ${m.app ?? '?'}.${m.name ?? '?'} is not valid:\n- ${errs.join('\n- ')}`);
  return m;
}

// ---------------------------------------------------------------- params
/** {name} → value in every string of v (deep). Unknown names throw. */
export function fill(v, vars) {
  if (typeof v === 'string') return v.replace(VAR, (m, k) => { if (!(k in vars)) throw new Error(`{${k}} has no value`); return String(vars[k] ?? ''); });
  if (Array.isArray(v)) return v.map((x) => fill(x, vars));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars)]));
  return v;
}

/** The call's params checked against the macro's: required ones present, defaults filled, strings ≤ 2000. */
export function bindParams(m, given = {}) {
  const out = {};
  for (const [k, p] of Object.entries(m.params ?? {})) {
    let v = given[k];
    if (v == null || v === '') v = p?.default;
    if ((v == null || v === '') && p?.required) throw new Error(`${macroId(m)} needs ${k}${p.description ? ` (${p.description})` : ''}`);
    out[k] = v == null ? '' : String(v).slice(0, 2000);
  }
  for (const k of Object.keys(given)) if (!(k in (m.params ?? {}))) throw new Error(`${macroId(m)} has no param ${k} (it takes ${Object.keys(m.params ?? {}).join(', ') || 'none'})`);
  out.package = m.package ?? '';
  return out;
}

// ---------------------------------------------------------------- selectors and expectations
// b21: apps put invisible characters around names (WhatsApp's search field held U+200B + "Chinnu"): zero-width and
// bidi / format characters go, NBSP (any whitespace run) is one space, trimmed. Applied to BOTH sides of every text
// check (selectors, field / last equals and contains, the type step's read-back, one-time codes, the send guard).
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** Text as the user reads it: invisible characters dropped, spaces (NBSP too) collapsed, trimmed. */
/** What the send guard judges for a tap on node n: the names of the element the tap lands on (lib/ui.mjs tapElement). */
function guardNamesAt(nodes, n) {
  const te = tapElement(nodes, (n.b[0] + n.b[2]) / 2, (n.b[1] + n.b[3]) / 2);
  return te.el ? te.names : [label(n), n.desc].filter(Boolean);
}

export const cleanText = (s) => String(s ?? '').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
const norm = (s) => cleanText(s).toLowerCase();
const shortId = (id) => String(id ?? '').replace(/^.*:id\//, '');
const idMatch = (n, id) => n.id === id || shortId(n.id) === shortId(id);
const within = (n, box) => n.x >= box[0] && n.x <= box[2] && n.y >= box[1] && n.y <= box[3];
/** A field's value: its text unless that is only the hint. */
export const fieldValue = (n) => (n.text && norm(n.text) !== norm(n.hint) ? n.text : '');
// b23 (item 95): after Send, WhatsApp's empty message field read as text "Message" with no hint (u2), and the
// post-send check "the field is empty" stopped a run whose message was sent. A placeholder counts as empty there.
const PLACEHOLDER = /^(message|type a message|write a message|send a message|enter (a |your )?message|add a (caption|comment)|reply|search)\s*(…|\.\.\.)?$/i;
/** Does a field showing v only show its placeholder (its hint or description, or a generic "Message" / "Type a message")? */
export const isPlaceholder = (n, v) => !!cleanText(v) && (norm(v) === norm(n.hint) || norm(v) === norm(n.desc) || PLACEHOLDER.test(cleanText(v)));

function nodeMatches(n, s) {
  if (typeof s === 'string') return norm(n.text) === norm(s) || norm(n.desc) === norm(s);
  if (s.id != null && !idMatch(n, s.id)) return false;
  if (s.desc != null && norm(n.desc) !== norm(s.desc)) return false;
  if (s.hint != null && norm(n.hint) !== norm(s.hint)) return false;
  if (s.text != null && norm(n.edit ? fieldValue(n) : label(n)) !== norm(s.text)) return false;
  if (s.text_contains != null && !norm(label(n)).includes(norm(s.text_contains))) return false;
  if (s.text_starts != null && !norm(label(n)).startsWith(norm(s.text_starts))) return false;
  if (s.clickable != null && !!n.click !== s.clickable) return false;
  if (s.edit != null && !!n.edit !== s.edit) return false;
  return true;
}

/** Every node `s` matches (document order). */
export function findAll(nodes, s) {
  if (s && typeof s === 'object' && s.any) {
    for (const alt of s.any) { const hit = findAll(nodes, s.pick && typeof alt === 'object' ? { pick: s.pick, ...alt } : alt); if (hit.length) return hit; }
    return [];
  }
  let hits = nodes.filter((n) => nodeMatches(n, s));
  if (s && typeof s === 'object' && s.within) {
    const box = find(nodes, s.within);
    hits = box ? hits.filter((n) => within(n, box.b)) : [];
  }
  return hits;
}

/** The one node `s` means: its `pick` (first in the tree by default; top / bottom by place), or null. */
export function find(nodes, s) {
  const hits = findAll(nodes, s);
  if (!hits.length) return null;
  const pick = (typeof s === 'object' && s.pick) || 'first';
  if (pick === 'last') return hits.at(-1);
  if (pick === 'top') return [...hits].sort((a, b) => a.y - b.y)[0];
  if (pick === 'bottom') return [...hits].sort((a, b) => b.y - a.y)[0];
  return hits[0];
}

/** How a selector reads in a message. */
export function describe(s) {
  if (typeof s === 'string') return `"${s}"`;
  if (!s) return '?';
  if (s.any) return s.any.map(describe).join(' or ');
  const bits = [];
  if (s.text != null) bits.push(`"${s.text}"`);
  if (s.text_contains != null) bits.push(`containing "${s.text_contains}"`);
  if (s.text_starts != null) bits.push(`starting "${s.text_starts}"`);
  if (s.desc != null) bits.push(`desc "${s.desc}"`);
  if (s.hint != null) bits.push(`hint "${s.hint}"`);
  if (s.id != null) bits.push(`id ${shortId(s.id)}`);
  return bits.join(' ');
}

/** The row a node is in: the smallest clickable node around it (a chat row, a conversation), else itself. */
export function rowOf(nodes, n) {
  const around = nodes.filter((m) => m !== n && m.click && m.b[0] <= n.b[0] && m.b[1] <= n.b[1] && m.b[2] >= n.b[2] && m.b[3] >= n.b[3]);
  around.sort((a, b) => (a.b[2] - a.b[0]) * (a.b[3] - a.b[1]) - (b.b[2] - b.b[0]) * (b.b[3] - b.b[1]));
  return around[0] ?? n;
}

/** One expectation on a screen: {ok, why}. */
export function check(e, nodes, pkg) {
  if ('app' in e) return pkg === e.app ? { ok: true } : { ok: false, why: `${e.app} is not in front (${pkg || 'nothing'} is)` };
  if ('visible' in e) return find(nodes, e.visible) ? { ok: true } : { ok: false, why: `${describe(e.visible)} is not on screen` };
  if ('gone' in e) return find(nodes, e.gone) ? { ok: false, why: `${describe(e.gone)} is still on screen` } : { ok: true };
  if ('focused' in e) {
    const pool = e.focused === true ? nodes : findAll(nodes, e.focused);
    const f = pool.find((n) => n.focus && n.edit);
    return f ? { ok: true } : { ok: false, why: `${e.focused === true ? 'no field' : describe(e.focused)} has not taken the focus` };
  }
  const isField = 'field' in e;
  const sel = isField ? e.field : e.last;
  const n = isField ? find(nodes, sel) : find(nodes, typeof sel === 'object' ? { pick: 'bottom', ...sel } : sel);
  if (!n) return { ok: false, why: `${describe(sel)} is not on screen` };
  const v = isField ? fieldValue(n) : label(n);
  if (e.equals != null && norm(v) !== norm(e.equals) && !(isField && cleanText(e.equals) === '' && isPlaceholder(n, v))) return { ok: false, why: `${isField ? 'the field' : 'the last one'} (${describe(sel)}) holds "${clip(v, 60)}", not "${clip(e.equals, 60)}"`, value: v };
  if (e.contains != null && !norm(v).includes(norm(e.contains))) return { ok: false, why: `${isField ? 'the field' : 'the last one'} (${describe(sel)}) holds "${clip(v, 60)}", without "${clip(e.contains, 60)}"`, value: v };
  return { ok: true };
}
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

// ---------------------------------------------------------------- one-time codes
const OTP_WORDS = /\b(otp|one[- ]?time|code|passcode|password|pin|verification|verify|auth\w*|login|log in|sign[- ]?in)\b/gi;
/** The one-time code in a message ("482913 is your OTP…", "Your code: 77-31-90"): {code, at} or null. */
export function extractOtp(text) {
  const t = String(text ?? '').replace(INVISIBLE, '').replace(/\u00a0/g, ' ');
  const words = [...t.matchAll(OTP_WORDS)].map((m) => m.index);
  const cands = [];
  for (const m of t.matchAll(/(?<![\w₹$.,:/-])(\d{3}[- ]\d{3}|\d{2}-\d{2}-\d{2}|\d{4,8})(?![\w.,:/]|-\d)/g)) {
    const before = t.slice(Math.max(0, m.index - 16), m.index);
    if (/(rs\.?|inr|₹|\$|a\/c|xx|ending( in)?|ends with|account|card|order|no\.|#)\s*$/i.test(before)) continue; // an amount, an account, a card, an order
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 3);
    if (/^\s*(am|pm)/i.test(after)) continue;
    const d = words.length ? Math.min(...words.map((w) => Math.abs(w - m.index))) : 1000;
    cands.push({ code: m[0].replace(/[- ]/g, ''), d, len: m[0].replace(/[- ]/g, '').length, at: m.index });
  }
  if (!cands.length || !words.length) return null; // a number nobody calls a code is not one
  cands.sort((a, b) => a.d - b.d || Math.abs(a.len - 6) - Math.abs(b.len - 6) || a.at - b.at);
  return cands[0];
}

/** A list's time label ("Now", "3 min", "10:55", "9:05 PM", "Mon") → ms since the epoch (local time), or null. */
export function parseListTime(s, now = Date.now()) {
  const t = String(s ?? '').trim().toLowerCase();
  if (!t) return null;
  if (/^(now|just now)$/.test(t)) return now;
  let m = /^(\d{1,2})\s*min/.exec(t);
  if (m) return now - Number(m[1]) * 60000;
  m = /^(\d{1,2})\s*h(our|r)?s?\b/.exec(t);
  if (m) return now - Number(m[1]) * 3600000;
  m = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/.exec(t);
  if (m) {
    let h = Number(m[1]) % (m[3] ? 12 : 24);
    if (m[3] === 'pm') h += 12;
    const d = new Date(now);
    d.setHours(h, Number(m[2]), 0, 0);
    if (d.getTime() > now + 60000) d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  if (/^yesterday$/.test(t)) return now - 86400000;
  return now - 2 * 86400000; // a weekday or a date: older than a day
}

/** newer_than: an ISO time, epoch ms, or an age ("90s", "5m", "1h") → ms since the epoch; "" → null. */
export function parseNewerThan(v, now = Date.now()) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const age = /^(\d+)\s*(s|m|h)$/i.exec(s);
  if (age) return now - Number(age[1]) * { s: 1000, m: 60000, h: 3600000 }[age[2].toLowerCase()];
  if (/^\d{12,}$/.test(s)) return Number(s);
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`newer_than: an ISO time, epoch ms or an age like "5m", not "${clip(s, 40)}"`);
  return t;
}

// ---------------------------------------------------------------- the runner
const PENDING_MS = 15 * 60 * 1000;
// b21 (faster runs): on the user's phone a UI read costs ≈ 1.8 s and an act ≈ 3.5 s, and every act already brings back
// the screen the bridge settled after it (host/pb_drive.go observe: two reads agree, or one slow read). That screen is
// used as is by the next step while nothing was sent since (REUSE_MS), instead of reading again until two reads agree
// (on a screen with a moving banner they never do: 7 reads). A read slower than SLOW_READ_MS counts as settled, like
// the bridge's slowRead: the screen has settled by the time it arrives. After hiding the keyboard (the list moves
// late) and after a `wait` the screen is read again.
const REUSE_MS = 3000;
const SLOW_READ_MS = 600;
const POLL_MS = 150;
const sigOf = (nodes) => nodes.map((n) => `${label(n)}|${n.b.join(',')}|${n.focus ? 1 : 0}`).join('\n');
const paramKey = (m, vars) => `gate:${macroId(m)}:${JSON.stringify(Object.keys(m.params ?? {}).sort().map((k) => [k, vars[k]]))}`;
class Stop extends Error { constructor(status, why, extra = {}) { super(why); this.status = status; Object.assign(this, extra); } }

/**
 * Run a macro: {status: done | ready_to_send | stopped | hand_to_user | refused, macro, version, step: {i, n, id,
 * what}, reason, nodes, pkg, screenshot, outputs, did, ms}. ctx: {drv, store, approvalId, lookup(id) → macro}.
 */
export async function runMacro(ctx, macro, given = {}) {
  const t0 = Date.now();
  const drv = ctx.drv;
  const now = () => (drv.now ? drv.now() : Date.now());
  const sleep = (ms) => (drv.sleep ? drv.sleep(ms) : new Promise((r) => setTimeout(r, ms)));
  const did = ctx.did ?? [];
  const pendingKeys = ctx.pendingKeys ?? new Set();
  const vars = bindParams(macro, given);
  const outputs = {};
  let cur = null; // the last screen: {nodes, pkg, at, settled, gen}
  let acts = 0; // acts sent so far: a screen read before the latest one is not the screen now
  if (ctx.screen) cur = { ...ctx.screen, gen: 0 }; // a called macro starts on its caller's last screen
  let i = 0;
  let current = null;

  const seen = (nodes, pkg, settled = false) => {
    cur = { nodes, pkg, at: now(), settled, gen: acts };
    const why = sensitiveScreen(nodes, pkg);
    if (why) throw new Stop('hand_to_user', `this is ${why}: the user finishes it on the phone`);
    return cur;
  };
  // b21: a `close` needs no screen and checks nothing: it goes to the bridge with the next act (close + open in one
  // request: one round trip and one power check less) or before the next read
  let pendingOps = [];
  const flush = async () => {
    if (!pendingOps.length) return;
    const ops = pendingOps;
    pendingOps = [];
    acts++;
    const r = await drv.act(ops, { approved: false, observe: false });
    if (r.failed) throw new Stop('stopped', `could not ${r.failed.op ?? 'close'} ${ops[r.failed.i ?? 0]?.pkg ?? ''}: ${r.failed.message}`);
  };
  const read = async () => {
    await flush();
    const t = now();
    const r = await drv.dump();
    return seen(r.nodes ?? [], r.pkg ?? '', now() - t >= SLOW_READ_MS);
  };
  /** The last screen, when nothing was sent since and it is recent (null otherwise). */
  const recent = () => (cur && cur.gen === acts && now() - cur.at < REUSE_MS ? cur : null);
  /** A settled screen: the last one when it is settled and nothing was sent since; else read until two reads agree
   *  (≤ 4 more; one slow read is enough): after the keyboard hides the list moves. */
  const stableRead = async () => {
    if (recent()?.settled) return cur;
    let a = await read();
    for (let k = 0; k < 4 && !a.settled; k++) {
      await sleep(POLL_MS);
      const b = await read();
      if (sigOf(b.nodes) === sigOf(a.nodes)) break;
      a = b;
    }
    cur.settled = true;
    return cur;
  };
  const bridge = async (steps, { approved = false, observe = true } = {}) => {
    acts++;
    const ahead = approved ? 0 : pendingOps.length; // an approved (outward) tap goes alone
    if (approved) await flush();
    const all = [...pendingOps, ...steps];
    pendingOps = [];
    let r = await drv.act(all, { approved, observe });
    if (ahead && r.failed && (r.failed.i ?? 0) < ahead) throw new Stop('stopped', `could not ${r.failed.op ?? 'close'} ${all[r.failed.i ?? 0]?.pkg ?? ''}: ${r.failed.message}`);
    if (ahead) r = { ...r, steps: (r.steps ?? []).slice(ahead), ...(r.failed ? { failed: { ...r.failed, i: r.failed.i - ahead } } : {}) };
    if (r.sensitive) throw new Stop('hand_to_user', `this is ${r.sensitive}: the user finishes it on the phone`);
    // the bridge settled it; but the list moves late when the keyboard goes: read that one again
    if (observe && r.nodes) seen(r.nodes, r.pkg ?? '', !steps.some((x) => x.op === 'hide_keyboard'));
    return r;
  };
  /** Poll until every expectation holds (≤ timeout_s, default 5 s); throws Stop with the first that does not. */
  const expectAll = async (list, timeoutS = 5) => {
    const exps = (Array.isArray(list) ? list : [list]).filter(Boolean);
    if (!exps.length) return;
    const until = now() + Math.max(0.2, Math.min(60, Number(timeoutS) || 5)) * 1000;
    let snap = recent() ?? await read();
    for (;;) {
      const bad = exps.map((e) => check(e, snap.nodes, snap.pkg)).find((r) => !r.ok);
      if (!bad) return;
      if (now() >= until) throw new Stop('stopped', `expected: ${bad.why}`);
      await sleep(POLL_MS);
      snap = await read();
    }
  };
  const pkgOf = async (app) => (/^[A-Za-z][\w]*(\.[A-Za-z0-9_]+)+$/.test(app) ? app : drv.resolvePackage(app));
  const stepWhat = (s) => {
    const a = ACTIONS.find((k) => k in s);
    const v = s[a];
    if (a === 'tap') return `tap ${describe(v)}${s.gate ? ' (send gate)' : ''}`;
    if (a === 'type') return `type "${clip(v, 40)}"${s.into ? ` into ${describe(s.into)}` : ''}`;
    if (a === 'read') return `read ${describe(v)}`;
    if (a === 'call') return `run ${v}`;
    if (a === 'wait_new') return `wait for a new ${s.wait_new.value} from ${s.wait_new.macro}`;
    if (typeof v === 'string') return `${a} ${clip(v, 50)}`;
    if (v && typeof v === 'object') return `${a} ${describe(v)}`;
    return a;
  };

  /** Tap the element `sel` means on a settled screen; a stale element (it moved since the read) is read again once. */
  async function tapOn(sel, s, approved, first = null) {
    for (let attempt = 0; ; attempt++) {
      const snap = attempt === 0 && first ? first : await stableRead();
      const n = find(snap.nodes, sel);
      if (!n) throw new Stop('stopped', `${describe(sel)} is not on screen`);
      const r = await bridge([{ op: s.long ? 'long_press' : 'tap', x: n.x, y: n.y, expect: { label: label(n), b: n.b } }], { approved });
      if (!r.failed) return n;
      if (r.failed.code === 'stale' && attempt === 0) continue;
      if (r.failed.code === 'needs_approval') throw new Stop('ready_to_send', `"${r.failed.message}" sends: it needs the user's approval`);
      throw new Stop('stopped', `the tap on ${describe(sel)} failed: ${r.failed.message}`);
    }
  }

  async function gate(s, sel) {
    const target = macro.package || cur?.pkg || 'the app';
    if (s.ready) await expectAll(s.ready, 3);
    if (!ctx.approvalId) {
      // remember where it stopped, so the approved run can pick up at the Send button
      if (ctx.store) await ctx.store.set(paramKey(macro, vars), { i, at: now() });
      throw new Stop('ready_to_send', `ready to send: ${describe(sel)} is the next tap`, { target });
    }
    try { await drv.outwardCheck(ctx.approvalId, target); } catch (e) { throw new Stop('refused', `not sent: ${e.message}`, { target }); }
    return true;
  }

  async function step(s) {
    const a = ACTIONS.find((k) => k in s);
    switch (a) {
      case 'open': {
        const pkg = await pkgOf(s.open);
        const r = await bridge([{ op: 'open', pkg, ...(s.url ? { url: s.url } : {}) }]);
        if (r.failed) throw new Stop('stopped', `could not open ${pkg}: ${r.failed.message}`);
        return `opened ${pkg}`;
      }
      case 'close': {
        const pkg = await pkgOf(s.close);
        pendingOps.push({ op: 'close', pkg }); // sent with the next act (or before the next read)
        return `closed ${pkg}`;
      }
      case 'tap': {
        const snap = await stableRead();
        const n = find(snap.nodes, s.tap);
        // the send guard: a gate step, or any tap whose element reads like Send / Pay / Post (b22: judged by the element
        // the tap lands on, like device_tap: a chat row named "C&C Payment Approvals Request" only opens the chat)
        const outward = s.gate === 'send' || (n && guardNamesAt(snap.nodes, n).some((j) => isOutward('', cleanText(j))));
        let approved = false;
        if (outward) approved = await gate(s, s.tap);
        const hit = await tapOn(s.tap, s, approved, approved ? null : snap);
        return `tapped "${clip(label(hit), 40)}"${approved ? ' (approved)' : ''}`;
      }
      case 'type': {
        const text = s.type;
        const fieldSel = s.into ?? null;
        let snap = await stableRead();
        let f = fieldSel ? find(snap.nodes, fieldSel) : snap.nodes.find((n) => n.focus && n.edit);
        if (!f) throw new Stop('stopped', `${fieldSel ? describe(fieldSel) : 'a focused field'} is not on screen`);
        // wait for the focus before typing (a field that is not ready yet drops the first characters). b21: a field
        // without the focus is focused by the bridge's own text step (x, y: it taps the field and waits up to ~1.5 s
        // for a focused field before typing), one request instead of a tap, a read and the text; the read-back below
        // still checks that THIS field holds the text
        let focusAt = f.focus ? null : { x: f.x, y: f.y };
        if (!focusAt) await sleep(250);
        const tries = 1 + Math.max(0, Math.min(3, s.retries ?? 2));
        let got = '';
        for (let k = 0; k < tries; k++) {
          const r = await bridge([{ op: 'text', ...(focusAt ?? {}), text, replace: true, enter: false, keep_keyboard: true }]);
          if (r.failed) throw new Stop('stopped', focusAt && r.failed.code === 'no_focused_field' ? `could not focus ${fieldSel ? describe(fieldSel) : 'the field'}: ${r.failed.message}` : `typing failed: ${r.failed.message}`);
          if (s.verify === false) { got = text; break; }
          snap = r.nodes ? cur : await read(); // the act's own screen shows the field
          const now2 = fieldSel ? find(snap.nodes, fieldSel) : snap.nodes.find((n) => n.focus && n.edit);
          got = now2 ? fieldValue(now2) : '';
          if (norm(got) === norm(text)) break;
          focusAt = now2 && !now2.focus ? { x: now2.x, y: now2.y } : null;
          await sleep(300); // the field lost characters: type it again, replacing what is there
        }
        if (norm(got) !== norm(text)) throw new Stop('stopped', `the field holds "${clip(got, 60)}", not "${clip(text, 60)}" after ${tries} tries`);
        // Enter and hiding the keyboard in one request
        const after = [...(s.enter ? [{ op: 'key', key: 'enter' }] : []), ...(!s.keep_keyboard ? [{ op: 'hide_keyboard' }] : [])];
        if (after.length) await bridge(after);
        return `typed "${clip(text, 40)}"`;
      }
      case 'wait_for': {
        await expectAll([{ visible: s.wait_for }], s.timeout_s ?? 8);
        return `saw ${describe(s.wait_for)}`;
      }
      case 'scroll_to': {
        const r = await bridge([{ op: 'scroll_to', text: s.scroll_to, dir: s.dir ?? (s.scroll_to ? 'down' : 'up'), max: s.max ?? 8 }]);
        if (r.failed) throw new Stop('stopped', r.failed.message);
        return s.scroll_to ? `scrolled to "${clip(s.scroll_to, 40)}"` : 'scrolled to the top';
      }
      case 'scroll': {
        await bridge([{ op: 'scroll', dir: s.scroll, times: s.times ?? 1 }]);
        return `scrolled ${s.scroll}`;
      }
      case 'back': case 'home': {
        await bridge([{ op: a }]);
        return a;
      }
      case 'key': {
        await bridge([{ op: 'key', key: s.key }]);
        return `pressed ${s.key}`;
      }
      case 'wait': {
        await sleep(Math.max(0, Math.min(10, Number(s.wait) || 0)) * 1000);
        if (cur) cur.at = -Infinity; // waited for the screen to change: read it again
        return `waited ${s.wait} s`;
      }
      case 'hide_keyboard': {
        await bridge([{ op: 'hide_keyboard' }]);
        await stableRead(); // the list moves when the keyboard goes: the next step reads the settled screen
        return 'keyboard hidden';
      }
      case 'back_until': {
        const max = Math.max(1, Math.min(6, s.max ?? 3));
        let snap = await stableRead();
        for (let k = 0; k <= max; k++) {
          if (find(snap.nodes, s.back_until)) return k ? `back ×${k}` : 'already there';
          if (k === max) break;
          if (s.reopen && snap.pkg !== (await pkgOf(s.reopen))) await bridge([{ op: 'open', pkg: await pkgOf(s.reopen) }]);
          else await bridge([{ op: 'back' }]);
          snap = await stableRead();
        }
        throw new Stop('stopped', `${describe(s.back_until)} did not come back after ${max} × back`);
      }
      case 'read': {
        const snap = await stableRead();
        let pool = snap.nodes;
        let anchor = null;
        if (s.in_row_of) {
          anchor = find(snap.nodes, typeof s.in_row_of === 'object' ? { pick: 'top', ...s.in_row_of } : s.in_row_of);
          if (!anchor) throw new Stop('stopped', `${describe(s.in_row_of)} is not on screen`);
          const row = rowOf(snap.nodes, anchor);
          pool = snap.nodes.filter((n) => within(n, row.b));
        }
        const sel = typeof s.read === 'object' && s.pick ? { ...s.read, pick: s.pick } : s.read;
        const n = find(pool, sel);
        if (!n) throw new Stop('stopped', `${describe(s.read)} is not on screen`);
        const text = cleanText(label(n));
        if (s.time && s.newer_than) {
          const tNode = find(pool, s.time);
          const limit = parseNewerThan(s.newer_than, now());
          const at = tNode ? parseListTime(label(tNode), now()) : null;
          if (limit != null && at != null && at < limit - 60000) throw new Stop('stopped', `the newest one (${describe(s.in_row_of ?? s.read)}, "${label(tNode)}") is older than newer_than`);
        }
        let value = text;
        if (s.extract === 'otp') {
          const c = extractOtp(text);
          if (!c) {
            if (s.optional) { vars[s.as] = ''; vars[`${s.as}_text`] = text; return `no code in ${describe(s.read)}`; }
            throw new Stop('stopped', `no one-time code in ${describe(s.read)}`);
          }
          value = c.code;
        }
        vars[s.as] = value;
        vars[`${s.as}_text`] = text;
        if (anchor) vars[`${s.as}_from`] = cleanText(label(anchor));
        return `read ${s.as}`;
      }
      case 'call': {
        const sub = ctx.lookup(s.call);
        if (!sub) throw new Stop('stopped', `no macro ${s.call}`);
        await flush();
        const r = await runMacro({ ...ctx, did, pendingKeys, depth: (ctx.depth ?? 0) + 1, screen: recent() }, sub, s.with ?? {});
        if (r.screen) cur = { ...r.screen, gen: acts }; // where it left the phone is the screen now
        Object.assign(vars, r.outputs ?? {});
        if (r.status !== 'done') throw new Stop(r.status, r.reason, { inner: r });
        return `ran ${s.call}`;
      }
      case 'wait_new': {
        const w = s.wait_new;
        const key = `seen:${w.key}`;
        const pend = ctx.store ? await ctx.store.get(`pending:${w.key}`) : null;
        // the approved second run uses the code the first one stopped with (the one the user approved)
        if (pend && ctx.approvalId && now() - pend.at < PENDING_MS) {
          Object.assign(vars, pend.vars ?? {}, { [w.value]: pend.value });
          pendingKeys.add(w.key);
          return `${w.value} from the run that stopped at the send gate`;
        }
        const sub = ctx.lookup(w.macro);
        if (!sub) throw new Stop('stopped', `no macro ${w.macro}`);
        const began = now();
        const until = began + Math.max(0, Math.min(600, Number(s.timeout_s ?? 120))) * 1000;
        let baseline = ctx.store ? (await ctx.store.get(key))?.value : undefined;
        let first = true;
        let last = '';
        for (;;) {
          const r = await runMacro({ ...ctx, approvalId: null, did: [], pendingKeys: new Set(), depth: (ctx.depth ?? 0) + 1, screen: null }, sub, w.with ?? {});
          if (r.screen) cur = { ...r.screen, gen: acts };
          if (r.status === 'hand_to_user') throw new Stop('hand_to_user', r.reason);
          const v = r.status === 'done' ? r.outputs?.[w.value] ?? '' : '';
          if (v) {
            last = v;
            if (ctx.store) await ctx.store.set(key, { value: v, at: now() });
            if (baseline === undefined && first) baseline = v; // nothing seen before: the next new one counts
            else if (v !== baseline) {
              Object.assign(vars, r.outputs, { [w.value]: v });
              if (ctx.store) await ctx.store.set(`pending:${w.key}`, { value: v, vars: r.outputs, at: now() });
              pendingKeys.add(w.key);
              return `new ${w.value} after ${Math.round((now() - began) / 1000)} s`;
            }
          }
          first = false;
          if (now() >= until) throw new Stop('stopped', `no new ${w.value} from ${w.macro} within ${s.timeout_s ?? 120} s${last ? ` (the newest is still the one seen before)` : ''}`);
          await sleep(Math.max(1, Math.min(30, Number(s.every_s ?? 3))) * 1000);
        }
      }
    }
    throw new Stop('stopped', `unknown step ${a}`);
  }

  // the approved run picks up at the gate when the screen is still ready for it (the chat open, the text typed)
  let start = 0;
  if (ctx.approvalId && ctx.store) {
    const g = await ctx.store.get(paramKey(macro, vars));
    const gs = g && macro.steps[g.i];
    if (gs && now() - g.at < PENDING_MS) {
      try { await read(); await expectAll(fill(gs.ready ?? [], vars), 1.5); start = g.i; did.push(`${macroId(macro)}: picked up at step ${g.i + 1} (the screen was still ready)`); } catch (e) { if (!(e instanceof Stop) || e.status === 'hand_to_user') throw e; }
    }
  }

  try {
    for (i = start; i < macro.steps.length; i++) {
      const raw = macro.steps[i];
      if (raw.if && !vars[raw.if]) continue;
      if (raw.unless && vars[raw.unless]) continue;
      current = fill(raw, vars);
      const line = await step(current);
      did.push(line);
      if (current.expect) {
        try { await expectAll(current.expect, current.timeout_s); }
        catch (e) { if (!(e instanceof Stop) || !current.optional) throw e; }
      }
    }
    await flush();
  } catch (e) {
    pendingOps = [];
    if (!(e instanceof Stop)) e = new Stop('stopped', e.message);
    const inner = e.inner;
    let shot = inner?.screenshot ?? null;
    if (!shot && drv.screenshot && (ctx.depth ?? 0) === 0) { try { shot = await drv.screenshot(); } catch {} }
    if (!cur && (ctx.depth ?? 0) === 0) { try { await read(); } catch {} }
    for (const r of macro.returns ?? []) if (vars[r] != null) outputs[r] = vars[r];
    return {
      status: e.status, macro: macroId(macro), version: macro.version, reason: e.message, target: e.target ?? inner?.target,
      step: inner?.step ? { ...inner.step, via: `${macroId(macro)} step ${i + 1}` } : { i, n: macro.steps.length, id: macro.steps[i]?.id ?? '', what: current ? stepWhat(current) : '' },
      nodes: inner?.nodes ?? cur?.nodes ?? [], pkg: inner?.pkg ?? cur?.pkg ?? '', screenshot: shot, outputs, vars, did, ms: Date.now() - t0, screen: cur,
    };
  }
  // done: the gate is used, the pending codes are relayed
  if (ctx.store) {
    await ctx.store.set(paramKey(macro, vars), null);
    if ((ctx.depth ?? 0) === 0) for (const k of pendingKeys) await ctx.store.set(`pending:${k}`, null);
  }
  for (const r of macro.returns ?? []) if (vars[r] != null) outputs[r] = vars[r];
  return { status: 'done', macro: macroId(macro), version: macro.version, outputs, vars, did, nodes: cur?.nodes ?? [], pkg: cur?.pkg ?? '', ms: Date.now() - t0, screen: cur };
}
