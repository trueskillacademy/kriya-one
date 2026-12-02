// Key scrolling (item 85): in the agent panel's review mode or full screen, the panel's ↑ ↓ PageUp PageDown (a
// presenter clicker sends these) scroll inside the phone, through this view (web/phonekeys.js has the panel's side):
//   panel → view  {upa:'phone-keys', on, keys, hint}   routing on/off: the hint shows in the view's status line; `keys`
//                                                       are the ones this view may take itself when the focus is in it
//   panel → view  {upa:'phone-scroll', dir: 1 | -1, amount: 'line' | 'page' | 0..1}   one swipe
//   view → panel  {upa:'phone-keys:hello'}             loaded: the panel answers with the state
// A swipe is touch down / move… / up in 0..1 of the screen through api/input (the same path as "Take control": the
// user's phone through the phone link, the emulator through its mirror), centred on the main scrollable area and clear
// of the status and navigation bars: an arrow ~18% of the screen, a page key ~75% (about a screen; dir 1 = further
// down the page, so the finger swipes upward). The finger moves for ~180 ms and then rests ~80 ms before it lifts, so
// Android doesn't fling and the content moves by about the swipe. Events go one request at a time, in order, at their
// times (a slow link only makes the swipe slower, which scrolls the same); a few presses queue, a burst doesn't pile up.
// Messages count only from the parent window (the panel). In take control the keys go to the phone as keys (app.js).

export const TOP = 0.12; // clear of the status bar
export const BOTTOM = 0.88; // clear of the navigation bar
export const MID = 0.5;
export const LINE = 0.18; // an arrow
export const PAGE = 0.75; // a page key: about a screen
export const MOVE_MS = 180;
export const HOLD_MS = 80;
export const MOVES = 5;
export const MAX_QUEUE = 2; // presses waiting behind the running swipe
export const HINT = '↑↓ PgUp/PgDn scroll the phone';
export const KEY_SCROLL = { ArrowUp: [-1, 'line'], ArrowDown: [1, 'line'], PageUp: [-1, 'page'], PageDown: [1, 'page'] };

const r4 = (v) => Math.round(v * 10000) / 10000;
const validAmount = (a) => a === 'line' || a === 'page' || (typeof a === 'number' && a > 0 && a <= 1);

/** How far a swipe goes, in 0..1 of the screen's height. */
export function distance(amount) {
  if (amount === 'page') return PAGE;
  if (typeof amount === 'number' && amount > 0 && amount <= 1) return Math.min(amount, BOTTOM - TOP);
  return LINE;
}

/** The swipe as [{at: ms from its start, ev: input event}]. dir 1: content up (see further down), the finger goes up. */
export function swipeSteps(dir, amount) {
  const d = distance(amount);
  const y0 = MID + (dir > 0 ? 1 : -1) * (d / 2), y1 = MID - (dir > 0 ? 1 : -1) * (d / 2);
  const steps = [{ at: 0, ev: { t: 'touch', a: 'down', x: 0.5, y: r4(y0) } }];
  for (let i = 1; i <= MOVES; i++) {
    const k = i / MOVES;
    const e = k < 0.5 ? 2 * k * k : 1 - (2 * (1 - k) * (1 - k)); // ease in and out: a finger, not a robot
    steps.push({ at: Math.round(MOVE_MS * k), ev: { t: 'touch', a: 'move', x: 0.5, y: r4(y0 + (y1 - y0) * e) } });
  }
  steps.push({ at: MOVE_MS + HOLD_MS, ev: { t: 'touch', a: 'up', x: 0.5, y: r4(y1) } });
  return steps;
}

/** Runs swipes one after another: post(events) sends to the backend; now() / sleep(ms) are the clock (tests fake it). */
export function createSwiper({ post, now = () => performance.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const queue = [];
  let running = false;
  async function run() {
    running = true;
    while (queue.length) {
      const [dir, amount] = queue.shift();
      const t0 = now();
      for (const s of swipeSteps(dir, amount)) {
        const wait = t0 + s.at - now();
        if (wait > 0) await sleep(wait);
        try { await post([s.ev]); } catch {} // carry on: the up still goes, so no finger stays down
      }
    }
    running = false;
  }
  return {
    swipe(dir, amount) {
      if (queue.length >= MAX_QUEUE) return false;
      queue.push([dir > 0 ? 1 : -1, amount]);
      if (!running) void run();
      return true;
    },
    pending: () => queue.length + (running ? 1 : 0),
  };
}

/** A message from the panel: {kind: 'state', on, keys, hint} | {kind: 'scroll', dir, amount} | null. */
export function readMessage(e, parent) {
  const d = e?.data;
  if (!parent || e.source !== parent || !d || typeof d.upa !== 'string') return null;
  if (d.upa === 'phone-keys') {
    const reserve = typeof d.reserve === 'number' && Number.isFinite(d.reserve) ? Math.min(480, Math.max(0, Math.round(d.reserve))) : 0;
    return { kind: 'state', on: d.on === true, keys: Array.isArray(d.keys) ? d.keys.filter((k) => k in KEY_SCROLL) : [], hint: typeof d.hint === 'string' && d.hint ? d.hint.slice(0, 80) : HINT, reserve };
  }
  if (d.upa === 'phone-scroll' && (d.dir === 1 || d.dir === -1) && validAmount(d.amount)) return { kind: 'scroll', dir: d.dir, amount: d.amount };
  return null;
}

/** A key pressed inside this view: {dir, amount} while the panel routes keys here (st), not in take control (ctl). */
export function keySwipe(ev, st, ctl) {
  const k = KEY_SCROLL[ev.key];
  if (!k || !st?.on || ctl || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey || !st.keys?.includes(ev.key)) return null;
  return { dir: k[0], amount: k[1] };
}

/**
 * Wire it into the view: url() → the backend's api/input URL (with ?device for the user's phone), controlling() →
 * take control is on, where → the element the hint goes into (the status line), before → the one it goes before.
 */
export function initKeyScroll({ url, controlling, where, before = null }) {
  const parent = window.parent !== window ? window.parent : null;
  const sw = createSwiper({
    post: async (events) => {
      const r = await fetch(url(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    },
  });
  let st = { on: false, keys: [] };
  const hint = document.createElement('div');
  hint.className = 'kshint';
  hint.setAttribute('role', 'status');
  hint.hidden = true;
  where.insertBefore(hint, before);
  const go = (dir, amount) => {
    sw.swipe(dir, amount);
    hint.classList.remove('go');
    void hint.offsetWidth;
    hint.classList.add('go');
  };
  addEventListener('message', (e) => {
    const m = readMessage(e, parent);
    if (!m) return;
    if (m.kind === 'state') {
      st = m;
      hint.textContent = m.hint;
      hint.hidden = !m.on;
      document.body.classList.toggle('keyscroll', m.on);
      // Review mode's controls cover the top right: the header keeps that room free (app.css --panel-reserve).
      document.documentElement.style.setProperty('--panel-reserve', `${m.reserve}px`);
      document.body.classList.toggle('reserved', m.reserve > 0);
    } else if (st.on) go(m.dir, m.amount);
  });
  addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.target?.closest?.('input,select,textarea,[contenteditable]')) return;
    const r = keySwipe(e, st, controlling());
    if (!r) return;
    e.preventDefault();
    go(r.dir, r.amount);
  });
  parent?.postMessage({ upa: 'phone-keys:hello' }, '*');
  return { swipe: go, state: () => st };
}
