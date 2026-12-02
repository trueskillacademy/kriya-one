// The screen as text: `uiautomator dump` XML → elements → a compact listing (device_read) and text matches (the
// grounding fallback of device_act). Plain functions, no adb, so the tests feed them XML.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unent = (s) => String(s ?? '').replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENT[e] ?? m;
});

/** XML → [{text, desc, id, cls, pkg, click, edit, check, checked, focus, scroll, enabled, b: [x1,y1,x2,y2], x, y, depth}] (document order). */
export function parseDump(xml) {
  const out = [];
  let depth = 0;
  for (const m of String(xml).matchAll(/<(\/?)node\b([^>]*?)(\/?)>/g)) {
    if (m[1]) { depth--; continue; }
    const at = {};
    for (const a of m[2].matchAll(/([\w-]+)="([^"]*)"/g)) at[a[1]] = unent(a[2]);
    const b = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(at.bounds ?? '');
    if (b) {
      const [x1, y1, x2, y2] = b.slice(1).map(Number);
      out.push({
        text: (at.text ?? '').trim(), desc: (at['content-desc'] ?? '').trim(), hint: (at.hint ?? '').trim(), id: at['resource-id'] ?? '', cls: at.class ?? '', pkg: at.package ?? '',
        click: at.clickable === 'true' || at['long-clickable'] === 'true', edit: /EditText|AutoCompleteTextView/.test(at.class ?? ''), check: at.checkable === 'true', checked: at.checked === 'true',
        focus: at.focused === 'true', scroll: at.scrollable === 'true', enabled: at.enabled !== 'false', password: at.password === 'true', selected: at.selected === 'true',
        b: [x1, y1, x2, y2], x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2), depth,
      });
    }
    if (!m[3]) depth++;
  }
  return out;
}

export const label = (n) => n.text || n.desc || n.hint || '';
const kind = (n) => (n.edit ? 'field' : n.check ? (n.checked ? 'on' : 'off') : /Button/.test(n.cls) || (n.click && !/Layout|View$|Group/.test(n.cls)) ? 'button' : n.click ? 'tap' : '');
const shortId = (id) => id.replace(/^.*:id\//, '');

/**
 * A compact listing: one row per element that shows text (or is an input): `Send [button] @612,1120`. Rows that
 * repeat their parent's text are dropped. `max` characters at most; returns {text, rows, pkg}.
 */
export function compact(nodes, { max = 1500, query = null } = {}) {
  const rows = [];
  const seen = new Set();
  for (const n of nodes) {
    let l = label(n);
    if (!l && n.edit) l = `(empty${n.id ? ` ${shortId(n.id)}` : ''})`;
    if (!l) continue;
    if (n.b[2] - n.b[0] <= 1 || n.b[3] - n.b[1] <= 1) continue;
    if (n.password && n.text) l = '••••';
    const k = `${l}@${n.x},${n.y}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const t = kind(n);
    rows.push(`${l.replace(/\s+/g, ' ').slice(0, 160)}${t ? ` [${t}${n.focus ? ', focused' : ''}${n.enabled ? '' : ', disabled'}]` : ''} @${n.x},${n.y}`);
  }
  let list = rows;
  if (query) {
    const q = query.toLowerCase();
    list = rows.filter((r) => r.toLowerCase().includes(q));
    if (!list.length) list = ['(nothing on screen matches)'];
  }
  let text = '';
  let shown = 0;
  for (const r of list) {
    if (text.length + r.length + 1 > max) break;
    text += (text ? '\n' : '') + r;
    shown++;
  }
  if (shown < list.length) text += `\n[… ${list.length - shown} more rows]`;
  const pkg = nodes.find((n) => n.pkg && n.pkg !== 'com.android.systemui')?.pkg ?? nodes[0]?.pkg ?? '';
  return { text, rows: list.length, pkg };
}

// ---------------------------------------------------------------- matching a description to an element
const STOP = new Set(['the', 'a', 'an', 'on', 'in', 'at', 'of', 'to', 'button', 'icon', 'tab', 'link', 'field', 'box', 'text', 'option', 'item', 'menu', 'that', 'says', 'labelled', 'labeled', 'named', 'called']);
export const words = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w && !STOP.has(w));

/** The elements that best match a description ("the Login button", "search field"), best first: [{node, score}]. */
export function findByText(nodes, description, { wantEdit = false } = {}) {
  const want = words(description);
  const quoted = /["'“‘]([^"'”’]+)["'”’]/.exec(description)?.[1]?.toLowerCase();
  if (!want.length && !quoted) return [];
  const scored = [];
  for (const n of nodes) {
    const l = label(n).toLowerCase();
    const idw = shortId(n.id).toLowerCase().replace(/_/g, ' ');
    if (!l && !idw) continue;
    if (n.b[2] - n.b[0] <= 1 || n.b[3] - n.b[1] <= 1) continue;
    let s = 0;
    if (quoted && l === quoted) s += 10;
    else if (quoted && l.includes(quoted)) s += 6;
    const lw = new Set(words(l));
    const hit = want.filter((w) => lw.has(w)).length;
    s += hit * 2;
    if (hit && hit === lw.size && hit === want.length) s += 5; // exactly the words asked for
    if (!hit && idw && want.some((w) => idw.includes(w))) s += 1;
    if (!s) continue;
    if (n.click || n.edit) s += 1;
    if (wantEdit && n.edit) s += 3;
    if (/\b(field|box|input)\b/i.test(description) && n.edit) s += 2;
    if (!n.enabled) s -= 1;
    scored.push({ node: n, score: s });
  }
  // "type into the message field" where the field has no text of its own: the focused field, else the first one.
  if (wantEdit && !scored.some((x) => x.node.edit)) {
    const fields = nodes.filter((n) => n.edit && n.enabled && n.b[2] - n.b[0] > 1).sort((a, b) => Number(b.focus) - Number(a.focus));
    if (fields.length && /\b(field|box|input|bar|entry|message|text)\b/i.test(description)) return [{ node: fields[0], score: 1 }];
  }
  return scored.sort((a, b) => b.score - a.score);
}

/** The element under a point: the smallest one with a label containing it (for "what did I tap"). */
export function elementAt(nodes, x, y) {
  let best = null;
  for (const n of nodes) {
    if (x < n.b[0] || x > n.b[2] || y < n.b[1] || y > n.b[3]) continue;
    const area = (n.b[2] - n.b[0]) * (n.b[3] - n.b[1]);
    if (!label(n) && !n.click && !n.edit) continue;
    if (!best || area < best.area || (area === best.area && label(n) && !label(best.n))) best = { n, area };
  }
  if (!best) return null;
  // A clickable container without text: name it by the text inside it.
  if (!label(best.n)) {
    const inner = nodes.find((m) => label(m) && m.b[0] >= best.n.b[0] && m.b[2] <= best.n.b[2] && m.b[1] >= best.n.b[1] && m.b[3] <= best.n.b[3]);
    if (inner) return { ...best.n, text: label(inner) };
  }
  return best.n;
}

// ---------------------------------------------------------------- what a tap lands on, and its name (b16)
// The same rules as the bridge (host/pb_drive.go tapElement / visibleName / guardNames).
const GENERIC = /^(submit|button|image|img|link|input|unlabeled|unlabelled|null|view)$/i;
const within = (a, b) => a[0] >= b[0] && a[2] <= b[2] && a[1] >= b[1] && a[3] <= b[3];

/** The texts drawn inside el's box (document order): any node's own text, not a clickable's (its own element). */
export function innerTexts(nodes, el) {
  return nodes.filter((m) => m.text && !m.click && m.b.join() !== el.b.join() && within(m.b, el.b)).map((m) => m.text.trim());
}

/** What the user sees on an element: its own text (not a generic tree label like "Submit"), else the first text
 *  inside it (a list row's title, a web button's caption), else its description or hint. */
export function visibleName(nodes, el) {
  const t = String(el.text ?? '').trim();
  if (t && !GENERIC.test(t)) return t;
  return innerTexts(nodes, el)[0] ?? label(el);
}

/** The names the send guard judges: the visible name; a button's own labels too; a row with two or more texts (a
 *  chat, a list item) only by its title, not the preview inside it ("Missed voice call" opens the chat).
 *  b22: a list or card row only navigates, so it is judged at all only when its title (or its own label) reads as an
 *  action (isActionLabel: "Slide to Pay", "Pay ₹499"), not for a word in a name ("C&C Payment Approvals Request").
 *  A Button with texts inside ("₹499" "Place order") is a control: all its labels count. A control inside a row,
 *  named like a text of that row (a chat's avatar), is judged like the row. */
export function guardNames(nodes, el, vis = visibleName(nodes, el)) {
  const inner = innerTexts(nodes, el);
  if (inner.length >= 2) {
    if (/Button/.test(el.cls ?? '')) return [vis, el.text, el.desc, ...inner].filter(Boolean);
    return [vis, el.text, el.desc].filter((n) => n && isActionLabel(n));
  }
  const names = [vis, el.text, el.desc].filter(Boolean);
  const titles = rowTexts(nodes, el);
  return titles.size ? names.filter((n) => !titles.has(squash(n)) || isActionLabel(n)) : names;
}

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The texts of the list rows (clickables with two or more texts, not Buttons) around el. */
function rowTexts(nodes, el) {
  const out = new Set();
  for (const r of nodes) {
    if (!r.click || r === el || r.b.join() === el.b.join() || !within(el.b, r.b) || /Button/.test(r.cls ?? '')) continue;
    const t = innerTexts(nodes, r);
    if (t.length >= 2) for (const s of t) out.add(squash(s));
  }
  return out;
}

/** The element a tap at x, y acts on: the smallest clickable (field, switch) under the point, the one Android gives
 *  the tap to (a chat row, not the preview text inside it), named by what the user sees; else elementAt.
 *  Returns {el, names} (names: what the send guard judges). */
export function tapElement(nodes, x, y) {
  let best = null, area = 0;
  for (const n of nodes) {
    if (!(n.click || n.edit || n.check) || x < n.b[0] || x > n.b[2] || y < n.b[1] || y > n.b[3]) continue;
    const a = (n.b[2] - n.b[0]) * (n.b[3] - n.b[1]);
    if (!best || a < area) { best = n; area = a; }
  }
  if (!best) { const el = elementAt(nodes, x, y); return { el, names: el ? [label(el)].filter(Boolean) : [] }; }
  const vis = visibleName(nodes, best);
  return { el: { ...best, text: vis }, names: guardNames(nodes, best, vis) };
}

// ---------------------------------------------------------------- outward actions (approvals)
// A tap or an instruction that sends, posts, pays or confirms something is an outward action: it needs the user's
// approval (request_approval({action: "android-device.send", target: <app package>}) → approval_id), like the
// browser tool's outward steps and the Gmail tool's mail_send.
export const OUTWARD = /\b(send|sent|post|publish|share|tweet|reply|forward|pay|payment|paid|transfer|checkout|check out|place order|order now|buy|purchase|subscribe|book now|confirm (payment|order|booking|transfer)|donate|upi|submit order|proceed to pay|call)\b/i;
// b22: a label that reads as an action control (an imperative at its start: "Pay ₹499", "Slide to Pay", "Place
// order", "Video call"), not a name that has the word in it ("C&C Payment Approvals Request", "Order Updates").
export const ACTION_LABEL = /^\W*((slide|swipe) to (pay|order|send|confirm|place order)|send|post|publish|share|tweet|reply|forward|pay|transfer|checkout|check out|place order|order now|buy|purchase|subscribe|book now|confirm (payment|order|booking|transfer)|donate|submit order|proceed to pay|call|voice call|video call|upi pay)\b/i;
export const isActionLabel = (t) => ACTION_LABEL.test(String(t ?? '')) && isOutward('', t);
export const SAFE_HINT =/\b(share (the )?screen|cancel|back|close|dismiss|not now|skip|later)\b/i;

// b23 (item 95): choosing a payment METHOD is navigation (Blinkit's "PAY USING", "Google Pay UPI", "Payment methods",
// "Add new UPI ID"); only the final pay button is gated. A method choice: with the method words taken out nothing
// outward is left, and no amount or confirming verb ("UPI Pay", "Pay ₹245", "Pay now" stay gated). host/pb_drive.go
// has the same rule.
const METHOD_WORDS = /\b(pay(ing)? using|payment (methods?|options?|modes?)|(select|choose|change|add) (a |new |your |another )*(payment|upi|card|bank|wallet)s?( (id|method|app|account)s?)?|(google|amazon|whatsapp|samsung) pay|phonepe|bhim|other upi( (apps?|ids?))?|upi (ids?|apps?|lite)|upi|cash on delivery)\b/gi;
const METHOD_NOT = /(₹|\brs\.?\s*\d|\binr\s*\d|\$\s*\d|\b(pay now|proceed|place order|confirm|slide|swipe|checkout|check out|buy|send|transfer)\b)/i;
export const isMethodChoice = (s) => { const t = String(s ?? ''); return new RegExp(METHOD_WORDS.source, 'i').test(t) && !METHOD_NOT.test(t) && !OUTWARD.test(t.replace(METHOD_WORDS, ' ')); };

/** Does this step act outward? `what`: the instruction; `target`: the label of the element it taps. */
export function isOutward(what, target = '') {
  const t = String(target ?? '');
  const w = String(what ?? '');
  if (t && SAFE_HINT.test(t) && !OUTWARD.test(t.replace(SAFE_HINT, ''))) return false;
  if (t && isMethodChoice(t)) return false;
  if (!t && w && isMethodChoice(w.replace(/^\s*(tap|click|press|select|choose)\s+(on\s+)?(the\s+)?/i, ''))) return false;
  return OUTWARD.test(t) || (OUTWARD.test(w) && !/^\s*(type|enter|scroll|swipe|read|find|open|wait)\b/i.test(w));
}

// ---------------------------------------------------------------- the soft keyboard
/**
 * `dumpsys input_method` → is the keyboard up? The system's mInputShown decides when it is there (the IME's own
 * mIsInputViewShown can stay true after the keyboard went away: a Back then closes the app's screen); without it,
 * every flag of the IME's own must say true. The same rule as the bridge (host/pb_drive.go parseIMEShown).
 */
export function imeShown(out) {
  const flags = [...String(out ?? '').matchAll(/\b(mInputShown|mWindowVisible|mIsInputViewShown|isInputViewShown)=(true|false)\b/g)];
  const sys = flags.filter((m) => m[1] === 'mInputShown');
  if (sys.length) return sys.some((m) => m[2] === 'true');
  return flags.length > 0 && flags.every((m) => m[2] === 'true');
}
