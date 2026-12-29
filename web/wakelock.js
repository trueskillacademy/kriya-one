// Keep the screen awake while the panel is in use (0.4.11 MV1): the Screen Wake Lock API (navigator.wakeLock), so a
// phone doesn't lock in the middle of a voice conversation. What wants it is a set of reasons the voice code holds
// (a take being recorded, a take being sent, the assistant working on something asked here, a reply being spoken) and
// a "linger" after the last interaction (a tap, a key, the end of a reason): 1 minute in the panel, longer in
// voice-only mode. The setting (web/voiceprefs.js, Keep screen awake): 'off', 'voice' (the default: the reasons and the
// linger) or 'always' (while the panel is open and in front).
//
// The browser releases the lock by itself when the page is hidden (another app, the screen turned off); back in front,
// it is asked for again if still wanted. Not wanted any more: released at once. A browser without the API (Firefox
// before 126, an old Safari, http:// other than localhost) gets a no-op: nothing breaks, and Settings says so.
//
// WAKELOCK2: a request that is refused (battery saver), never answered, or whose lock the system takes back soon is made
// again while the lock is still wanted: after 2 s, then twice as long each time up to 2 minutes, 10 tries in a row at
// most. Back in front or a change of the setting starts the count again; a tap asks at once (once a second at most).
// Nothing is asked for while the page is hidden.
//
// Pure apart from its env, so test/wakelock.test.ts drives it with a fake navigator.wakeLock, document and timers.

/** @typedef {'off' | 'voice' | 'always'} KeepAwake */
export const KEEP_AWAKE = ['off', 'voice', 'always'];
export const LINGER_MS = 60_000;
const RETRY_MS = 2000;
const RETRY_MAX_MS = 120_000;
const TRIES = 10;
const TAP_MS = 1000; // between two requests that taps and keys make while it is refused
const ANSWER_MS = 10_000; // a request without an answer counts as refused after this
const KEPT_MS = 5000; // a lock that lived this long was a real one: the pauses start small again

/**
 * env: { nav, doc, secure, setTimer, clearTimer, now, mode: () => KeepAwake, lingerMs, onChange(state) }.
 * Returns { hold(reason), drop(reason), poke(ms?), sync(), state(), on(f), dispose(), supported }.
 */
export function createWakeLock(env = {}) {
  const nav = env.nav ?? (typeof navigator !== 'undefined' ? navigator : null);
  const doc = env.doc ?? (typeof document !== 'undefined' ? document : null);
  const secure = env.secure ?? globalThis.isSecureContext !== false;
  const setTimer = env.setTimer ?? ((f, ms) => setTimeout(f, ms));
  const clearTimer = env.clearTimer ?? ((t) => clearTimeout(t));
  const now = env.now ?? (() => Date.now());
  const mode = env.mode ?? (() => 'voice');
  const lingerMs = env.lingerMs ?? LINGER_MS;
  const supported = !!nav?.wakeLock && typeof nav.wakeLock.request === 'function';

  const reasons = new Set();
  const listeners = new Set();
  let until = 0; // linger: awake until this time (ms) with no reason held
  let timer = null;
  let sentinel = null; // the WakeLockSentinel while we hold it
  let since = 0; // when we got it
  let asking = null; // the request in flight: { timer }
  let retry = null; // the timer of the next try
  let fails = 0; // in a row
  let failedAt = -Infinity;
  let lastError = '';
  let requests = 0;
  let disposed = false;

  const visible = () => !doc || doc.visibilityState === 'visible';
  const lingering = () => now() < until;
  const wanted = () => {
    const m = mode();
    if (disposed || m === 'off' || !visible()) return false;
    return m === 'always' || reasons.size > 0 || lingering();
  };
  const active = () => !!sentinel && !sentinel.released;
  const state = () => ({ supported, secure, mode: mode(), wanted: wanted(), active: active(), refused: supported && wanted() && !active() && !!lastError, reasons: [...reasons], lingerUntil: until, lastError, requests });
  const changed = () => {
    const s = state();
    env.onChange?.(s);
    for (const f of [...listeners]) f(s);
  };

  function arm() {
    clearTimer(timer);
    timer = null;
    if (reasons.size || !lingering()) return;
    timer = setTimer(() => ((timer = null), sync()), Math.max(0, until - now()) + 5);
  }

  const noRetry = () => (clearTimer(retry), (retry = null));
  const noAsking = () => (clearTimer(asking?.timer), (asking = null));
  const letGo = (s) => void Promise.resolve().then(() => s.release?.()).catch(() => {});

  /** Refused, or lost too soon: once more after a pause, a longer one each time, and not for ever. */
  function failed(why) {
    lastError = why;
    failedAt = now();
    fails += 1;
    noRetry();
    if (wanted() && fails < TRIES) retry = setTimer(() => ((retry = null), wanted() && !active() && !asking && request()), Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (fails - 1)));
    changed();
  }

  function request() {
    noRetry();
    requests += 1;
    const mine = {};
    asking = mine;
    mine.timer = setTimer(() => asking === mine && ((asking = null), failed('NoAnswer')), ANSWER_MS);
    Promise.resolve()
      .then(() => nav.wakeLock.request('screen'))
      .then((s) => {
        const current = asking === mine;
        if (current) noAsking();
        // Not wanted any more by the time it came (a quick take, the page hidden), or a later request got one: let go.
        if (!wanted() || active()) return void (letGo(s), changed());
        if (s.released) return void (current && failed('Released'));
        noRetry();
        lastError = '';
        sentinel = s;
        since = now();
        s.addEventListener?.('release', () => {
          if (sentinel !== s) return;
          sentinel = null;
          if (now() - since >= KEPT_MS) fails = 0;
          // Released by the system while still wanted and in front (not by a hide: visibilitychange asks again).
          if (!wanted() || asking) return changed();
          if (fails) return failed('Released');
          fails = 1; // the first time at once, then with pauses
          request();
          changed();
        }, { once: true });
        changed();
      })
      .catch((e) => {
        if (asking !== mine) return; // given up on meanwhile
        noAsking();
        failed(e?.name || String(e?.message ?? e));
      });
  }

  /** fresh: a new start (back in front, the setting changed). tap: somebody is here, so it is worth another try now. */
  function update({ fresh = false, tap = false } = {}) {
    arm();
    if (fresh) (fails = 0), (failedAt = -Infinity), noRetry();
    if (!supported) return changed();
    if (wanted()) {
      const waits = retry !== null || fails >= TRIES;
      if (!active() && !asking && (!waits || (tap && now() - failedAt >= TAP_MS))) request();
      return changed();
    }
    noRetry();
    noAsking();
    if (sentinel) {
      const s = sentinel;
      sentinel = null;
      letGo(s);
    }
    changed();
  }
  /** The setting changed (or the start): what it means now. */
  const sync = () => update({ fresh: true });

  /** A reason to stay awake ('rec', 'sending', 'thinking', 'speaking', …) starts. */
  function hold(reason) {
    if (reasons.has(reason)) return;
    reasons.add(reason);
    update({ tap: true });
  }
  /** It ended: the screen stays awake for the linger after it. */
  function drop(reason) {
    if (!reasons.delete(reason)) return;
    until = Math.max(until, now() + lingerMs);
    update();
  }
  /** An interaction: awake for `ms` (the linger by default) from now. */
  function poke(ms = lingerMs) {
    const next = now() + ms;
    if (next <= until && (sentinel || !supported || mode() === 'off')) return;
    until = Math.max(until, next);
    update({ tap: true });
  }

  const onVisible = () => update({ fresh: true });
  doc?.addEventListener?.('visibilitychange', onVisible);

  function dispose() {
    disposed = true;
    clearTimer(timer);
    doc?.removeEventListener?.('visibilitychange', onVisible);
    update();
    listeners.clear();
  }

  /** f(state) at every change. Returns the way to stop it. */
  const on = (f) => (listeners.add(f), () => void listeners.delete(f));

  return { hold, drop, poke, sync, state, on, dispose, supported };
}

/** The three choices and what they mean, for the setting in both places (web/settings.js, web/one/cards/awake.js). */
export const AWAKE = [['off', 'Off'], ['voice', 'In use'], ['always', 'Always']];
export const AWAKE_HINT = 'In use (the default): while you talk, while Kriya works on what you asked here (10 minutes at most) or reads a reply aloud, and for a minute after your last touch (5 in voice-only mode). Always: as long as Kriya is open and in front. Kept in this browser.';

/** The lock's real state in one plain line, for the setting: { is, text }. s: state(), or what a page without a lock knows. */
export function wakeLine(s) {
  if (!s.supported) {
    return s.secure
      ? { is: 'unsupported', text: 'Not possible in this browser. Try Chrome, Edge, Safari or Firefox in a new version.' }
      : { is: 'insecure', text: 'Not possible here: the page is not on https. Open Kriya with its https address.' };
  }
  if (s.mode === 'off') return { is: 'off', text: 'Off: the screen sleeps as usual.' };
  if (s.active) return { is: 'awake', text: 'Now: the screen is kept awake.' };
  if (!s.wanted) return { is: 'idle', text: 'Now: not needed, so the screen may sleep.' };
  if (!s.refused) return { is: 'asking', text: 'Now: asking for it…' };
  return s.lastError === 'NotAllowedError'
    ? { is: 'refused', text: 'Now: refused by this device. The usual reason is the battery saver or a low battery. Kriya tries again for a while; a tap tries at once.' }
    : { is: 'refused', text: 'Now: this device does not keep it awake. Kriya tries again for a while; a tap tries at once.' };
}
