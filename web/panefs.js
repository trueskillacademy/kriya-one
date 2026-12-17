// NAT-CHATFS1: pure state, session persistence, voice-phrase parsing, and clicker LEFT/RIGHT remap
// for the two pane full-screen toggles (chat full-screen and canvas full-screen). No DOM imports, so
// node unit tests load it directly.

export const PANE_FS_KEY = 'upa.panefs';
export const PANE_FS_MODES = ['none', 'chat', 'canvas'];

/** Coerce any value to 'chat' | 'canvas' | 'none'. */
export function normalizePaneFs(v) {
  return v === 'chat' || v === 'canvas' ? v : 'none';
}

/** Read the saved pane full-screen mode from sessionStorage (or any Storage-like object). */
export function loadPaneFs(storage) {
  try {
    return normalizePaneFs(storage?.getItem?.(PANE_FS_KEY));
  } catch {
    return 'none';
  }
}

/** Persist the pane full-screen mode for this session ('none' clears the key). */
export function savePaneFs(storage, mode) {
  const m = normalizePaneFs(mode);
  try {
    if (m === 'none') storage?.removeItem?.(PANE_FS_KEY);
    else storage?.setItem?.(PANE_FS_KEY, m);
  } catch {}
  return m;
}

/** Toggle `target` ('chat' | 'canvas') against `current`: tapping the active one restores 'none'. */
export function nextPaneFs(current, target) {
  const cur = normalizePaneFs(current);
  const tgt = normalizePaneFs(target);
  if (tgt === 'none') return 'none';
  return cur === tgt ? 'none' : tgt;
}

// ---------------- voice phrases ----------------
// Standalone spoken commands to enter, toggle, or exit chat / canvas full-screen without matching
// ordinary sentences that merely mention "full screen" or "chat".

const FS = String.raw`full[\s-]?screen`;
const LEAD = String.raw`(?:please\s+)?`;
const TRAIL = String.raw`(?:\s+please)?`;
const OPEN_VERB = String.raw`(?:(?:open|enter|show|go|switch\s+to)\s+)?`;
const EXIT_VERB = String.raw`(?:exit|leave|close|end|stop|off)`;
const SHRINK_VERB = String.raw`(?:minimi[sz]e|restore|shrink|collapse)`;
const EXPAND_VERB = String.raw`(?:expand|maximi[sz]e)`;

const RE_TOGGLE_CHAT = new RegExp(String.raw`^${LEAD}toggle\s+(?:${FS}\s+chat|chat\s+${FS})${TRAIL}$`, 'i');
const RE_TOGGLE_CANVAS = new RegExp(String.raw`^${LEAD}toggle\s+(?:${FS}\s+canvas|canvas\s+${FS})${TRAIL}$`, 'i');
const RE_SET_CHAT = new RegExp(String.raw`^${LEAD}(?:${OPEN_VERB}(?:${FS}\s+chat|chat\s+${FS})|${EXPAND_VERB}\s+(?:the\s+)?chat)${TRAIL}$`, 'i');
const RE_SET_CANVAS = new RegExp(String.raw`^${LEAD}(?:${OPEN_VERB}(?:${FS}\s+canvas|canvas\s+${FS})|${EXPAND_VERB}\s+(?:the\s+)?canvas)${TRAIL}$`, 'i');
const RE_EXIT_CHAT = new RegExp(String.raw`^${LEAD}(?:${EXIT_VERB}\s+(?:${FS}\s+chat|chat\s+${FS})|${SHRINK_VERB}\s+(?:the\s+)?chat)${TRAIL}$`, 'i');
const RE_EXIT_CANVAS = new RegExp(String.raw`^${LEAD}(?:${EXIT_VERB}\s+(?:${FS}\s+canvas|canvas\s+${FS})|${SHRINK_VERB}\s+(?:the\s+)?canvas)${TRAIL}$`, 'i');
const RE_EXIT_ANY = new RegExp(String.raw`^${LEAD}(?:${EXIT_VERB}\s+${FS}|(?:normal|split)\s+view|show\s+both(?:\s+panes)?)${TRAIL}$`, 'i');

/**
 * Parse a spoken phrase into { action: 'set' | 'toggle' | 'exit', target: 'chat' | 'canvas' | 'any' } or null.
 */
export function parsePaneFsPhrase(text) {
  const s = String(text ?? '')
    .trim()
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  if (RE_TOGGLE_CHAT.test(s)) return { action: 'toggle', target: 'chat' };
  if (RE_TOGGLE_CANVAS.test(s)) return { action: 'toggle', target: 'canvas' };
  if (RE_EXIT_CHAT.test(s)) return { action: 'exit', target: 'chat' };
  if (RE_EXIT_CANVAS.test(s)) return { action: 'exit', target: 'canvas' };
  if (RE_SET_CHAT.test(s)) return { action: 'set', target: 'chat' };
  if (RE_SET_CANVAS.test(s)) return { action: 'set', target: 'canvas' };
  if (RE_EXIT_ANY.test(s)) return { action: 'exit', target: 'any' };
  return null;
}

function statusFor(mode) {
  if (mode === 'chat') return 'Chat full screen on';
  if (mode === 'canvas') return 'Canvas full screen on';
  return 'Split view restored';
}

/**
 * Compute the next mode and status string for a parsed phrase, or null if the phrase doesn't apply.
 */
export function applyPaneFsPhrase(current, parsed) {
  if (!parsed) return null;
  const cur = normalizePaneFs(current);
  if (parsed.action === 'set') {
    const mode = normalizePaneFs(parsed.target);
    return { mode, changed: mode !== cur, status: statusFor(mode) };
  }
  if (parsed.action === 'toggle') {
    const mode = nextPaneFs(cur, parsed.target);
    return { mode, changed: mode !== cur, status: statusFor(mode) };
  }
  if (parsed.action === 'exit') {
    if (parsed.target === 'any') {
      if (cur === 'none') return null;
      return { mode: 'none', changed: true, status: statusFor('none') };
    }
    if (cur === 'none') return { mode: 'none', changed: false, status: 'Already in split view' };
    return { mode: 'none', changed: true, status: statusFor('none') };
  }
  return null;
}

// ---------------- clicker LEFT/RIGHT remap in chat full-screen ----------------

/**
 * While chat full-screen is ON, remap presentation clicker LEFT/RIGHT (ArrowLeft / KEY_LEFT,
 * ArrowRight / KEY_RIGHT) to scroll the chat UP (-1) / DOWN (+1). UP/DOWN (PageUp, PageDown,
 * ArrowUp, ArrowDown) return 0 so they keep their usual action. When chat full-screen is OFF,
 * always returns 0.
 */
export function chatClickerScrollDir(ev, ctx) {
  if (!ev || !ctx?.chatFullscreen || !ctx.voiceIdle || ctx.capturing || ctx.dictating) return 0;
  if (ev.ctrlKey || ev.altKey || ev.metaKey) return 0;
  if (!ev.fromBridge && ctx.typing) return 0;
  if (ev.key === 'ArrowLeft' || ev.code === 'KEY_LEFT') return -1;
  if (ev.key === 'ArrowRight' || ev.code === 'KEY_RIGHT') return 1;
  return 0;
}

// ---------------- voice hook (panel wires this in pane-fullscreen.js) ----------------

let voiceHandler = null;

/** Register the panel's voice-phrase handler (called by web/app/pane-fullscreen.js). */
export function initPaneFsVoice(fn) {
  voiceHandler = typeof fn === 'function' ? fn : null;
}

/** Handle a spoken line in talk.js: returns a status string if consumed, else null. */
export function paneFsFromVoice(text) {
  return voiceHandler ? voiceHandler(text) : null;
}
