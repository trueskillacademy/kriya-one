// The gamepad's map and its engine (item 98: Kriya with a game controller, no keyboard or mouse). Pure: no DOM, so the
// tests load it in node (test/gamepad-map.test.ts). web/gamepad.js polls navigator.getGamepads() and feeds each
// snapshot to the engine, which turns it into events:
//   { type: 'press', action, button, repeat? }   a button went down (or, for prev/next tab and the D-pad, repeats)
//   { type: 'release', action, button, heldMs }  it came up (push to talk: the release sends after PTT_MS)
//   { type: 'hold', action, progress }            approve / request changes: still held, 0..1 of HOLD_MS
//   { type: 'hold-end', action, done, reason }    the hold finished (done) or was let go / called off (no action)
//   { type: 'scroll', target: 'chat'|'canvas', px } smooth analog scrolling, this many pixels this frame
//   { type: 'captured', button }                  the remap screen's answer (nothing else fires while it waits)
// Standard mapping (Xbox layout, the GP400 and most pads in Chrome/Electron): 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT,
// 7 RT, 8 View, 9 Menu (Start), 10 L3, 11 R3, 12-15 D-pad up/down/left/right, 16 Guide; axes 0/1 left stick, 2/3 right.
// Fixed (the user's own choice): left stick up/down scrolls the chat, right stick up/down the canvas / reviewed item.
// Safety: approve and request changes fire only after a full HOLD_MS hold of that button alone, whatever it is mapped
// to; a tap, a chord or a gap in the polling (the tab went to the background) calls the hold off. Buttons already down
// when the engine starts (or after reset) count only once they have been let go.

export const PAD_KEY = 'upa.gamepad.map';
export const PAD_VERSION = 1;
export const DEAD_ZONE = 0.18; // sticks: below this, nothing (pads rest a little off centre)
export const TRIGGER_ZONE = 0.06; // triggers at rest
export const HOLD_MS = 1000; // approve / request changes
export const PTT_MS = 700; // talk held this long: the release sends (push to talk), as the clicker
export const REPEAT_DELAY = 450;
export const REPEAT_EVERY = 180;
export const MAX_DT = 50; // ms of scrolling one snapshot may add (a stalled poll must not jump the page)
export const HOLD_GAP = 750; // ms between snapshots that calls a running hold off
/** Full-tilt stick speed in px/s; the triggers go FAST times that. */
export const SPEEDS = { slow: 700, normal: 1300, fast: 2200 };
export const FAST = 2.6;

/** What a button can do, in the order the remap screen lists them. */
export const ACTIONS = [
  ['talk', 'Start / stop dictation (hold: push to talk)'],
  ['send', 'Submit the dictation or message'],
  ['cancel', 'Cancel dictation · close · back'],
  ['review', 'Review mode on / off'],
  ['prev-tab', 'Previous canvas tab'],
  ['next-tab', 'Next canvas tab'],
  ['approve', 'Approve (hold 1 s)'],
  ['changes', 'Request changes (hold 1 s)'],
  ['focus-up', 'Move focus up'],
  ['focus-down', 'Move focus down'],
  ['focus-left', 'Move focus left'],
  ['focus-right', 'Move focus right'],
  ['fast-up', 'Fast scroll up (analog)'],
  ['fast-down', 'Fast scroll down (analog)'],
  ['legend', 'Show / hide the button legend'],
];
export const ACTION_IDS = ACTIONS.map(([a]) => a);
export const actionLabel = (a) => ACTIONS.find(([x]) => x === a)?.[1] ?? a;
/** Never on a tap: only a full HOLD_MS hold of that button alone. */
export const HOLD_ACTIONS = new Set(['approve', 'changes']);
const REPEATS = new Set(['prev-tab', 'next-tab', 'focus-up', 'focus-down', 'focus-left', 'focus-right']);
/** Analog: the button's value (a trigger) scrolls the canvas; never a press. */
const ANALOG = { 'fast-up': -1, 'fast-down': 1 };

/** button index → action. Guide is often kept by the system (Steam, the OS), so the left stick click shows the legend too. */
export const DEFAULT_MAP = Object.freeze({
  0: 'talk', 1: 'cancel', 2: 'send', 3: 'review', 4: 'prev-tab', 5: 'next-tab', 6: 'fast-up', 7: 'fast-down',
  8: 'changes', 9: 'approve', 10: 'legend', 12: 'focus-up', 13: 'focus-down', 14: 'focus-left', 15: 'focus-right', 16: 'legend',
});
export const BUTTON_COUNT = 17;
const NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu ≡', 'Left stick click', 'Right stick click', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →', 'Guide'];
/** Names for toasts and titles: "A", "LB", "Menu ≡", "D-pad ↑", "Button 20". */
export const buttonLabel = (i) => NAMES[i] ?? `Button ${i}`;
// Glyphs only where every font has them (⧉ didn't render in the panel's mono font).
const SHORT = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', '≡', 'L3', 'R3', '↑', '↓', '←', '→', '⌂'];
export const buttonShort = (i) => SHORT[i] ?? String(i);

/** The buttons an action is on, lowest first. */
export const buttonsFor = (map, action) => Object.entries(map).filter(([, a]) => a === action).map(([b]) => Number(b)).sort((a, b) => a - b);

/** Put an action on a button: the button's old action goes, and the action leaves its other buttons. */
export function assign(map, action, button) {
  const out = {};
  for (const [b, a] of Object.entries(map)) if (a !== action && Number(b) !== button) out[b] = a;
  out[button] = action;
  return out;
}

function cleanButtons(b) {
  if (!b || typeof b !== 'object') return null;
  const out = {};
  for (const [k, a] of Object.entries(b)) {
    const i = Number(k);
    if (Number.isInteger(i) && i >= 0 && i < 32 && ACTION_IDS.includes(a)) out[i] = a;
  }
  return out;
}

/** { enabled, buttons, speed, invert } from anything: unknown buttons, actions and settings dropped. enabled: Gamepad
 * control on (the default) or off (item 99: Settings → Gamepad, or desktop_window {gamepad: "off"}). */
export function cleanPadConfig(c) {
  return {
    enabled: c?.enabled !== false,
    buttons: cleanButtons(c?.buttons) ?? { ...DEFAULT_MAP },
    speed: Object.hasOwn(SPEEDS, c?.speed) ? c.speed : 'normal',
    invert: c?.invert === true,
  };
}

export function loadPadConfig(storage) {
  try {
    const raw = storage?.getItem(PAD_KEY);
    if (raw) return cleanPadConfig(JSON.parse(raw));
  } catch {}
  return cleanPadConfig(null);
}

export function savePadConfig(storage, cfg) {
  const c = cleanPadConfig(cfg);
  try {
    storage?.setItem(PAD_KEY, JSON.stringify({ v: PAD_VERSION, ...c }));
  } catch {}
  return c;
}

/** A stick axis through the dead zone and a gentle curve: 0 inside, ±1 at full tilt, finer near the centre. */
export function shape(v, dz = DEAD_ZONE) {
  const a = Math.abs(Number(v) || 0);
  if (a <= dz) return 0;
  const m = Math.min(1, (a - dz) / (1 - dz));
  return Math.sign(v) * m ** 1.8;
}

/** Talk held this long after its press: the release sends (push to talk). */
export const pttSends = (heldMs) => heldMs >= PTT_MS;

const isDown = (b) => !!b && (b.pressed === true || (typeof b.value === 'number' && b.value > 0.5));

/**
 * The engine. cfg = { buttons, speed, invert } (loadPadConfig). step(snapshot, t) → events; t in ms (performance.now()).
 */
export function createPadEngine(cfg) {
  let c = cleanPadConfig(cfg);
  let first = true;
  let fresh = false; // the next first snapshot: buttons already down are presses (item 101: the pad just appeared)
  let lastT = 0;
  const down = new Map(); // button → { at, nextRepeat }
  const stale = new Set(); // down before we started (or before a reset / chord): ignored until let go
  let hold = null; // { button, action, at }
  let capturing = false;
  let armed = false; // capture: every button has been let go since it began
  const swallow = new Set(); // the captured button: its release fires nothing

  const endHold = (out, done, reason) => {
    if (!hold) return;
    out.push({ type: 'hold-end', action: hold.action, button: hold.button, done, reason });
    hold = null;
  };

  return {
    setConfig(next) {
      c = cleanPadConfig(next);
    },
    config: () => c,
    capture(on) {
      capturing = !!on;
      // Nothing held now: the very next press is the answer (even before another snapshot shows them all up).
      armed = down.size === 0 && stale.size === 0;
    },
    capturing: () => capturing,
    holding: () => (hold ? { ...hold } : null),
    /**
     * Forget everything: a running hold is called off; buttons still down wait for their release. {fresh: true}
     * (item 101): the pad has just been handed to the page because of a press in it (the browser shows a pad only
     * after one), so whatever is down in the next first snapshot is that press, not a button held from a game.
     */
    reset({ fresh: f = false } = {}) {
      const out = [];
      endHold(out, false, 'reset');
      for (const b of down.keys()) stale.add(b);
      down.clear();
      first = true;
      fresh = !!f;
      return out;
    },
    step(s, t) {
      const out = [];
      const buttons = Array.isArray(s?.buttons) ? s.buttons : [];
      const axes = Array.isArray(s?.axes) ? s.axes : [];
      const n = Math.max(buttons.length, BUTTON_COUNT);
      if (first && !fresh) {
        first = false;
        lastT = t;
        for (let i = 0; i < n; i++) if (isDown(buttons[i])) stale.add(i);
        return out;
      }
      if (first) {
        // Fresh: no stale marks; the buttons down now are pressed now (those still stale from before stay stale).
        first = fresh = false;
        lastT = t;
      }
      const gap = t - lastT;
      const dt = Math.max(0, Math.min(MAX_DT, gap));
      lastT = t;
      if (hold && gap > HOLD_GAP) endHold(out, false, 'gap');

      // Buttons.
      const pressedNow = [];
      for (let i = 0; i < n; i++) {
        const isd = isDown(buttons[i]);
        if (stale.has(i)) {
          if (!isd) stale.delete(i);
          continue;
        }
        const was = down.get(i);
        if (isd && !was) pressedNow.push(i);
        else if (!isd && was) {
          down.delete(i);
          if (swallow.delete(i)) continue;
          if (hold && hold.button === i) endHold(out, false, 'released');
          const action = c.buttons[i];
          if (action && !capturing && !ANALOG[action] && !HOLD_ACTIONS.has(action)) out.push({ type: 'release', action, button: i, heldMs: t - was.at });
        }
      }
      if (capturing) {
        if (!armed && down.size === 0 && pressedNow.length === 0) armed = true;
        for (const i of pressedNow) down.set(i, { at: t, nextRepeat: Infinity });
        if (armed && pressedNow.length) {
          capturing = false;
          swallow.add(pressedNow[0]);
          out.push({ type: 'captured', button: pressedNow[0] });
        } else if (!armed) for (const i of pressedNow) swallow.add(i);
        return out;
      }
      for (const i of pressedNow) {
        const action = c.buttons[i];
        down.set(i, { at: t, nextRepeat: action && REPEATS.has(action) ? t + REPEAT_DELAY : Infinity });
        // Another button joining a hold calls it off: the hold must be that button alone. Both wait for a release.
        if (hold && hold.button !== i) {
          stale.add(hold.button);
          down.delete(hold.button);
          endHold(out, false, 'chord');
        }
        if (!action || ANALOG[action]) continue;
        if (HOLD_ACTIONS.has(action)) {
          if (down.size === 1) {
            hold = { button: i, action, at: t };
            out.push({ type: 'hold', action, button: i, progress: 0 });
          } else {
            stale.add(i);
            down.delete(i);
          }
          continue;
        }
        out.push({ type: 'press', action, button: i });
      }
      // Repeats.
      for (const [i, d] of down) {
        if (pressedNow.includes(i) || t < d.nextRepeat) continue;
        d.nextRepeat = Math.max(d.nextRepeat + REPEAT_EVERY, t + REPEAT_EVERY / 2);
        out.push({ type: 'press', action: c.buttons[i], button: i, repeat: true });
      }
      // The hold's progress, and its action once full.
      if (hold && !pressedNow.includes(hold.button)) {
        const p = Math.min(1, (t - hold.at) / HOLD_MS);
        if (p >= 1) {
          const h = hold;
          out.push({ type: 'press', action: h.action, button: h.button });
          endHold(out, true, 'held');
          // Done: keep it from repeating; the release fires nothing.
          stale.add(h.button);
          down.delete(h.button);
        } else out.push({ type: 'hold', action: hold.action, button: hold.button, progress: p });
      }
      // Analog scrolling: the sticks (fixed), and the triggers when mapped to fast scroll.
      if (dt > 0) {
        const speed = SPEEDS[c.speed] * (c.invert ? -1 : 1);
        const chat = shape(axes[1]) * speed * (dt / 1000);
        let canvas = shape(axes[3]) * speed * (dt / 1000);
        for (const [k, action] of Object.entries(c.buttons)) {
          const dir = ANALOG[action];
          const i = Number(k);
          if (!dir || stale.has(i)) continue;
          const v = Number(buttons[i]?.value ?? (buttons[i]?.pressed ? 1 : 0)) || 0;
          if (v <= TRIGGER_ZONE) continue;
          const m = Math.min(1, (v - TRIGGER_ZONE) / (1 - TRIGGER_ZONE)) ** 2;
          canvas += dir * m * SPEEDS[c.speed] * FAST * (dt / 1000);
        }
        if (chat) out.push({ type: 'scroll', target: 'chat', px: chat });
        if (canvas) out.push({ type: 'scroll', target: 'canvas', px: canvas });
      }
      return out;
    },
  };
}

/**
 * The D-pad's focus: the index in rects ({x, y, w, h}) to move to from `from` (-1: nothing focused yet) in dir
 * ('up' | 'down' | 'left' | 'right'). Up / down: the nearest below / above, favouring the same column. Left / right:
 * the nearest in the same row, else the previous / next one in reading order (lists, cards). At an edge: stays.
 */
export function nextFocus(rects, from, dir) {
  if (!rects.length) return -1;
  const cx = (r) => r.x + r.w / 2;
  const cy = (r) => r.y + r.h / 2;
  if (from < 0 || from >= rects.length) {
    const order = rects.map((r, i) => i).sort((a, b) => rects[a].y - rects[b].y || rects[a].x - rects[b].x);
    return dir === 'up' || dir === 'left' ? order.at(-1) : order[0];
  }
  const f = rects[from];
  let best = -1;
  let score = Infinity;
  rects.forEach((r, i) => {
    if (i === from) return;
    let primary;
    let secondary;
    if (dir === 'up' || dir === 'down') {
      primary = (cy(r) - cy(f)) * (dir === 'down' ? 1 : -1);
      secondary = Math.abs(cx(r) - cx(f));
      if (primary <= 2) return;
    } else {
      // Same row: the vertical extents overlap.
      if (r.y >= f.y + f.h || r.y + r.h <= f.y) return;
      primary = (cx(r) - cx(f)) * (dir === 'right' ? 1 : -1);
      secondary = Math.abs(cy(r) - cy(f));
      if (primary <= 2) return;
    }
    const s = primary + 2 * secondary;
    if (s < score) (score = s), (best = i);
  });
  if (best >= 0) return best;
  if (dir === 'left' || dir === 'right') {
    const order = rects.map((r, i) => i).sort((a, b) => rects[a].y - rects[b].y || rects[a].x - rects[b].x);
    const k = order.indexOf(from) + (dir === 'right' ? 1 : -1);
    return k >= 0 && k < order.length ? order[k] : from;
  }
  return from;
}
