// The clicker's button mapping: which key (or mouse button), pressed how (once, twice, held), does what. Pure: no DOM,
// so the tests can load it in node. web/clicker.js reads keys through it; the learn screen (Settings → Clicker) edits
// it. Saved per staff member in the launchpad (server/clicker.ts), else per browser in localStorage; nothing saved =
// DEFAULT_BINDINGS, which is how the USB clicker always worked. Two layers: Global, and Review mode on top of it (a
// binding with layer 'review' replaces the global one for the same button and gesture while the item is reviewed).
// The presenter's volume buttons (a Norwii N9S's volume up / down): outside review mode they move the open music
// player's volume by 10% (app.js musicVolume); in review mode they scroll a page, as they always did.

export const DOUBLE_MS = 280;
export const LONG_MS = 550;
export const MAP_KEY = 'upa.clicker.map';
/** The saved map's version: 1 before layers, 2 before the volume buttons, 3 before chat/canvas full-screen, 4 now (migrate). */
export const MAP_VERSION = 4;

/** What a button can do, in the order the learn screen lists them. */
export const ACTIONS = [
  ['talk', 'Talk / send'],
  ['answer', 'Answer the item on screen'],
  ['cancel', 'Cancel'],
  ['repeat', 'Repeat the last reply'],
  ['prev', 'Previous canvas tab'],
  ['next', 'Next canvas tab'],
  ['point', 'Point mode (press: on/off · hold: while held)'],
  ['pin', 'Drop a pin'],
  ['review', 'Send the review'],
  ['undo', 'Undo the last pin'],
  ['reviewmode', 'Review mode on/off'],
  ['chat-fullscreen', 'Chat full screen on/off'],
  ['canvas-fullscreen', 'Canvas full screen on/off'],
  ['approve', 'Approve the approval on screen'],
  ['changes', 'Request changes (say what to change)'],
  ['play-updates', 'Play the background updates'],
  // Secure dictation (web/dictate.js): say a password or code into the focused field; while open, the clicker is its.
  ['dictate-secret', 'Dictate a password or code (secure dictation)'],
  ['scroll-down', 'Scroll half a page down'],
  ['scroll-up', 'Scroll half a page up'],
  ['page-down', 'Scroll a page down'],
  ['page-up', 'Scroll a page up'],
  ['volume-up', 'Music volume up (the open player, +10%)'],
  ['volume-down', 'Music volume down (the open player, −10%)'],
  // The automation set to that button (server/automations.ts: an automation's `button`).
  ['automation-a', 'Run automation A'],
  ['automation-b', 'Run automation B'],
  ['automation-c', 'Run automation C'],
];
export const ACTION_IDS = ACTIONS.map(([a]) => a);
export const GESTURES = ['press', 'double', 'long'];
export const LAYERS = ['global', 'review'];

const key = (k, extra = {}) => ({ type: 'key', key: k, ...extra });
/**
 * The USB presenter as it always worked: ▲ PageUp, ▼ PageDown, the presentation button Tab (twice: Tab Tab or Tab
 * Enter), hold ▲ F5 / Esc, hold ▼ "." / "b", and F8 from a keyboard.
 */
export const DEFAULT_BINDINGS = [
  { input: key('PageUp'), gesture: 'press', action: 'prev' },
  { input: key('PageDown'), gesture: 'press', action: 'next' },
  { input: key('Tab'), gesture: 'press', action: 'talk' },
  { input: key('Tab'), gesture: 'double', action: 'answer' },
  { input: key('Enter'), gesture: 'press', action: 'answer' },
  { input: key('F5'), gesture: 'press', action: 'repeat' },
  { input: key('Escape'), gesture: 'press', action: 'repeat' },
  { input: key('.'), gesture: 'press', action: 'cancel' },
  { input: key('b'), gesture: 'press', action: 'cancel' },
  { input: key('F8'), gesture: 'press', action: 'talk', global: true },
  ...VOLUME_DEFAULTS(),
  // NAT-CHATFS2: double press of the volume buttons toggles chat / canvas full screen (unused on the Norwii).
  ...PANEFULLSCREEN_DEFAULTS(),
  // Review mode: a single ▲ ▼ still scrolls a page (app.js reviewScroll); twice quickly or held, half a page.
  ...REVIEW_DEFAULTS(),
];

/** The volume buttons: the music player's volume, and in review mode a page of scrolling (as before they were mapped). */
function VOLUME_DEFAULTS() {
  return [
    { input: key('AudioVolumeUp'), gesture: 'press', action: 'volume-up' },
    { input: key('AudioVolumeDown'), gesture: 'press', action: 'volume-down' },
    { input: key('AudioVolumeUp'), gesture: 'press', action: 'page-up', layer: 'review' },
    { input: key('AudioVolumeDown'), gesture: 'press', action: 'page-down', layer: 'review' },
  ];
}

/** NAT-CHATFS2: unused Norwii double-press defaults for chat / canvas full-screen toggles (Esc still exits). */
function PANEFULLSCREEN_DEFAULTS() {
  return [
    { input: key('AudioVolumeDown'), gesture: 'double', action: 'chat-fullscreen' },
    { input: key('AudioVolumeUp'), gesture: 'double', action: 'canvas-fullscreen' },
  ];
}

function REVIEW_DEFAULTS() {
  return [
    { input: key('PageDown'), gesture: 'double', action: 'scroll-down', layer: 'review' },
    { input: key('PageDown'), gesture: 'long', action: 'scroll-down', layer: 'review' },
    { input: key('PageUp'), gesture: 'double', action: 'scroll-up', layer: 'review' },
    { input: key('PageUp'), gesture: 'long', action: 'scroll-up', layer: 'review' },
  ];
}

/** Keys that also mean something on a plain keyboard: they act as clicker keys only once a clicker has been seen. */
export const SHARED_KEYS = new Set(['Tab', 'Enter', 'Escape', ' ']);

const lc = (k) => (typeof k === 'string' && k.length === 1 ? k.toLowerCase() : k);

function cleanInput(i) {
  if (!i || typeof i !== 'object') return null;
  if (i.type === 'mouse') return Number.isInteger(i.button) && i.button >= 1 && i.button <= 4 ? { type: 'mouse', button: i.button } : null;
  if (i.type !== 'key' || typeof i.key !== 'string' || !i.key) return null;
  const out = { type: 'key', key: i.key };
  if (typeof i.code === 'string' && i.code) out.code = i.code;
  for (const m of ['shift', 'ctrl', 'alt', 'meta']) if (i[m] === true) out[m] = true;
  return out;
}

/** Drop anything malformed (a hand-edited or older saved map). */
export function cleanBindings(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const b of list) {
    const input = cleanInput(b?.input);
    if (!input || !GESTURES.includes(b.gesture) || !ACTION_IDS.includes(b.action)) continue;
    if (b.layer !== undefined && b.layer !== 'global' && b.layer !== 'review') continue;
    const c = { input, gesture: b.gesture, action: b.action };
    if (b.global === true) c.global = true;
    if (b.layer === 'review') c.layer = 'review';
    // One action per input, gesture and layer: the later one wins.
    const dup = out.findIndex((x) => inputId(x.input) === inputId(input) && x.gesture === c.gesture && x.layer === c.layer);
    if (dup >= 0) out.splice(dup, 1);
    out.push(c);
  }
  return out;
}

export function loadBindings(storage) {
  try {
    const raw = storage?.getItem(MAP_KEY);
    if (!raw) return DEFAULT_BINDINGS.map((b) => structuredClone(b));
    const j = JSON.parse(raw);
    return migrate(cleanBindings(j?.bindings), j?.v) ?? DEFAULT_BINDINGS.map((b) => structuredClone(b));
  } catch {
    return DEFAULT_BINDINGS.map((b) => structuredClone(b));
  }
}

/**
 * A map saved before layers existed (v 1) gets the review-mode defaults; one saved before the volume buttons (v 1, 2)
 * gets theirs, in each layer where that button isn't used yet; one saved before chat/canvas full-screen (v 1–3) gets
 * those defaults where the double press isn't used yet. A map saved since keeps what it says.
 */
export function migrate(list, v) {
  if (!list || !(v < MAP_VERSION)) return list;
  const out = [...list];
  const add = (defaults, used) => out.push(...defaults.filter((d) => !out.some((b) => used(b, d))));
  const sameLayer = (b, d) => (b.layer === 'review') === (d.layer === 'review');
  if (v < 2) add(REVIEW_DEFAULTS(), (b, d) => b.layer === 'review' && inputId(b.input) === inputId(d.input) && b.gesture === d.gesture);
  if (v < 3) add(VOLUME_DEFAULTS(), (b, d) => sameLayer(b, d) && inputId(b.input) === inputId(d.input));
  if (v < 4) add(PANEFULLSCREEN_DEFAULTS(), (b, d) => b.layer !== 'review' && inputId(b.input) === inputId(d.input) && b.gesture === d.gesture);
  return out;
}

/**
 * The bindings that apply now: outside review mode the global layer; in review mode the review layer, plus the global
 * bindings it doesn't replace (same button and gesture). The result has no layer fields, so matchKey takes it as is.
 */
export function layered(bindings, reviewing) {
  const global = bindings.filter((b) => b.layer !== 'review');
  if (!reviewing) return withHolds(global, false);
  const review = bindings.filter((b) => b.layer === 'review').map(({ layer, ...b }) => b);
  return withHolds([...global.filter((g) => !review.some((r) => inputId(r.input) === inputId(g.input) && r.gesture === g.gesture)), ...review], true);
}

/**
 * Holding ▼ / ▲ when the presenter sends the same key held (0.4.8). Some presenters (a Norwii in its arrow mode:
 * → / ←, through Kriya Host or a browser) send their own key for as long as the button is held (a key down, the OS's
 * autorepeat, the release) instead of a separate key for the hold (the USB clicker's "." / "b" and F5 / Esc). A button
 * whose press is next / prev and that has no long press of its own then gets the hold the docs promise: outside review
 * mode hold ▼ cancels and hold ▲ repeats; in review mode they scroll half a page, as ▲ ▼ do by default there. A learned
 * long press (or one set to something else) wins. Such a button's press fires on release (a hold is told apart).
 */
export const IMPLIED_HOLDS = { global: { next: 'cancel', prev: 'repeat' }, review: { next: 'scroll-down', prev: 'scroll-up' } };
function withHolds(list, reviewing) {
  const implied = IMPLIED_HOLDS[reviewing ? 'review' : 'global'];
  const extra = [];
  for (const b of list) {
    const long = b.gesture === 'press' && implied[b.action];
    const id = long && inputId(b.input);
    if (!long || list.some((x) => x.gesture === 'long' && inputId(x.input) === id) || extra.some((x) => inputId(x.input) === id)) continue;
    extra.push({ input: b.input, gesture: 'long', action: long, implied: true });
  }
  return extra.length ? [...list, ...extra] : list;
}

export function saveBindings(storage, bindings) {
  const clean = cleanBindings(bindings) ?? [];
  try {
    storage?.setItem(MAP_KEY, JSON.stringify({ v: MAP_VERSION, bindings: clean }));
  } catch {}
  return clean;
}

export function resetBindings(storage) {
  try {
    storage?.removeItem(MAP_KEY);
  } catch {}
  return loadBindings(null);
}

/** A stable id for a physical input ("k:pagedown", "k:F5+shift", "m:2"). */
export function inputId(i) {
  if (i.type === 'mouse') return `m:${i.button}`;
  const k = i.key && i.key !== 'Unidentified' ? lc(i.key) : `code:${i.code ?? ''}`;
  return `k:${k}${['ctrl', 'alt', 'meta', 'shift'].filter((m) => i[m]).map((m) => `+${m}`).join('')}`;
}

const MOUSE = { 1: 'Middle button', 2: 'Right button', 3: 'Back button', 4: 'Forward button' };
const NAMES = { AudioVolumeUp: 'Volume +', AudioVolumeDown: 'Volume −', ' ': 'Space', '.': '. (period)', Escape: 'Esc', PageUp: 'PageUp ▲', PageDown: 'PageDown ▼', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
/** How the learn screen shows an input: "Shift + F5", "PageDown ▼", "Right button". */
export function inputLabel(i) {
  if (i.type === 'mouse') return `${MOUSE[i.button] ?? `Mouse ${i.button}`} (mouse)`;
  const k = i.key === 'Unidentified' ? i.code || '?' : NAMES[i.key] ?? (i.key.length === 1 ? i.key.toUpperCase() : i.key);
  return [i.ctrl && 'Ctrl', i.alt && 'Alt', i.meta && 'Meta', i.shift && 'Shift', k].filter(Boolean).join(' + ');
}
export const actionLabel = (a) => ACTIONS.find(([x]) => x === a)?.[1] ?? a;

const GESTURE_WORDS = { double: 'twice', long: 'held' };
/**
 * The listening overlay's cancel line (0.4.5 N1): "Press Esc to cancel", the keyboard's way, always. A clicker button
 * shows only when the user mapped cancel to one themselves in Settings → Clicker ("Press Esc or F9 to cancel"); the
 * default map's cancel keys ("." / "b", what a hold of ▼ sends) and ▼'s own cancel while listening confuse people, so
 * they aren't named.
 */
export function cancelHintText(bindings) {
  const same = (a, b) => inputId(a.input) === inputId(b.input) && a.gesture === b.gesture && (a.layer ?? 'global') === (b.layer ?? 'global') && a.action === b.action;
  const mine = (bindings ?? []).filter((b) => b.action === 'cancel' && (b.layer ?? 'global') === 'global' && !(b.input.type === 'key' && b.input.key === 'Escape') && !DEFAULT_BINDINGS.some((d) => same(d, b)));
  const labels = [...new Set(mine.map((b) => `${inputLabel(b.input)}${GESTURE_WORDS[b.gesture] ? ` ${GESTURE_WORDS[b.gesture]}` : ''}`))].slice(0, 2);
  return labels.length ? `Press Esc or ${labels.join(' or ')} to cancel` : 'Press Esc to cancel';
}

function keyEq(b, ev) {
  // An F-key an input method (IBus) reports as "Process" / "Unidentified" is still its physical key.
  if (b.key && /^F\d{1,2}$/.test(b.key) && (ev.key === 'Process' || ev.key === 'Unidentified') && ev.code === b.key) return true;
  if (b.key && b.key !== 'Unidentified') return b.key === ev.key || lc(b.key) === lc(ev.key);
  return !!b.code && b.code === ev.code;
}

function group(bindings, matches) {
  if (!matches.length) return null;
  const set = {};
  for (const b of matches) set[b.gesture] = b.action;
  return { id: inputId(matches[0].input), input: matches[0].input, set, global: matches.some((b) => b.global) };
}

/**
 * The bindings for a key event: { id, input, set: {press?, double?, long?}, global } or null. Ctrl/Alt/Meta must be
 * exactly as bound; Shift only counts when a binding asks for it (so "b" matches "B", as it always did), and a binding
 * that asks for Shift wins over one that doesn't.
 */
export function matchKey(bindings, ev) {
  const keyed = bindings.filter((b) => b.layer !== 'review' && b.input.type === 'key' && keyEq(b.input, ev) && !!b.input.ctrl === !!ev.ctrlKey && !!b.input.alt === !!ev.altKey && !!b.input.meta === !!ev.metaKey);
  const shifted = keyed.filter((b) => b.input.shift);
  if (ev.shiftKey && shifted.length) return group(bindings, shifted.filter((b) => inputId(b.input) === inputId(shifted[0].input)));
  const plain = keyed.filter((b) => !b.input.shift);
  return group(bindings, plain.filter((b) => plain.length && inputId(b.input) === inputId(plain[0].input)));
}

export function matchMouse(bindings, button) {
  return group(bindings, bindings.filter((b) => b.layer !== 'review' && b.input.type === 'mouse' && b.input.button === button));
}

/**
 * What one button and press would do in each layer, for the playground: { global, review } (action ids, or null).
 * Nothing runs.
 */
export function describe(bindings, input, gesture) {
  const id = inputId(input);
  const find = (list) => list.find((b) => inputId(b.input) === id && b.gesture === gesture)?.action ?? null;
  return { global: find(layered(bindings, false)), review: find(layered(bindings, true)) };
}

/** The presses one button has in either layer, in GESTURES order (a double press is only told apart where mapped). */
export const gesturesOf = (bindings, id) => {
  const all = [...layered(bindings, false), ...layered(bindings, true)];
  return GESTURES.filter((g) => all.some((b) => inputId(b.input) === id && b.gesture === g));
};

/** Every key name the map uses (the launchpad hands these over when they land in its page). */
export const boundKeys = (bindings) => [...new Set(bindings.filter((b) => b.input.type === 'key' && b.input.key !== 'Unidentified').map((b) => b.input.key))];

/**
 * Press / double press / long press for each input. down(m, canUp) with a match from matchKey/matchMouse, up(id) on
 * release. A double press waits DOUBLE_MS for the second press (only for inputs that have a double binding); a long
 * press needs the release (canUp), else it counts as a press. While the first press of a double waits, a press whose
 * own action is "answer" completes the double (the USB clicker sends Tab then Enter for its double press).
 * fire(action, {id, gesture, held}) — held: the input was still down when its action fired.
 */
export function createGestures({ fire, wait = setTimeout, clear = clearTimeout, now = Date.now }) {
  let pending = null; // { id, m, timer }
  let hold = null; // { id, m, timer, done }
  const down = new Set();

  const tap = (m) => {
    if (m.set.double) {
      pending = {
        id: m.id,
        m,
        timer: wait(() => {
          pending = null;
          if (m.set.press) fire(m.set.press, { id: m.id, gesture: 'press', held: down.has(m.id) });
        }, DOUBLE_MS),
      };
    } else if (m.set.press) fire(m.set.press, { id: m.id, gesture: 'press', held: down.has(m.id) });
  };

  return {
    get waiting() {
      return !!pending;
    },
    isDown: (id) => down.has(id),
    down(m, canUp = true) {
      if (canUp) down.add(m.id);
      if (pending) {
        const p = pending;
        if (p.id === m.id) {
          clear(p.timer);
          pending = null;
          return fire(p.m.set.double, { id: m.id, gesture: 'double', held: false });
        }
        if (m.set.press === 'answer' && p.m.set.double) {
          clear(p.timer);
          pending = null;
          return fire(p.m.set.double, { id: p.id, gesture: 'double', held: false });
        }
      }
      if (m.set.long && canUp) {
        if (hold) clear(hold.timer);
        const h = (hold = { id: m.id, m, done: false, at: now() });
        h.timer = wait(() => {
          h.done = true;
          fire(m.set.long, { id: m.id, gesture: 'long', held: true });
        }, LONG_MS);
        return;
      }
      tap(m);
    },
    up(id) {
      down.delete(id);
      if (!hold || hold.id !== id) return;
      const h = hold;
      hold = null;
      clear(h.timer);
      if (!h.done) tap(h.m);
    },
    reset() {
      if (pending) clear(pending.timer);
      if (hold) clear(hold.timer);
      pending = hold = null;
      down.clear();
    },
  };
}

/**
 * The learn screen's capture: feed it downs and ups of one physical input; it reports { input, gesture } once it can
 * tell a press, a double press and a long press apart.
 */
export function createCapture({ done, wait = setTimeout, clear = clearTimeout }) {
  let first = null; // { id, input, downs, timer, longT, long }
  const finish = (gesture) => {
    if (!first) return;
    clear(first.timer);
    clear(first.longT);
    const r = { input: first.input, gesture };
    first = null;
    done(r);
  };
  return {
    down(input) {
      const id = inputId(input);
      if (first && first.id !== id) finish(first.long ? 'long' : 'press');
      if (first) {
        first.downs++;
        return finish('double');
      }
      first = { id, input, downs: 1, long: false, timer: null };
      first.longT = wait(() => first && (first.long = true), LONG_MS);
    },
    up(input) {
      if (!first || first.id !== inputId(input)) return;
      clear(first.longT);
      if (first.long) return finish('long');
      clear(first.timer);
      first.timer = wait(() => finish('press'), DOUBLE_MS + 60);
    },
    cancel() {
      if (first) (clear(first.timer), clear(first.longT));
      first = null;
    },
  };
}

// ---- the Norwii's ▼ hold in the Keyboard shortcuts dialog (0.4.11; host/clicker_norwii.go, R5d) ----
// Kriya Host sends a grabbed Norwii's ▼ hold as the `reviewmode` action (the founder's choice), not as a held ▼, so
// for that clicker the implied hold "▼ held → Cancel" (IMPLIED_HOLDS) doesn't happen: ▼ held is Review mode on / off.
// Its ▲ hold reaches the panel as F5 (repeat), as the map already says.

export const NORWII_VID = '3243';

/**
 * Which ▼ hold the panel can tell from the clickers it knows: 'norwii' (a Kriya Host holds a Norwii, and no other
 * clicker is known), 'mixed' (a Norwii and another clicker), 'other' (only other clickers), 'unknown' (no Kriya Host
 * clicker with a device: a clicker straight into the browser doesn't say what it is).
 * hosts: web/clicker.js hostClickerStatus(); otherLive: another clicker is known to be live (the clicker bridge).
 */
export function downHoldModel(hosts = [], otherLive = false) {
  const devs = hosts.filter((s) => s?.online && s.info?.enabled !== false).flatMap((s) => s.info?.devices ?? []).filter((d) => d && !d.error);
  const norwii = devs.some((d) => String(d.vid).toLowerCase() === NORWII_VID && d.grabbed);
  const other = otherLive || devs.some((d) => String(d.vid).toLowerCase() !== NORWII_VID);
  return norwii ? (other ? 'mixed' : 'norwii') : other ? 'other' : 'unknown';
}

/**
 * The saved bindings (indices into `bindings`) that run an action, in either layer: Settings → Clicker highlights them
 * when the Keyboard shortcuts table's clicker cell opens it (0.4.12 KB2). Talk's second keyboard key (talk2) is Talk;
 * F8 (global) is the keyboard's, so never one of them.
 */
export function clickerRowsFor(action, bindings) {
  const a = action === 'talk2' ? 'talk' : action;
  return (bindings ?? []).flatMap((b, i) => (b.action === a && !b.global ? [i] : []));
}

const GESTURE_LABEL = { press: '', double: 'twice', long: 'held' };
export const NORWII_DOWN_HOLD = '▼ held (Norwii)';
/** The dialog's note when the model can't be told. */
export const NORWII_DOWN_HOLD_NOTE = '▼ held: review mode (Norwii)';

/**
 * The clicker's buttons for one action, as the Keyboard shortcuts dialog shows them: [{ label, review }] (the global
 * layer, then what review mode changes). F8 (global) is the keyboard's, so not here. model: downHoldModel().
 * 'norwii': the implied ▼ hold leaves Cancel (and review mode's scroll down) and Review mode gets "▼ held (Norwii)";
 * 'mixed': it stays, marked "(not Norwii)", and Review mode gets the Norwii's; 'other' / 'unknown': as mapped.
 */
export function clickerButtons(action, bindings, model = 'unknown') {
  const out = [];
  const norwii = model === 'norwii' || model === 'mixed';
  const add = (list, review) => {
    for (const b of list) {
      if (b.action !== action || b.global) continue;
      // An implied ▼ hold (from a "next" press: IMPLIED_HOLDS) is the Norwii's review mode instead.
      const downHold = b.implied && (b.action === IMPLIED_HOLDS.global.next || b.action === IMPLIED_HOLDS.review.next);
      if (downHold && model === 'norwii') continue;
      const label = `${inputLabel(b.input)}${GESTURE_LABEL[b.gesture] ? ` ${GESTURE_LABEL[b.gesture]}` : ''}${downHold && model === 'mixed' ? ' (not Norwii)' : ''}`;
      if (!out.some((x) => x.label === label && x.review === review)) out.push({ label, review });
    }
  };
  const g = layered(bindings, false);
  add(g, false);
  if (action === 'reviewmode' && norwii) out.push({ label: NORWII_DOWN_HOLD, review: false });
  // Review mode: only what it changes.
  add(layered(bindings, true).filter((b) => !g.some((x) => x.action === b.action && x.gesture === b.gesture && x.input.key === b.input.key && x.input.button === b.input.button)), true);
  return out;
}
