// browser_act: a natural-language GUI instruction ("type 'dgx spark' into the search box and press Enter") split into
// steps, each grounded (the session's vision model, else the DOM) and performed with CDP input events, then one short
// line back that names what found each element ([LocateAnything], [Holo + zoom], [dom]).
import fs from 'node:fs';
import path from 'node:path';
import { KEYS, VIEWPORT, sleep, statePath } from './browser.mjs';
import { drag, menuPath, scrollUntil, selectCustom, setDate, setSlider, JS_HEIGHT, JS_KIND } from './controls.mjs';
import { JS_SNAP, changePhrase, indexOf, namesControl } from './dom.mjs';
import { JS_AT, JS_EDITABLE_AT, containerAt, groundingLine, locate, locateDom } from './ground.mjs';
import { coverCheck, followPopups, noteOwn, returnFromPopup, scan, seenPopups, tidy } from './popups.mjs';
import { movedPhrase, scrollOnce } from './scroll.mjs';
import { frameJs, underAt } from './frames.mjs';

/** Tell the session's canvas view what just happened (it watches the file): the action line and where it clicked. */
export function mark(tab, ev) {
  const EVENT = statePath('event', tab.session);
  const f = `${EVENT}.${process.pid}.tmp`;
  const box = ev.box ? ev.box.map((v, i) => v / (i % 2 ? VIEWPORT.height : VIEWPORT.width)) : null;
  fs.writeFileSync(f, JSON.stringify({ ...ev, box, x: ev.x != null ? ev.x / VIEWPORT.width : null, y: ev.y != null ? ev.y / VIEWPORT.height : null, at: Date.now() }));
  fs.renameSync(f, EVENT);
}

export const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
export const pageLine = ({ url, title }) => clip(`${url}${title ? ` — "${clip(title, 80)}"` : ''}`, 220);

export function normUrl(u) {
  u = String(u).trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(u) || /^localhost(:\d+)?/.test(u)) return `https://${u}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(u)}`;
}

// ---------------------------------------------------------------- parsing
const VERBS = 'click|double[- ]?click|right[- ]?click|tap|press|hit|type|enter|write|input|put|append|fill|scroll|hover|select|choose|check|uncheck|submit|go|open|navigate|visit|wait|search|clear|replace|overwrite|focus|reload|refresh|set|pick|drag|accept|dismiss|answer';
const Q = `["'‘’“”]`;

// ---------------------------------------------------------------- quoted text
// Everything between an opening quote and its closing quote is one piece (the text to type, a name): nothing inside
// is ever read as " into "/" on "/" then "/"and". Straight and curly quotes, mixed as phones and people mix them.
const CLOSERS = { "'": "'’", '‘': "’'", '’': "’'", '"': '"”', '“': '”"', '”': '”"', '`': '`' };
const QUOTE_CHARS = Object.keys(CLOSERS).join('');
/** A quote opens at the start or after a space/bracket ("don't" and "kids'" never open one). */
const opensAt = (s, i) => i === 0 || /[\s([{:=]/.test(s[i - 1]);
// What may follow a closing quote. Text to type (strict): the end, punctuation, or a word the instruction goes on
// with: "'…' into the body", "'…', then press Enter", "'…' (replace)". A letter or any other word never closes it,
// so "don't", "the kids' toys" and "I paid on 7 October" stay inside. Anything else (a name: "click the 'Save'
// button"): anything but a letter or digit.
const AFTER_STRICT = /^(?:\s*$|[.,;:!?…)\]]+(?=\s|$)|\s+(?:into|in|inside|on|onto|to|at|from|with|for|then|and|replacing|overwriting|as|press|hit|click)\b|\s*\()/i;
const AFTER_LOOSE = /^(?:$|[^\p{L}\p{N}])/u;
const unescapeQ = (s) => s.replace(new RegExp(`\\\\(?=[${QUOTE_CHARS}])`, 'g'), '');

/** The quoted piece that opens at s[i]: { text, end } (end: just past the closing quote), or null when s[i] is not a
 *  quote. `\'` (a backslash before any quote) is a literal quote. Quotes of the same kind inside are matched as pairs
 *  ("'press 'Save' in the toolbar' into the notes"); without a closing quote the rest of the string is the text. */
export function readQuoted(s, i = 0, strict = true) {
  const open = s[i];
  if (!CLOSERS[open]) return null;
  const closes = CLOSERS[open];
  const after = strict ? AFTER_STRICT : AFTER_LOOSE;
  const isCloser = (j) => closes.includes(s[j]) && after.test(s.slice(j + 1));
  const scan = (nest) => {
    let depth = 1;
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\' && QUOTE_CHARS.includes(s[j + 1])) { j++; continue; }
      if (isCloser(j)) { if (--depth === 0) return j; continue; }
      if (nest && CLOSERS[s[j]] && [...CLOSERS[s[j]]].some((c) => closes.includes(c)) && opensAt(s, j)) depth++;
    }
    return -1;
  };
  let j = scan(true);
  if (j < 0) j = scan(false);
  if (j < 0) return { text: unescapeQ(s.slice(i + 1)), end: s.length, closed: false };
  return { text: unescapeQ(s.slice(i + 1, j)), end: j + 1, closed: true };
}

/** A JSON object that starts at s[i] ('{"text": "…", "target": "…"}'): { value, end }, or null. */
function readJson(s, i) {
  if (s[i] !== '{') return null;
  for (let k = s.indexOf('}', i); k >= 0; k = s.indexOf('}', k + 1)) {
    try {
      const v = JSON.parse(s.slice(i, k + 1));
      if (v && typeof v === 'object' && !Array.isArray(v)) return { value: v, end: k + 1 };
    } catch {}
  }
  return null;
}

// After these words a quote holds text to type (strict closing); elsewhere it holds a name.
const TEXT_BEFORE = /\b(?:type|enter|write|input|put|append|with|to)\s*$/i;

/** Split on "and"/"then"/","/";" before a verb, never inside quotes or a JSON object. */
export function splitSteps(s) {
  const pieces = [];
  let masked = '';
  for (let i = 0; i < s.length; i++) {
    if (opensAt(s, i) && (CLOSERS[s[i]] || s[i] === '{')) {
      const q = s[i] === '{' ? readJson(s, i) : readQuoted(s, i, TEXT_BEFORE.test(s.slice(0, i)));
      if (q) {
        masked += `\u0000${pieces.push(s.slice(i, q.end)) - 1}\u0000`;
        i = q.end - 1;
        continue;
      }
    }
    masked += s[i];
  }
  const parts = masked.split(new RegExp(`\\s*(?:[,;]\\s*(?:and\\s+)?(?:then\\s+)?|\\s+and\\s+then\\s+|\\s+then\\s+|\\s+and\\s+)(?=(?:${VERBS})\\b)`, 'i'));
  return parts.map((p) => p.trim().replace(/[.!]+$/, '').replace(/\u0000(\d+)\u0000/g, (_, i) => pieces[i])).filter(Boolean);
}

const unq = (s) => s.trim().replace(new RegExp(`^${Q}(.*)${Q}$`), '$1');

// ---------------------------------------------------------------- "type …"
const TYPE_VERB = /^(type|enter|write|input|put|append)\s+/i;
const REPLACE_VERB = /^(?:replace|overwrite)\s+(?:(?:the\s+)?(?:text|content|contents|value)\s+(?:of|in)\s+)?(.+?)\s+with\s+/i;
// An unquoted "type hello in the search box": only a target that names a field splits off ("type meet me on Monday" is
// all text).
const FIELD_WORD = /(?:\bbox|\bfield|\btextbox|\btextarea|\binput|\beditor|\barea|\bbar|\bbody|\bprompt|\bcomposer|\[\d+\])\s*$/i;
const REPLACING = /\s*,?\s*(?:\(\s*(?:replace|replacing|overwrite|overwriting)[^)]*\)|(?:replacing|overwriting)\b.*)$/i;

/** "type '<text>' [into <target>]" and friends → { op: 'type', text, target, mode } (mode: append | replace | auto =
 *  the default with a target: append, but replace in a search box | null = at the cursor of the focused field), { op: 'error' } when the words after the text can't be read, or null. */
export function parseType(t) {
  let m;
  if ((m = t.match(REPLACE_VERB))) {
    const v = valueAt(t, m[0].length);
    return { op: 'type', text: v.text, target: m[1].trim(), mode: 'replace' };
  }
  if (!(m = t.match(TYPE_VERB))) return null;
  const verb = m[1].toLowerCase();
  const rest = t.slice(m[0].length);
  let text, after, mode = verb === 'append' ? 'append' : null;
  const j = readJson(rest, 0);
  if (j) {
    const v = j.value;
    if (typeof v.text !== 'string') return { op: 'error', message: 'the JSON form needs "text": {"text": "…", "target": "…", "mode": "append" | "replace"}' };
    const tg = v.target ?? v.into ?? null;
    if (!['append', 'replace', undefined, null].includes(v.mode)) return { op: 'error', message: `mode is "append" or "replace", not ${JSON.stringify(v.mode)}` };
    return { op: 'type', text: v.text, target: tg ? String(tg) : null, mode: v.mode ?? (tg ? 'auto' : null) };
  }
  const q = readQuoted(rest, 0, true);
  if (q) [text, after] = [q.text, rest.slice(q.end)];
  else {
    // unquoted: the first " into the …" / " in the … box" whose words name a field, else it is all text
    const re = /\s+(into|inside|in|on|onto|to)\s+/gi;
    let hit = null;
    while ((m = re.exec(rest))) {
      const target = rest.slice(m.index + m[0].length).replace(REPLACING, '').replace(/[.!]+$/, '');
      if (FIELD_WORD.test(target) || (/^into$/i.test(m[1]) && /^(?:the\s|\[\d+\]$)/i.test(target))) { hit = m; break; }
    }
    [text, after] = hit ? [rest.slice(0, hit.index), rest.slice(hit.index)] : [rest, ''];
  }
  after = after.trim().replace(/[.!]+$/, '').trim();
  if (REPLACING.test(after)) { mode = 'replace'; after = after.replace(REPLACING, '').trim(); }
  let target = null;
  if (!after) target = null;
  else if ((m = after.match(/^(?:at the end of|after the (?:text|content|contents) (?:of|in))\s+(.+)$/i))) [target, mode] = [m[1], 'append'];
  else if ((m = after.match(/^(?:into|in|inside|on|onto|to)\s+(.+)$/i))) target = m[1];
  else return { op: 'error', message: `can't tell where to type: "${clip(after, 60)}" after the quoted text (say "into <the field>", or use browser_type({text, target}))` };
  return { op: 'type', text, target: target ? target.trim() : null, mode: mode ?? (target ? 'auto' : null) };
}

/** The value at t[i]: a quoted piece, else the rest. */
function valueAt(t, i) {
  const q = readQuoted(t, i, true);
  return q ? { text: q.text } : { text: unq(t.slice(i).replace(/[.!]+$/, '')) };
}
const KEY_ALIASES = { return: 'Enter', enter: 'Enter', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', del: 'Delete', space: ' ', spacebar: ' ',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', 'arrow up': 'ArrowUp', 'arrow down': 'ArrowDown', 'arrow left': 'ArrowLeft', 'arrow right': 'ArrowRight',
  'page up': 'PageUp', 'page down': 'PageDown', pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End' };
const MODS = { alt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, command: 4, meta: 4, shift: 8 };

export function parseKey(s) {
  s = s.toLowerCase().replace(/^the\s+/, '').replace(/\s+(key|button)$/, '').trim();
  let times = 1;
  const t = s.match(/\s+(twice|thrice|(\d+)\s*times)$/);
  if (t) { times = t[1] === 'twice' ? 2 : t[1] === 'thrice' ? 3 : Number(t[2]); s = s.slice(0, t.index); }
  const parts = s.split(/\s*\+\s*|\s*-\s*(?=\w)/);
  let mods = 0, key = null;
  for (const p of parts) {
    if (MODS[p] != null) mods |= MODS[p];
    else key = KEY_ALIASES[p] ?? (KEYS[p] ? p : p.length === 1 ? p : Object.keys(KEYS).find((k) => k.toLowerCase() === p) ?? null);
  }
  return key ? { key, mods, times: Math.min(times, 20) } : null;
}

const DIALOG = '(?:the\\s+)?(?:js\\s+|javascript\\s+|browser\\s+|site\\s+)?(?:dialog|alert|confirm(?:ation)?|prompt|pop-?up|message box)(?:\\s+box)?';
const PROMPT = /^(?:the\s+)?(?:prompt|dialog)(?:\s+box|\s+field)?$/i;

// ---------------------------------------------------------------- "scroll …"
const SCROLL_FILLER = /\b(?:more|further|again|please|some|the page|page|a|bit)\b/gi;
/** "scroll …" → { op: 'scroll', dir, frac | px | edge, times, target } (target: "[12]", "the cart drawer", "the list
 *  near 'Subtotal'", null = the topmost scroll container), { op: 'scrollUntil', target, max } (inner containers too),
 *  { op: 'scrollTo', target } (an element), or null when the words can't be read (never a click). */
export function parseScroll(text) {
  let m;
  const t = text.trim().replace(/[.!]+$/, '');
  if (!/^scroll\b/i.test(t)) return null;
  if ((m = t.match(/^scroll\s+(?:down\s+|up\s+)?(?:until you see|until)\s+(.+?)(?:\s+(?:is|are)\s+(?:visible|shown|on screen|loaded)|\s+(?:appears?|shows up|loads))?(?:\s*\((?:at most\s+)?(\d+)(?:\s+times)?\))?$/i)))
    return { op: 'scrollUntil', target: m[1], max: Math.min(100, Number(m[2] ?? 30)) };
  let rest = t.replace(/^scroll\b\s*/i, '');
  const page = (x) => (x == null || /^(?:the\s+)?(?:whole\s+)?(?:[\w-]+\s+)?(?:page|window|site|document|web ?page)$/i.test(x.trim()) ? null : x.trim());
  // to an edge: "scroll to the bottom [of the drawer]", "scroll the drawer to the top", "scroll down to the end"
  if ((m = rest.match(/^(?:(up|down)\s+)?(?:all the way\s+)?(?:to\s+)?(?:the\s+)?(?:very\s+)?(top|bottom|start|end)(?:\s+of\s+(.+))?$/i)))
    return { op: 'scroll', edge: /top|start/i.test(m[2]) ? 'top' : 'bottom', dir: /top|start/i.test(m[2]) ? -1 : 1, times: 1, target: page(m[3]) };
  if ((m = rest.match(/^(.+?)\s+(?:(?:up|down)\s+)?(?:all the way\s+)?to\s+(?:the\s+)?(?:very\s+)?(top|bottom|start|end)$/i)) && !/^(?:up|down)$/i.test(m[1]))
    return { op: 'scroll', edge: /top|start/i.test(m[2]) ? 'top' : 'bottom', dir: /top|start/i.test(m[2]) ? -1 : 1, times: 1, target: page(m[1]) };
  // to an element on the page: "scroll to the Pricing section" (found and brought into view, never clicked)
  if ((m = rest.match(/^(?:(?:down|up)\s+)?to\s+(.+)$/i))) return { op: 'scrollTo', target: m[1] };
  // where: "… in / inside / within / on the cart drawer", or the subject: "scroll the cart drawer down"
  let target = null;
  if ((m = rest.match(/^(.*?)\s*\b(?:in|inside|within|on|over)\s+(.+)$/i))) [rest, target] = [m[1], m[2]];
  const AMOUNT = /^(?:up|down|by|\d|half|a\s|an\s|one\s|once|twice|thrice|more|further|again|slightly|$)/i;
  if (!AMOUNT.test(rest)) {
    if (!(m = rest.match(/^(.+?)(?:\s+(?=(?:up|down)\b)(.*))?$/i))) return null;
    if (target) return null; // a subject and a place: unclear
    [target, rest] = [m[1], m[2] ?? ''];
  }
  let dir = 1, frac = null, px = null, times = 1;
  const take = (re, f) => { const x = rest.match(re); if (x) { f(x); rest = rest.replace(re, ' '); } return !!x; };
  take(/\b(up|down)\b/i, (x) => { dir = x[1].toLowerCase() === 'up' ? -1 : 1; });
  take(/\b(?:(\d{1,3})\s*times|(once|twice|thrice))\b/i, (x) => { times = Math.min(50, x[1] ? Number(x[1]) : { once: 1, twice: 2, thrice: 3 }[x[2].toLowerCase()]); });
  take(/(?:\bby\s+)?(\d+(?:\.\d+)?)\s*(?:px|pixels?)\b/i, (x) => { px = Number(x[1]); });
  take(/(?:\bby\s+)?(\d+(?:\.\d+)?)\s*(?:screens?|pages?|screenfuls?)\b/i, (x) => { frac = Number(x[1]); });
  take(/\bhalf\s+(?:of\s+)?(?:a\s+|the\s+)?(?:page|screen)(?:ful)?\b|\bhalf(?:\s+way)?\b/i, () => { frac = 0.5; });
  take(/\b(?:a|one)\s+(?:full\s+)?(?:page|screen)(?:ful)?\b/i, () => { frac = 1; });
  take(/\ba\s+(?:little\s+)?(?:bit|little)\b|\bslightly\b|\ba\s+tad\b/i, () => { frac = 0.35; });
  take(/\ba\s+lot\b/i, () => { frac = 2; });
  if (rest.replace(/\bby\b/gi, ' ').replace(SCROLL_FILLER, ' ').trim()) return null;
  if (frac != null && !(frac > 0)) return null;
  return { op: 'scroll', dir, ...(px != null ? { px: Math.min(20000, px) } : { frac: Math.min(10, frac ?? 0.8) }), times, target: page(target) };
}

export function parseStep(s) {
  let m;
  const t = s.replace(/^(please|now|then)\s+/i, '').trim();
  // dialogs the site opened (alert/confirm/prompt/beforeunload)
  if (new RegExp(`^(?:accept|ok|okay|confirm|approve|leave)\\s+${DIALOG}$|^(?:click|press)\\s+ok\\s+(?:on|in)\\s+${DIALOG}$`, 'i').test(t)) return { op: 'dialog', accept: true };
  if (new RegExp(`^(?:dismiss|cancel|close|reject|decline|stay on)\\s+${DIALOG}$|^(?:click|press)\\s+cancel\\s+(?:on|in)\\s+${DIALOG}$`, 'i').test(t)) return { op: 'dialog', accept: false };
  if ((m = t.match(new RegExp(`^answer\\s+${DIALOG}\\s+with\\s+(${Q}.*${Q}|.+)$`, 'i')))) return { op: 'dialog', accept: true, text: unq(m[1]) };
  // tricky controls
  if ((m = t.match(/^(?:open\s+)?(?:the\s+)?menu\s+(.+)$/i)) || ((m = t.match(/^(?:click|open|hover|go to)\s+(?:on\s+)?(.+>.+)$/i)) && /\s>\s/.test(m[1])))
    return { op: 'menu', items: m[1].split(/\s+>\s+/).map((x) => unq(x.trim())).filter(Boolean) };
  if ((m = t.match(/^drag(?:\s+and\s+drop)?\s+(.+?)\s+(?:to|onto|on to|into|over|on)\s+(.+)$/i))) return { op: 'drag', from: m[1], to: m[2] };
  if ((m = t.match(new RegExp(`^(?:pick|choose|select|set)\\s+(?:the\\s+)?date\\s+(${Q}.*${Q}|.+?)\\s+(?:in|on|from|for)\\s+(.+)$`, 'i')))) return { op: 'date', value: unq(m[1]), target: m[2] };
  if ((m = t.match(/^set\s+(.+?)\s+to\s+/i))) return { op: 'set', target: m[1], value: valueAt(t, m[0].length).text };
  if ((m = t.match(/^(?:go to|open|navigate to|visit|load)\s+(?:the\s+)?(?:url\s+|page\s+|website\s+|site\s+)?(\S+)$/i)) && /[./:]/.test(m[1]) && !/^the\b/i.test(m[1]))
    return { op: 'open', url: unq(m[1]) };
  if (/^(?:go\s+)?back$|^go back(?: a page)?$/i.test(t)) return { op: 'back' };
  if (/^(?:go\s+)?forward$/i.test(t)) return { op: 'forward' };
  if (/^(?:reload|refresh)(?: the page)?$/i.test(t)) return { op: 'reload' };
  if ((m = t.match(/^wait\b(?:\s+for)?\s*(\d+(?:\.\d+)?)?\s*(s|sec|secs|seconds?|ms)?/i)))
    return { op: 'wait', ms: Math.min(15000, m[1] ? Number(m[1]) * (m[2] === 'ms' ? 1 : 1000) : 2000) };
  // Scrolling is never a click (item 103): a "scroll …" step the words below can't read is refused, not grounded.
  if (/^scroll\b/i.test(t)) return parseScroll(t) ?? { op: 'error', message: `can't read the scroll "${clip(t, 60)}": say "scroll down", "scroll up half a page", "scroll down 3 times", "scroll down in the cart drawer", "scroll down inside [12]", "scroll the list near 'Subtotal'", "scroll to the bottom of the drawer", "scroll until 'X' is visible" or "scroll to <something on the page>"` };
  if ((m = t.match(/^(?:press|hit|tap)\s+(.+?)$/i)) && parseKey(m[1])) return { op: 'key', ...parseKey(m[1]) };
  // typing: the quoted text is taken whole (parseType); into a target it is appended unless the words say replace
  if ((m = t.match(/^fill(?:\s+in|\s+out)?\s+(.+?)\s+with\s+/i))) return { op: 'type', text: valueAt(t, m[0].length).text, target: m[1], mode: 'replace' };
  if (/^(?:clear|empty)(?:\s+(?:it|this|that|the field))?$/i.test(t)) return { op: 'clear', target: null };
  const typed = parseType(t);
  if (typed) return typed;
  if ((m = t.match(new RegExp(`^search\\s+(?:for\\s+)?(${Q}.*${Q}|.+?)(?:\\s+(?:in|on|using)\\s+(.+))?$`, 'i'))))
    return { op: 'search', text: unq(m[1]), target: m[2] ?? 'the search box' };
  if ((m = t.match(new RegExp(`^(?:select|choose|pick)\\s+(${Q}.*${Q}|.+?)\\s+(?:from|in)\\s+(.+)$`, 'i')))) return { op: 'select', option: unq(m[1]), target: m[2] };
  if ((m = t.match(/^(?:clear)\s+(.+)$/i))) return { op: 'clear', target: m[1] };
  if ((m = t.match(/^(?:hover(?:\s+over)?|mouse over|move (?:the mouse )?(?:to|over))\s+(.+)$/i))) return { op: 'hover', target: m[1] };
  // BR1: a point from a screenshot (browser_screenshot is one image px per CSS px): "click at 412,230", "click at (412, 230)"
  if ((m = t.match(/^(double[- ]?click|right[- ]?click|click|tap)\s+(?:at|on)\s+(?:the\s+point\s+)?\(?\s*(?:x\s*[=:]?\s*)?(\d{1,5}(?:\.\d+)?)\s*[, ]\s*(?:y\s*[=:]?\s*)?(\d{1,5}(?:\.\d+)?)\s*\)?$/i))) {
    const v = m[1].toLowerCase();
    return { op: 'clickAt', x: Number(m[2]), y: Number(m[3]), clicks: /double/.test(v) ? 2 : 1, button: /right/.test(v) ? 'right' : 'left' };
  }
  if ((m = t.match(/^(double[- ]?click|right[- ]?click|click|tap|press|hit|select|choose|check|uncheck|open|focus|submit)\s+(?:on\s+)?(.+)$/i))) {
    const v = m[1].toLowerCase();
    return { op: 'click', target: m[2], clicks: /double/.test(v) ? 2 : 1, button: /right/.test(v) ? 'right' : 'left' };
  }
  return { op: 'click', target: t, clicks: 1, button: 'left' };
}

// ---------------------------------------------------------------- doing
async function find(tab, target, opts) {
  // a control first; else any element by its own text (a plain <div>/<li> with a click handler)
  let f = await locate(tab, target, opts);
  const note = tab.locateNote;
  if (!f && !opts.editable && indexOf(target) == null) f = await locate(tab, target, { ...opts, text: true });
  if (!f && note) throw new Error(`refused: "${clip(target, 60)}": ${note}, and nothing else fits; nothing clicked (browser_read({elements: true}) and use its [n], or describe it differently)`);
  if (!f) throw new Error(`not found on screen: "${clip(target, 80)}" (scroll, or browser_read({elements: true}) and use its [n])`);
  if (!f.inView) throw new Error(`"${clip(target, 80)}" is off screen; scroll first`);
  if (opts.editable && f.via === 'index' && !(await (f.frame ? frameJs(tab, f.frame, JS_EDITABLE_AT, [f.x - f.frame.ox, f.y - f.frame.oy]) : tab.js(JS_EDITABLE_AT, [f.x, f.y])))) throw new Error(`not typed: ${clip(target, 20)} is ${f.under}, not a text field`);
  // A named button/icon/link that came back as a whole panel: refused, never clicked.
  if (!f.exact && namesControl(target)) {
    const c = await containerAt(tab, f);
    if (c.container) throw new Error(`refused: "${clip(target, 60)}" came back as a large container (${c.why}) [${f.via}], not a control; nothing clicked (browser_read({elements: true}) and click by [n], or describe it differently)`);
  }
  return f;
}

const at = (f) => `${f.under || 'element'} at (${Math.round(f.x)},${Math.round(f.y)}) [${f.via === 'index' ? 'element list' : f.via}]`;
/** What a click/hover changed, from snapshots before and after (lib/dom.mjs): " → menu opened", " → nothing changed". */
const snap = (tab, f) => tab.js(JS_SNAP, f ? { x: f.x, y: f.y } : null, 3000).catch(() => null);
async function changed(tab, before, f) {
  if (tab.dialog || !before) return '';
  const p = changePhrase(before, await snap(tab, f));
  return p ? ` → ${p}` : '';
}

// What the page itself got of a click: asked for before the press, read when nothing seems to have come of it, so the
// result tells "it did not get there" from "it did, and the page did nothing" (BROWSERCLICK1). It only tells: a click is
// never repeated, a second one could buy twice. Into a frame it can't see: nothing is said then.
const JS_LISTEN = `(([x, y]) => {
  const s = window.__kriyaClick ??= {};
  s.down = s.click = null; s.frame = /^I?FRAME$/.test(document.elementFromPoint(x, y)?.tagName ?? '');
  if (!s.on) { s.on = true; for (const t of ['mousedown', 'click']) addEventListener(t, (e) => { if (e.isTrusted) s[t === 'click' ? 'click' : 'down'] = e.target?.tagName ?? 'page'; }, true); }
})`;
const JS_HEARD = '(({ down, click, frame } = window.__kriyaClick ?? { frame: true }) => ({ down, click, frame }))()';
async function heard(tab, what, s) {
  if (s.button !== 'left' || !/^ → (?:nothing changed|page changed \(\d+ DOM)/.test(what)) return what;
  const h = await tab.js(JS_HEARD, undefined, 2000).catch(() => null);
  if (!h || h.frame) return what;
  const note = !h.down ? 'the page saw no mouse press' : !h.click ? 'it was pressed, but the page made no click of it: what was there changed or moved' : /^(HTML|BODY)$/.test(h.click) ? 'the click landed on the empty page' : '';
  return note && (!h.click || /nothing changed/.test(what)) ? `${what} (${note})` : what;
}

async function selectAllAndType(tab, text) {
  await tab.key('a', 2); // Ctrl+A with the selectAll editing command: replace what's in the field
  if (text) await tab.insertText(text);
  else await tab.key('Delete');
}

// The field that has the keyboard focus (through same-origin iframes and open shadow roots): its kind
// (input | textarea | rich = contenteditable | other | none | secret), how many characters it holds, and for
// mode "append" the caret put at the end of its content first (a rich editor: after the last text, before a trailing
// <br> placeholder, inside the last block, so the text goes on the last line as keyboard typing at the end would).
// mode "auto" (the default with a target) is "replace" in a search box (input type=search, role searchbox, or a
// combobox whose type/name/label/placeholder says search: an agent re-typing a query means a new query) and "append"
// anywhere else; the mode used is returned.
export const JS_FOCUSED = `((mode) => {
  let d = document, e = d.activeElement;
  for (let n = 0; n < 20; n++) {
    if (e && /^(IFRAME|FRAME)$/.test(e.tagName)) { try { if (!e.contentDocument) break; d = e.contentDocument; e = d.activeElement; continue; } catch { break; } }
    if (e && e.shadowRoot && e.shadowRoot.activeElement) { e = e.shadowRoot.activeElement; continue; }
    break;
  }
  if (!e || e === d.body || e === d.documentElement) return { kind: 'none' };
  if ((e.tagName === 'INPUT' && e.type === 'password') || e.closest('[data-kriya-vault]')) return { kind: 'secret', what: e.tagName === 'INPUT' && e.type === 'password' ? 'password' : 'vault-filled' };
  // BR-XTERM: xterm.js captures input via a hidden <textarea class="xterm-helper-textarea"> inside .xterm.
  const xtermRoot = e.classList?.contains('xterm-helper-textarea') ? (e.closest('.xterm') || e) : e.closest?.('.xterm');
  if (xtermRoot) {
    const helper = e.classList?.contains('xterm-helper-textarea') ? e : xtermRoot.querySelector('.xterm-helper-textarea');
    if (helper && helper !== e) { try { helper.focus({ preventScroll: true }); } catch { try { helper.focus(); } catch {} } }
    return { kind: 'xterm', len: 0, endKey: false, mode };
  }
  let root = e;
  const kind = e.tagName === 'TEXTAREA' ? 'textarea' : e.tagName === 'INPUT' ? 'input' : e.isContentEditable ? 'rich' : 'other';
  if (kind === 'rich') while (root.parentElement && root.parentElement.isContentEditable) root = root.parentElement;
  if (mode === 'auto') {
    const role = (e.getAttribute('role') || '').toLowerCase();
    const named = [e.type, e.name, e.id, e.getAttribute('aria-label'), e.getAttribute('placeholder'), e.getAttribute('title')].join(' ');
    const search = (kind === 'input' || kind === 'textarea' || kind === 'rich') &&
      ((kind === 'input' && e.type === 'search') || role === 'searchbox' || (role === 'combobox' && /search/i.test(named)));
    mode = search ? 'replace' : 'append';
  }
  const len = () => (kind === 'input' || kind === 'textarea' ? e.value.length : kind === 'rich' ? root.innerText.replace(/\\n$/, '').length : 0);
  let endKey = false;
  if (mode === 'append' && (kind === 'input' || kind === 'textarea')) {
    const n = e.value.length;
    try { e.setSelectionRange(n, n); e.scrollTop = e.scrollHeight; } catch { endKey = true; } // email/number inputs: the End key
  } else if (mode === 'append' && kind === 'rich') {
    const skip = (c) => c && (c.nodeType === 8 || (c.nodeType === 3 && /^[ \\t]*\\n\\s*$/.test(c.data)));
    const lastOf = (n) => { let c = n.lastChild; while (skip(c)) c = c.previousSibling; return c; };
    const r = d.createRange();
    for (let n = root; ;) {
      const c = lastOf(n);
      if (!c) { r.setStart(n, n.nodeType === 3 ? n.length : n.childNodes.length); break; }
      if (c.nodeType === 3) { r.setStart(c, c.length); break; }
      if (c.nodeName === 'BR') { r.setStartBefore(c); break; }
      if (c.nodeType !== 1 || c.isContentEditable === false || /^(IMG|HR|INPUT|VIDEO|IFRAME|TABLE)$/.test(c.nodeName)) { r.setStartAfter(c); break; }
      n = c;
    }
    r.collapse(true);
    const sel = d.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement)?.scrollIntoView?.({ block: 'nearest' });
  }
  return { kind, len: len(), endKey, mode };
})`;

// A password or vault-filled field at a point (checked before clicking into it).
const JS_SECRET_AT = `(([x, y]) => { const e = document.elementFromPoint(x, y); if (!e) return null;
  const f = e.closest('input,textarea,[contenteditable]') || e;
  return f.tagName === 'INPUT' && f.type === 'password' ? 'password' : f.closest('[data-kriya-vault]') ? 'vault-filled' : null; })`;

const secretRefusal = (where, what) => new Error(`refused: ${where} is a ${what} field: type vault values with browser_fill_secret, never as text (nothing typed)`);
/** The text as one short line for a result: line breaks shown as ⏎. */
const shown = (text) => clip(text.replace(/\n/g, '⏎'), 60);

/** Type `text` into `target` (or the focused field). mode: "append" (after the field's current content), "replace"
 *  (select all, then type), "auto" (the default with a target: replace in a search box, else append), null (at the cursor of the focused field, as it is). Newlines: a line
 *  break / new paragraph in a textarea or rich editor (inserted as text, no Enter key events, so a chat box that
 *  sends on Enter does not send half a message), a space in a one-line input. */
async function typeInto(tab, { text, target = null, mode = null }) {
  text = String(text ?? '').replace(/\r\n?/g, '\n');
  if (mode !== 'replace' && mode !== 'append' && mode !== 'auto') mode = target ? 'auto' : null;
  let where = 'the focused field';
  if (target) {
    const { f, notes } = await clearPath(tab, await find(tab, target, { editable: true }), target, { editable: true });
    where = `${notes.length ? `${notes.join('; ')}; ` : ''}${at(f)}`;
    const secret = await tab.js(JS_SECRET_AT, [f.x, f.y]).catch(() => null);
    if (secret) throw secretRefusal(where, secret);
    mark(tab, { kind: 'click', text: `type into ${target}`, x: f.x, y: f.y, box: f.box, via: f.via });
    await tab.mouse(f.x, f.y);
    await sleep(120);
  }
  const field = (await tab.js(JS_FOCUSED, mode).catch(() => null)) ?? { kind: 'other' };
  if (field.kind === 'secret') throw secretRefusal(where, field.what);
  const search = mode === 'auto' && field.mode === 'replace';
  if (mode === 'auto') mode = field.mode ?? 'append';
  if (field.endKey) await tab.key('End', 2);
  const before = field.len ?? 0;
  let out = text;
  if (field.kind === 'xterm') {
    // BR-XTERM: xterm.js ignores direct .value writes and Ctrl+A moves cursor in bash/readline rather than selecting.
    // Send each line via CDP Input.insertText and each newline via an explicit Enter key event.
    const lines = out.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) await tab.insertText(lines[i]);
      if (i < lines.length - 1) await tab.key('Enter');
    }
    const n = `${text.length} char${text.length === 1 ? '' : 's'}`;
    return `typed "${shown(text)}" (${n}) into ${where} (terminal input)`;
  }
  if (field.kind === 'input' && /\n/.test(out)) out = out.replace(/\n+/g, ' ');
  if (mode === 'replace') await selectAllAndType(tab, out);
  else if (out) await tab.insertText(out);
  const now = (await tab.js(JS_FOCUSED, null).catch(() => null))?.len;
  const n = `${text.length} char${text.length === 1 ? '' : 's'}`;
  const how = mode === 'replace' ? `${search ? 'a search box: ' : ''}replaced its ${before} chars` : mode === 'append' ? `appended after its ${before} chars` : 'at the cursor';
  const flat = out !== text ? '; line breaks became spaces (a one-line field)' : '';
  return `typed "${shown(text)}" (${n}) into ${where} (${how}${now != null && field.kind !== 'other' ? `; it now holds ${now}` : ''}${flat})`;
}

/** browser_type: the text as a parameter, never parsed. Returns one line, like browser_act. */
export async function typeText(tab, { text, target = null, mode = null }, { grounding = null } = {}) {
  await tab.attach();
  tab.groundingOverride = grounding;
  try {
    const pre = [...(await returnFromPopup(tab).catch(() => [])), ...(await tidy(tab, { intent: target ?? '' }))];
    await seenPopups(tab);
    const line = await step(tab, { op: 'type', text, target: target || null, mode: mode ?? (target ? 'auto' : null) });
    const post = await followPopups(tab).catch(() => []);
    const out = `${joinDone([...pre, line, ...post])} → ${pageLine(await tab.info())}`;
    mark(tab, { kind: 'status', text: clip(out, 300) });
    return clip(out, 590);
  } finally { tab.groundingOverride = null; }
}

/** "clear the X and type '…'" / "clear and type '…' into X": one replace. */
export function mergeClears(steps) {
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], n = steps[i + 1];
    if (s.op === 'clear' && n?.op === 'type' && (!s.target || !n.target || s.target.toLowerCase() === n.target.toLowerCase())) {
      out.push({ ...n, target: n.target ?? s.target, mode: 'replace' });
      i++;
    } else out.push(s);
  }
  return out;
}

/** Where a scroll goes, from its target words: the element list's [n], the container near some text, a named one
 *  ("the cart drawer"), or null (the topmost scroll container). */
async function scrollWhere(tab, target) {
  if (!target) return {};
  const n = indexOf(target);
  if (n != null) {
    const list = tab.elementList;
    if (!list) throw new Error(`no element list yet for [${n}]: browser_read({elements: true}) first`);
    if (!list.rows[n - 1]) throw new Error(`there is no [${n}] in the last element list (it had ${list.rows.length}): browser_read({elements: true}) again`);
    return { index: { n, gen: list.gen } };
  }
  const near = target.match(/^(.*?)\s*\b(?:near|around|next to|with|containing|that (?:has|shows|says))\s+(.+)$/i);
  if (near) return { near: await nearPoint(tab, near[2]) };
  return { name: target };
}
async function nearPoint(tab, text) {
  const d = (await locateDom(tab, text, { scroll: false, text: true }).catch(() => []))[0];
  if (!d || d.score < 30) throw new Error(`nothing scrolled: "${clip(text, 60)}" is not on the page`);
  if (!d.inView) throw new Error(`nothing scrolled: "${clip(text, 60)}" is off screen`);
  return { x: d.x, y: d.y };
}

/** browser_act's scroll: a wheel at a point (lib/scroll.mjs), N times, and what moved. Never a click. */
async function scrollStep(tab, s, marker) {
  const page = { js: (e, a) => tab.js(e, a), wheel: (dy, x, y) => tab.wheel(dy, x, y) };
  let where = await scrollWhere(tab, s.target);
  const amount = s.edge ? { edge: s.edge } : s.px != null ? { px: s.px } : { frac: s.frac };
  const verb = s.edge ? `scrolled to the ${s.edge}` : `scrolled ${s.dir > 0 ? 'down' : 'up'}${s.times > 1 ? ` ${s.times} times` : ''}`;
  const h0 = await tab.js(JS_HEIGHT).catch(() => 0);
  let total = 0, last = null;
  for (let i = 0; i < (s.edge ? 1 : s.times); i++) {
    const h = await tab.js(JS_HEIGHT).catch(() => 0);
    let r = await scrollOnce(page, { dir: s.dir, ...where, ...amount });
    if (r.none && where.name) { // no container by that name: the one around an element it names
      where = { near: await nearPoint(tab, s.target).catch(() => { throw new Error(`nothing scrolled: no scroll container here matches "${clip(s.target, 60)}" (browser_read({elements: true}) lists them as "(scrolls)")`); }) };
      r = await scrollOnce(page, { dir: s.dir, ...where, ...amount });
    }
    if (r.error) throw new Error(`nothing scrolled: ${r.error}`);
    if (i === 0) marker({ kind: 'scroll', text: `${verb.replace('scrolled', 'scroll')}${r.name ? ` · ${r.name}` : ''}`, x: r.at?.[0], y: r.at?.[1] });
    total += r.moved;
    last = r;
    if (!r.moved) break; // the end: the next ones would do nothing
    if (s.times > 1 && s.dir > 0 && r.page) { // the page may load more (infinite scroll): wait for it
      const end = Date.now() + 1200;
      while (Date.now() < end && (await tab.js(JS_HEIGHT).catch(() => h)) === h) await sleep(150);
    }
  }
  const grew = (await tab.js(JS_HEIGHT).catch(() => h0)) - h0;
  if (!total) return `${verb.replace('scrolled', 'scroll')} → ${movedPhrase(last)}`;
  return `${verb} → ${movedPhrase({ ...last, moved: total })}${grew > 0 && last.page ? ` (the page loaded more: +${grew}px)` : ''}`;
}

/** Before a click on `f`: is something else on top of it (elementFromPoint)? A pop-up there is closed and the target
 *  found again, once; anything else covering it refuses the click with what covers it (lib/popups.mjs). */
async function clearPath(tab, f, target, opts) {
  const what = `"${clip(target, 50)}"`;
  const c = await coverCheck(tab, f, what);
  if (!c.retry) return { f, notes: c.notes };
  await sleep(200);
  const g = await find(tab, target, opts);
  const c2 = await coverCheck(tab, g, what);
  if (c2.retry) throw new Error(`not clicked: ${what} was covered by a pop-up again after ${c.notes.join(', ')}`);
  return { f: g, notes: [...c.notes, ...c2.notes] };
}

async function step(tab, s) {
  const marker = (ev) => mark(tab, ev);
  switch (s.op) {
    case 'dialog': {
      const d = await tab.answerDialog(s.accept, s.text);
      await tab.settle(400);
      const what = d.type === 'beforeunload' ? 'the "leave this page?" dialog' : `the ${d.type} “${clip(String(d.message || '').replace(/\s+/g, ' ').trim(), 80)}”`;
      return `${s.accept ? (s.text != null ? `answered “${clip(s.text, 60)}” to` : 'accepted') : 'dismissed'} ${what}`;
    }
    case 'menu':
      return menuPath(tab, s.items, marker);
    case 'drag':
      return drag(tab, s.from, s.to, marker);
    case 'date':
      return setDate(tab, s.target, s.value, marker);
    case 'set': {
      const f = await find(tab, s.target, {});
      const k = (await tab.js(JS_KIND, [f.x, f.y])) ?? { kind: 'other' };
      if (k.kind === 'slider') {
        const v = Number(String(s.value).replace(/[^\d.-]/g, ''));
        if (!Number.isFinite(v)) throw new Error(`"${clip(s.value, 40)}" is not a number for the slider`);
        return setSlider(tab, f, v, marker);
      }
      if (k.kind === 'native-date' || k.kind === 'date') return setDate(tab, s.target, s.value, marker);
      if (k.kind === 'select' || k.kind === 'combo' || k.kind === 'other') return step(tab, { op: 'select', option: s.value, target: s.target });
      return step(tab, { op: 'type', text: s.value, target: s.target, mode: 'replace' });
    }
    case 'scrollUntil':
      return scrollUntil(tab, s.target, s.max, marker);
    case 'open':
      await tab.cmd('Page.navigate', { url: normUrl(s.url) });
      await tab.settle(600);
      return `opened ${clip(normUrl(s.url), 80)}`;
    case 'back':
    case 'forward':
      await tab.js(`history.${s.op}()`);
      await tab.settle(600);
      return `went ${s.op}`;
    case 'reload':
      await tab.cmd('Page.reload', {});
      await tab.settle(600);
      return 'reloaded';
    case 'wait':
      await sleep(s.ms);
      return `waited ${s.ms / 1000}s`;
    case 'scroll':
      return scrollStep(tab, s, marker);
    case 'scrollTo': {
      const f = await locate(tab, s.target, { scroll: true });
      if (!f) throw new Error(`not found on the page: "${clip(s.target, 80)}"`);
      await sleep(300);
      mark(tab, { kind: 'find', text: s.target, x: f.x, y: f.y, box: f.box, via: f.via });
      return `scrolled to ${f.under}`;
    }
    case 'key':
      for (let i = 0; i < s.times; i++) await tab.key(s.key, s.mods);
      if (s.key === 'Enter') await tab.settle(500);
      else await sleep(150);
      mark(tab, { kind: 'key', text: `key ${s.key === ' ' ? 'Space' : s.key}` });
      return `pressed ${s.mods ? 'mod+' : ''}${s.key === ' ' ? 'Space' : s.key}${s.times > 1 ? ` ×${s.times}` : ''}`;
    case 'type': {
      if (s.target && PROMPT.test(s.target.trim()) && tab.dialog) return step(tab, { op: 'dialog', accept: true, text: s.text });
      return typeInto(tab, s);
    }
    case 'search': {
      const { f, notes } = await clearPath(tab, await find(tab, s.target, { editable: true }), s.target, { editable: true });
      mark(tab, { kind: 'click', text: `search ${s.text}`, x: f.x, y: f.y, box: f.box, via: f.via });
      await tab.mouse(f.x, f.y);
      await sleep(120);
      await selectAllAndType(tab, s.text);
      await tab.key('Enter');
      await tab.settle(700);
      return `${notes.map((n) => `${n}; `).join('')}searched "${clip(s.text, 60)}" in ${at(f)}`;
    }
    case 'clear': {
      if (!s.target) {
        await selectAllAndType(tab, '');
        return 'cleared the focused field';
      }
      const f = await find(tab, s.target, { editable: true });
      await tab.mouse(f.x, f.y);
      await selectAllAndType(tab, '');
      return `cleared ${at(f)}`;
    }
    case 'select': {
      const f = await find(tab, s.target, {});
      const r = await tab.js(`(([x, y, opt]) => { const e = document.elementFromPoint(x, y)?.closest('select') || document.elementFromPoint(x, y)?.querySelector?.('select'); if (!e) return null;
        const o = [...e.options].find((o) => o.text.trim().toLowerCase() === opt.toLowerCase()) || [...e.options].find((o) => o.text.toLowerCase().includes(opt.toLowerCase()));
        if (!o) return 'no option'; e.value = o.value; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return o.text.trim(); })`, [f.x, f.y, s.option]);
      if (r && r !== 'no option') {
        mark(tab, { kind: 'click', text: `select ${s.option}`, x: f.x, y: f.y, box: f.box, via: f.via });
        await tab.settle(300);
        return `selected "${clip(r, 50)}" in ${at(f)}`;
      }
      // not a native <select>: open the custom dropdown, type to filter it if it takes typing, click the option
      return selectCustom(tab, f, s.option, marker);
    }
    case 'hover': {
      const f = await find(tab, s.target, {});
      mark(tab, { kind: 'find', text: `hover ${s.target}`, x: f.x, y: f.y, box: f.box, via: f.via });
      const before = await snap(tab, f);
      await tab.hover(f.x, f.y);
      await sleep(400);
      return `hovered ${at(f)}${await changed(tab, before, f)}`;
    }
    case 'clickAt': {
      if (s.x >= VIEWPORT.width || s.y >= VIEWPORT.height) throw new Error(`not clicked: (${s.x},${s.y}) is outside the viewport (${VIEWPORT.width}×${VIEWPORT.height}); take a browser_screenshot and use its pixel coordinates`);
      const f = { x: s.x, y: s.y, box: null, via: 'point' };
      mark(tab, { kind: 'click', text: `(${s.x},${s.y})`, x: f.x, y: f.y, box: null, via: 'point' });
      const under = await underAt(tab, f.x, f.y, JS_AT).catch(() => '');
      const before = await snap(tab, f);
      await tab.js(JS_LISTEN, [f.x, f.y], 2000).catch(() => {});
      const id0 = tab.id;
      await tab.mouse(f.x, f.y, { clicks: s.clicks, button: s.button });
      await tab.settle(500);
      const what = tab.id === id0 ? await heard(tab, await changed(tab, before, f), s) : '';
      return `${s.clicks === 2 ? 'double-clicked' : s.button === 'right' ? 'right-clicked' : 'clicked'} ${under || 'the page'} at (${Math.round(s.x)},${Math.round(s.y)}) [point]${what}`;
    }
    case 'click': {
      const { f, notes } = await clearPath(tab, await find(tab, s.target, {}), s.target, {});
      const popsBefore = new Set(((await scan(tab))?.layers ?? []).map((l) => l.key));
      mark(tab, { kind: 'click', text: s.target, x: f.x, y: f.y, box: f.box, via: f.via });
      const under = (f.exact && f.under) || (await tab.js(JS_AT, [f.x, f.y]).catch(() => '')) || f.under;
      const before = await snap(tab, f);
      await tab.js(JS_LISTEN, [f.x, f.y], 2000).catch(() => {});
      const id0 = tab.id;
      await tab.mouse(f.x, f.y, { clicks: s.clicks, button: s.button });
      await tab.settle(500);
      const what = tab.id === id0 ? await heard(tab, await changed(tab, before, f), s) : ''; // the pop-up it was in closed: the next part says so
      await noteOwn(tab, popsBefore, s.target).catch(() => {}); // a dialog this click opened is the task's: never auto-closed
      return `${notes.map((n) => `${n}; `).join('')}${s.clicks === 2 ? 'double-clicked' : s.button === 'right' ? 'right-clicked' : 'clicked'} ${at({ ...f, under })}${what}`;
    }
  }
  throw new Error(`can't do "${s.op}"`);
}

/** "hover A and click B" (and "hover A, hover B, click C"): one menu path, so the menu stays open between them. */
export function mergeMenus(steps) {
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].op !== 'hover') { out.push(steps[i]); continue; }
    let j = i;
    while (steps[j + 1]?.op === 'hover') j++;
    const end = steps[j + 1];
    if (end?.op === 'click' && end.clicks === 1 && end.button === 'left') {
      out.push({ op: 'menu', items: [...steps.slice(i, j + 1).map((x) => x.target), end.target] });
      i = j + 1;
    } else out.push(...steps.slice(i, j + 1)), (i = j);
  }
  return out;
}

/** The parts of a result line: "; " between them, a space before "→ opened pop-up …" (it says what the step led to). */
const joinDone = (parts) => parts.reduce((a, p) => (a ? `${a}${p.startsWith('→ ') ? ' ' : '; '}${p}` : p), '');

/** Run an instruction on the session's tab. Returns one short line. */
/** `grounding` ("dom" | "locateanything"): this call only, the session's saved choice stays (lib/ground.mjs). */
export async function act(tab, instruction, { grounding = null } = {}) {
  await tab.attach();
  tab.groundingOverride = grounding;
  try { return await actOn(tab, instruction); } finally { tab.groundingOverride = null; }
}

async function actOn(tab, instruction) {
  const steps = mergeClears(mergeMenus(splitSteps(instruction).map(parseStep)));
  if (!steps.length) throw new Error('empty instruction');
  const bad = steps.find((s) => s.op === 'error');
  if (bad) return `FAILED: not done (nothing was done): ${bad.message}`;
  const done = [];
  // The pop-up the session was on closed since the last call: back on its opener; one opened since: follow it.
  done.push(...(await returnFromPopup(tab).catch(() => [])));
  await seenPopups(tab);
  done.push(...(await followPopups(tab).catch(() => [])));
  const ELEMENT = new Set(['click', 'type', 'search', 'select', 'hover', 'set', 'date', 'menu', 'drag', 'clear', 'scrollTo', 'scrollUntil']);
  try {
    for (const s of steps) {
      if (tab.dialog && s.op !== 'dialog' && !(s.op === 'type' && s.target && PROMPT.test(s.target.trim()))) break; // answer it first (the note says how)
      // Cookie banners and promo overlays in the way: declined / closed first (lib/popups.mjs), and said so.
      if (ELEMENT.has(s.op) && !tab.dialog) done.push(...(await tidy(tab, { intent: instruction })));
      done.push(await step(tab, s));
      // A pop-up window / new tab it opened: the next steps act there (the live view follows); one that closed: back.
      done.push(...(await followPopups(tab).catch(() => [])), ...(await returnFromPopup(tab).catch(() => [])));
    }
  } catch (e) {
    if (!tab.dialog || !/waiting for an answer/.test(e.message)) done.push(`FAILED: ${e.message}`);
    done.push(...(await returnFromPopup(tab).catch(() => [])));
  }
  const info = await tab.info();
  const line = `${joinDone(done)} → ${pageLine(info)}`;
  mark(tab, { kind: 'status', text: clip(line, 300) });
  return clip(line, 590);
}

/** The session's grounding in a few words: "Holo + zoom", "LocateAnything (unreachable: DOM fallback)", "DOM only". */
export async function grounding(session = 'main') {
  return groundingLine(session);
}
