// The panel's keyboard shortcuts (0.4.11 KB1): which key combination runs which action. Pure: no DOM, so the tests load
// it in node and the server validates a synced map with it (server/shortcuts.ts). web/shortcuts.js runs keys through
// it; the Keyboard shortcuts dialog (web/shortcutsui.js) edits it. The actions are the clicker's (clicker-map.js
// ACTIONS ids), so one table shows both (KB2).
//
// Defaults, and why each key:
//   Talk / send        Tab         one key starts a voice message and the same key sends it (0.4.10 KB5, the founder:
//                                  "F8 is too far for people"). Tab is also focus navigation (WCAG 2.1.1 / 2.1.2), so
//                                  it talks only where focus navigation isn't needed (focusKeyOk below; web/shortcuts.js
//                                  tabHere): no Ctrl / Alt / Meta / Shift (Shift + Tab always moves the focus back), and
//                                  the focus on the page itself, the panel's own buttons or the chat composer (typed
//                                  text stays there). In another text box, a dialog, a form, a menu or a canvas page Tab
//                                  moves the focus as always. A USB presenter's presentation button sends Tab too: where
//                                  this browser gets that presenter's keys itself, the clicker's own Tab handling runs
//                                  it (web/clicker.js clickerTakesKey), so a press acts once. Accessibility: the dialog's
//                                  "F8 only" gives Tab back to focus navigation.
//   Talk / send (2nd)  F8          the old default, kept: F8 does nothing in Chrome, Edge, Firefox or Safari and types
//                                  no text, so it works from any text box and from a canvas page too.
//   Answer the item    Shift + F8  the same key, about what is on the canvas (its approval, when one waits).
//   Cancel             Esc         while a take is recorded only: otherwise Esc keeps its meaning (close, leave).
//   Previous / next    Ctrl + ← / Ctrl + →   canvas tabs. Never in a text box (there they move by a word).
//   Review mode        Alt + R     no browser or OS meaning on Windows, Linux or ChromeOS (Chrome's Alt menu keys are
//                                  F and E; Firefox's menu letters have no R); on a Mac Option + R types "®" in a text
//                                  box, so it is matched by the key's place (code KeyR) and never in a text box. The
//                                  old plain R stays (web/app/review-mode.js).
//   Repeat the reply   (none)      unset: each F-key left is someone's (F5 reload, F7 caret browsing, F9 Firefox's
//                                  reader view, F10 menu, F11 full screen, F12 tools); pick one in the dialog.
//
// Saved maps (only what differs from the defaults) carry a version: v1 (0.4.10-dev.4, F8 the only talk key) is moved
// to v2 by migrate(): no custom talk key → Tab and F8 (nothing saved changes); a custom talk key stays the only one.

export const MAP_KEY = 'upa.shortcuts.map';
export const MAP_VERSION = 2;

/** The actions a keyboard shortcut can run, in the table's order: [id, label, what it does]. */
export const ACTIONS = [
  ['talk', 'Talk / send', 'Start a voice message; the same key sends it'],
  ['talk2', 'Talk / send: second key', 'The same, from a second key (F8 works from a text box too)'],
  ['answer', 'Answer the item on screen', 'A voice message about the canvas item (its approval, when one waits)'],
  ['cancel', 'Cancel the recording', 'Drop the voice message being recorded, nothing is sent'],
  ['prev', 'Previous canvas tab', 'The tab to the left'],
  ['next', 'Next canvas tab', 'The tab to the right'],
  ['reviewmode', 'Review mode on/off', 'The item on screen full screen, and back'],
  ['repeat', 'Repeat the last reply', 'Say the last spoken reply again (or stop speaking)'],
  ['point', 'Point mode on/off', 'Point & say: pins on the page and a spoken note for each'],
];
export const ACTION_IDS = ACTIONS.map(([a]) => a);

/** A key combination: { key, ctrl?, alt?, shift?, meta? }; key as KeyboardEvent.key ("F8", "ArrowLeft", "r"). */
const combo = (key, mods = {}) => ({ key, ...mods });
export const DEFAULTS = Object.freeze({
  talk: combo('Tab'),
  talk2: combo('F8'),
  answer: combo('F8', { shift: true }),
  cancel: combo('Escape'),
  prev: combo('ArrowLeft', { ctrl: true }),
  next: combo('ArrowRight', { ctrl: true }),
  reviewmode: combo('r', { alt: true }),
  repeat: null,
  point: null,
});

const MODS = ['ctrl', 'alt', 'shift', 'meta'];
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'OS', 'NumLock', 'ScrollLock', 'Dead', 'Process', 'Unidentified']);
const lc = (k) => (typeof k === 'string' && k.length === 1 ? k.toLowerCase() : k);
export const isFKey = (k) => /^F([1-9]|1\d|2[0-4])$/.test(k);

/** A combination checked (a hand-edited or synced map): normalized, or null. */
export function cleanCombo(c) {
  if (!c || typeof c !== 'object' || typeof c.key !== 'string' || !c.key || c.key.length > 24 || MODIFIER_KEYS.has(c.key)) return null;
  const out = { key: lc(c.key) };
  for (const m of MODS) if (c[m] === true) out[m] = true;
  return out;
}

/** A combination from a key event (the dialog's recorder), or null for a lone modifier. */
export function comboOf(e) {
  if (!e || typeof e.key !== 'string' || MODIFIER_KEYS.has(e.key)) return null;
  // With Alt (Option on a Mac) a letter or digit is its place on the keyboard: Option + R types "®".
  let key = e.key;
  if (e.altKey && typeof e.code === 'string' && /^(Key[A-Z]|Digit\d)$/.test(e.code)) key = e.code.slice(-1);
  // Shift + a letter is the letter (with shift); Shift + a symbol is the symbol it types ("?"), without Shift.
  const out = cleanCombo({ key, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, shift: e.shiftKey && (key.length > 1 || /[a-z0-9]/i.test(key)) });
  return out;
}

/** A stable id: "ctrl+arrowleft", "shift+f8", "alt+r". */
export function comboId(c) {
  if (!c) return '';
  return [...MODS.filter((m) => c[m]), String(c.key).toLowerCase()].join('+');
}

/** Whether a key event is this combination: modifiers exactly, letters by place too (Option + R on a Mac). */
export function matches(c, e) {
  if (!c || !e || typeof e.key !== 'string') return false;
  for (const m of MODS) if (!!c[m] !== !!e[`${m}Key`]) {
    // Shift is part of a symbol ("?" is Shift + /): only a combination that asks for it, or a letter / named key, checks it.
    if (m === 'shift' && !c.shift && c.key.length === 1 && !/[a-z0-9]/i.test(c.key)) continue;
    return false;
  }
  if (e.key.toLowerCase() === c.key.toLowerCase()) return true;
  if (c.key.length === 1 && /[a-z0-9]/.test(c.key) && typeof e.code === 'string') return e.code === `Key${c.key.toUpperCase()}` || e.code === `Digit${c.key}`;
  // An F-key an input method (IBus) reports as "Process" / "Unidentified" is still its key.
  return isFKey(c.key) && (e.key === 'Process' || e.key === 'Unidentified') && e.code === c.key;
}

const NAMES = { ' ': 'Space', escape: 'Esc', arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', pageup: 'PageUp', pagedown: 'PageDown', enter: 'Enter', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', home: 'Home', end: 'End', insert: 'Insert' };
/** How a combination is shown: ["Ctrl", "←"] (one <kbd> each); mac: ⌃ ⌥ ⇧ ⌘ names. */
export function comboKeys(c, { mac = false } = {}) {
  if (!c) return [];
  const mod = mac ? { ctrl: 'Control', alt: 'Option', shift: 'Shift', meta: 'Command' } : { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' };
  const k = String(c.key);
  const name = NAMES[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k);
  return [...MODS.filter((m) => c[m]).map((m) => mod[m]), name];
}
export const comboLabel = (c, o) => comboKeys(c, o).join(' + ');

/** aria-keyshortcuts' form of a combination ("Control+ArrowLeft", "Alt+R", "F8"). */
export function ariaKeys(c) {
  if (!c) return '';
  const mod = { ctrl: 'Control', alt: 'Alt', shift: 'Shift', meta: 'Meta' };
  const k = c.key === ' ' ? 'Space' : c.key.length === 1 ? c.key.toUpperCase() : c.key.charAt(0).toUpperCase() + c.key.slice(1);
  return [...MODS.filter((m) => c[m]).map((m) => mod[m]), k === 'Escape' ? 'Escape' : k].join('+');
}

/**
 * Whether a combination may act while the focus is in a text box. Only keys that type nothing and edit nothing: an
 * F-key (F8 talks from the composer, item U6), and Esc for cancel while a take is recorded. Never a letter, an arrow
 * with Ctrl (a word to the left), Tab, Enter, Space or Backspace.
 */
export const worksInText = (c, action) => !!c && (isFKey(c.key) || (action === 'cancel' && c.key === 'Escape' && !c.ctrl && !c.alt && !c.meta));

// Keys with Ctrl / Alt / Meta that edit text or move the caret in a text box (Windows, Linux and Mac): never taken there.
const EDITING = new Set([
  ...['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'home', 'end', 'backspace', 'delete'].flatMap((k) => [`ctrl+${k}`, `ctrl+shift+${k}`, `alt+${k}`, `alt+shift+${k}`, `meta+${k}`, `meta+shift+${k}`]),
  ...['a', 'c', 'v', 'x', 'z', 'y', 'b', 'i', 'u', 'k'].flatMap((k) => [`ctrl+${k}`, `meta+${k}`]),
  'ctrl+shift+z', 'meta+shift+z', 'ctrl+shift+v', 'meta+shift+v', 'ctrl+enter', 'meta+enter',
]);

/**
 * Whether a combination may act from the chat composer (KB5, the founder: "the composer must not swallow or pass
 * through the bound key"): everything that works in a text box, Tab (focus navigation there is not needed), and any
 * combination with Ctrl / Alt / Meta that neither types nor edits (not Ctrl + ← etc., Ctrl + C / V / Z …, and not
 * Alt / Option + a letter or digit, which types a character on a Mac). A plain letter, Space, Enter or an arrow types
 * or moves the caret: it stays the composer's.
 */
export function worksInComposer(c, action) {
  if (!c) return false;
  if (worksInText(c, action) || isFocusKey(c)) return true;
  if (!c.ctrl && !c.alt && !c.meta) return false;
  if (c.alt && !c.ctrl && !c.meta && /^[a-z0-9]$/i.test(c.key)) return false;
  return !EDITING.has(comboId(c));
}

/** Talk / send's two rows run the same action. */
export const TALK_ACTIONS = new Set(['talk', 'talk2']);
export const runsAs = (action) => (TALK_ACTIONS.has(action) ? 'talk' : action);

/** Tab with no modifier: a key that is also focus navigation (KB5). */
export const isFocusKey = (c) => !!c && String(c.key).toLowerCase() === 'tab' && !c.ctrl && !c.alt && !c.meta && !c.shift;

/**
 * Where a focus-navigation key (bare Tab) may run its action instead of moving the focus (KB5). place = what has the
 * focus: 'page' (nothing, the page itself), 'chrome' (the panel's own buttons and links), 'composer' (the chat box, its
 * text kept), 'text' (another text box), 'dialog' (a modal dialog or a form in one), 'form' (a settings form), 'menu',
 * 'frame' (a canvas page, VS Code). Only the first three.
 */
export const focusKeyOk = (place) => place === 'page' || place === 'chrome' || place === 'composer';

// Combinations the browser or the OS keeps for itself: the page never gets them, or must not take them.
const TAKEN = new Map([
  ['ctrl+w', 'closes the tab'], ['ctrl+t', 'opens a tab'], ['ctrl+n', 'opens a window'], ['ctrl+tab', 'switches tabs'], ['ctrl+shift+tab', 'switches tabs'],
  ['ctrl+shift+w', 'closes the window'], ['ctrl+shift+n', 'opens a private window'], ['ctrl+shift+t', 'reopens a tab'], ['ctrl+q', 'quits the browser'],
  ['alt+f4', 'closes the window'], ['alt+tab', 'switches windows'], ['meta+tab', 'switches apps'], ['meta+q', 'quits the browser'], ['meta+w', 'closes the tab'], ['meta+t', 'opens a tab'], ['meta+n', 'opens a window'],
  ['ctrl+alt+delete', 'is the system\'s'], ['meta+l', 'locks the computer'], ['meta+d', 'shows the desktop'], ['meta', 'is the system\'s'],
]);
// The browser's or the panel's, which a page can take but people expect: a warning, not a refusal.
const BUSY = new Map([
  ['f1', 'opens help'], ['f3', 'finds on the page'], ['f5', 'reloads the page'], ['ctrl+r', 'reloads the page'], ['f6', 'goes to the address bar'], ['ctrl+l', 'goes to the address bar'],
  ['f7', 'turns on caret browsing'], ['f9', 'opens reader view in Firefox'], ['f10', 'opens the browser menu'], ['f11', 'is full screen'], ['f12', 'opens the developer tools'],
  ['ctrl+f', 'finds on the page'], ['ctrl+p', 'prints'], ['ctrl+s', 'saves the page'], ['ctrl+d', 'bookmarks the page'], ['ctrl+h', 'opens the history'], ['ctrl+j', 'opens the downloads'],
  ['ctrl+shift+i', 'opens the developer tools'], ['ctrl+shift+j', 'opens the console'], ['ctrl+u', 'shows the page source'], ['ctrl+o', 'opens a file'], ['ctrl+a', 'selects everything'],
  ['ctrl+c', 'copies'], ['ctrl+v', 'pastes'], ['ctrl+x', 'cuts'], ['ctrl+z', 'undoes'], ['ctrl+y', 'redoes'], ['ctrl+=', 'zooms in'], ['ctrl+-', 'zooms out'], ['ctrl+0', 'resets the zoom'],
  ['alt+arrowleft', 'goes back'], ['alt+arrowright', 'goes forward'], ['alt+home', 'opens the home page'], ['alt+d', 'goes to the address bar'], ['alt+f', 'opens the browser menu'], ['alt+e', 'opens the browser menu'],
  ['ctrl+k', 'opens the launchpad\'s search'], ['alt+n', 'is the launchpad\'s'], ['alt+0', 'shows all agents (launchpad)'],
  ['ctrl+alt+arrowleft', 'switches workspaces on Linux'], ['ctrl+alt+arrowright', 'switches workspaces on Linux'], ['alt+f8', 'resizes the window on Linux'], ['alt+f7', 'moves the window on Linux'],
]);

/**
 * What to tell the user about a new combination for an action, given the whole map and the clicker's bindings:
 * { block?: reason, warn: [reasons], clash?: action id it is already bound to }. Nothing in it: fine.
 */
export function check(c, action, map, { clickerKeys = [], mac = false } = {}) {
  const out = { warn: [] };
  const id = comboId(c);
  if (!c) return { block: 'Press a key', warn: [] };
  const bare = !c.ctrl && !c.alt && !c.meta;
  const k = c.key.toLowerCase();
  if (TAKEN.has(id)) return { block: `${comboLabel(c, { mac })} ${TAKEN.get(id)}: the page never gets it`, warn: [] };
  if (/^alt\+\d$/.test(id) || /^alt\+shift\+\d$/.test(id)) return { block: `${comboLabel(c, { mac })} switches agents (the launchpad's Alt + 1 … 9)`, warn: [] };
  if (k === 'tab' && bare && !c.shift) out.warn.push('Tab also moves the focus between buttons and links. As a shortcut it acts on the page, the panel\'s buttons and the chat box only; in other text boxes, dialogs, menus and canvas pages (and Shift + Tab everywhere) it still moves the focus. Keyboard or screen-reader user: "F8 only" gives Tab back.');
  else if (k === 'escape' && action !== 'cancel') out.warn.push('Esc closes menus and dialogs and leaves review mode; it keeps doing that and also runs this.');
  else if (BUSY.has(id)) out.warn.push(`${comboLabel(c, { mac })} ${BUSY.get(id)}; here it runs this instead.`);
  if (mac && c.ctrl && (k === 'arrowleft' || k === 'arrowright') && !c.alt && !c.meta && !c.shift) out.warn.push('On a Mac, Control + ← / → switch desktops (Mission Control) unless that is turned off in System Settings → Keyboard → Shortcuts.');
  if (bare && !isFKey(c.key) && k !== 'escape' && k !== 'tab') out.warn.push('It acts only when the focus is not in a text box (there it types or moves the caret).');
  // Talk / send's two rows are one action: the same key on both is no clash.
  const clash = Object.entries(map).find(([a, b]) => a !== action && !(TALK_ACTIONS.has(a) && TALK_ACTIONS.has(action)) && b && comboId(b) === id);
  if (clash) out.clash = clash[0];
  const clickerIds = new Set(clickerKeys.map((k) => comboId(cleanCombo(k))));
  if (clickerIds.has(id)) out.warn.push('The clicker uses this key too (Settings → Clicker): from this keyboard the shortcut wins.');
  return out;
}

/** The map that applies: the defaults with the saved changes on top ({ action: combo | null }). */
export function resolve(overrides) {
  const out = {};
  for (const a of ACTION_IDS) out[a] = DEFAULTS[a] ? { ...DEFAULTS[a] } : null;
  if (!overrides || typeof overrides !== 'object') return out;
  for (const a of ACTION_IDS) {
    if (!(a in overrides)) continue;
    out[a] = overrides[a] === null ? null : cleanCombo(overrides[a]) ?? out[a];
  }
  // One action per combination: a later action loses a combination an earlier one has (a hand-edited map).
  const seen = new Set();
  for (const a of ACTION_IDS) {
    const id = comboId(out[a]);
    if (!id) continue;
    if (seen.has(id)) out[a] = null;
    else seen.add(id);
  }
  return out;
}

/** Only what differs from the defaults (what is saved): a default changed in a later version still reaches everyone. */
export function overridesOf(map) {
  const out = {};
  for (const a of ACTION_IDS) {
    const want = map?.[a] ? cleanCombo(map[a]) : null;
    if (comboId(want) !== comboId(DEFAULTS[a])) out[a] = want;
  }
  return out;
}

/**
 * A v1 map's overrides (0.4.10-dev.4 and before: F8 the only talk key) as v2's (KB5). Saved maps hold only what
 * differs from the defaults, so a v1 map without a talk key had F8: it now gets Tab with F8 kept as the second key
 * (nothing to change). A custom talk key (or none) stays as it was, the only one: talk2 none. A v1 map that gave Tab to
 * another action keeps it there: talk stays F8, no second key.
 */
export function migrate(overrides) {
  const o = { ...overrides };
  if ('talk2' in o) return o;
  const tabElsewhere = Object.entries(o).some(([a, c]) => a !== 'talk' && c && isFocusKey(cleanCombo(c)));
  if ('talk' in o) o.talk2 = null;
  else if (tabElsewhere) Object.assign(o, { talk: combo('F8'), talk2: null });
  return o;
}

/**
 * A saved or synced map, checked: { v, overrides } with known actions and clean combinations only, or null. One that
 * says v1 is migrated first; one without a version (the panel's own PUT) is current.
 */
export function cleanSaved(j) {
  if (!j || typeof j !== 'object' || !j.overrides || typeof j.overrides !== 'object' || Array.isArray(j.overrides)) return null;
  if (j.v === 1) j = { ...j, overrides: migrate(j.overrides) };
  const overrides = {};
  for (const a of ACTION_IDS) {
    if (!(a in j.overrides)) continue;
    const v = j.overrides[a];
    if (v === null) overrides[a] = null;
    else {
      const c = cleanCombo(v);
      if (c) overrides[a] = c;
    }
  }
  return { v: MAP_VERSION, overrides };
}

export function load(storage) {
  try {
    const raw = storage?.getItem(MAP_KEY);
    return resolve(raw ? cleanSaved(JSON.parse(raw))?.overrides : null);
  } catch {
    return resolve(null);
  }
}

export function save(storage, map) {
  const saved = { v: MAP_VERSION, overrides: overridesOf(map) };
  try {
    if (Object.keys(saved.overrides).length) storage?.setItem(MAP_KEY, JSON.stringify(saved));
    else storage?.removeItem(MAP_KEY);
  } catch {}
  return resolve(saved.overrides);
}

/** Which action a key event runs, or null. */
export function actionFor(map, e) {
  for (const a of ACTION_IDS) if (map[a] && matches(map[a], e)) return a;
  return null;
}

// ---- the shortcut nudge (KB3) ----

export const NUDGE_KEY = 'upa.shortcuts.nudge';
export const NUDGE_AFTER = 3; // voice messages started with the mouse in a day

/**
 * The nudge's state after a voice message started with the mouse, and whether to show it now:
 * { state, show }. state = { day, mouse, shownDay?, never? } (kept in localStorage). desktop: a fine pointer that
 * hovers (never a phone or a touch-only screen). At most once a day, never after "Don't show again", and never while
 * the talk key is unset.
 */
export function nudgeAfterMouse(state, { day, desktop, hasKey }) {
  const s = state && typeof state === 'object' ? { ...state } : {};
  if (s.day !== day) Object.assign(s, { day, mouse: 0 });
  s.mouse = (Number(s.mouse) || 0) + 1;
  const show = !!desktop && !!hasKey && !s.never && s.shownDay !== day && s.mouse >= NUDGE_AFTER;
  if (show) s.shownDay = day;
  return { state: s, show };
}

/** The keyboard's talk key used: the count starts again (whoever uses it needs no tip). */
export const nudgeAfterKey = (state, day) => ({ ...(state && typeof state === 'object' ? state : {}), day, mouse: 0 });
