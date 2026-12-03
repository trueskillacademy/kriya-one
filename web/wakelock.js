// Keep the screen awake while the panel is in use (0.4.11 MV1): the Screen Wake Lock API (navigator.wakeLock), so a
// phone doesn't lock in the middle of a voice conversation. What wants it is a set of reasons the voice code holds
// (a take being recorded, a take being sent, the assistant thinking about something said, a reply being spoken) and
// a "linger" after the last interaction (a tap, a key, the end of a reason): 1 minute in the panel, longer in
// voice-only mode. The setting (web/voiceprefs.js, Settings → Voice → Keep screen awake): 'off', 'voice' (the default:
// the reasons and the linger) or 'always' (while the panel is open and in front).
//
// The browser releases the lock by itself when the page is hidden (another app, the screen turned off); back in front,
// it is asked for again if still wanted. Not wanted any more: released at once. A browser without the API (Firefox
// before 126, an old Safari, http:// other than localhost) gets a no-op: nothing breaks, and Settings says so.
// A failed request (battery saver, the page not visible) is noted (lastError) and tried again on the next change.
//
// Pure apart from its env, so test/wakelock.test.ts drives it with a fake navigator.wakeLock, document and timers.

/** @typedef {'off' | 'voice' | 'always'} KeepAwake */
export const KEEP_AWAKE = ['off', 'voice', 'always'];
export const LINGER_MS = 60_000;

/**
 * env: { nav, doc, setTimer, clearTimer, now, mode: () => KeepAwake, lingerMs, onChange(state) }.
 * Returns { hold(reason), drop(reason), poke(ms?), sync(), state(), dispose(), supported }.
 */
export function createWakeLock(env = {}) {
  const nav = env.nav ?? (typeof navigator !== 'undefined' ? navigator : null);
  const doc = env.doc ?? (typeof document !== 'undefined' ? document : null);
  const setTimer = env.setTimer ?? ((f, ms) => setTimeout(f, ms));
  const clearTimer = env.clearTimer ?? ((t) => clearTimeout(t));
  const now = env.now ?? (() => Date.now());
  const mode = env.mode ?? (() => 'voice');
  const lingerMs = env.lingerMs ?? LINGER_MS;
  const supported = !!nav?.wakeLock && typeof nav.wakeLock.request === 'function';

  const reasons = new Set();
  let until = 0; // linger: awake until this time (ms) with no reason held
  let timer = null;
  let sentinel = null; // the WakeLockSentinel while we hold it
  let asking = null; // the request in flight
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
  const state = () => ({ supported, mode: mode(), wanted: wanted(), active: !!sentinel && !sentinel.released, reasons: [...reasons], lingerUntil: until, lastError, requests });
  const changed = () => env.onChange?.(state());

  function arm() {
    clearTimer(timer);
    timer = null;
    if (reasons.size || !lingering()) return;
    timer = setTimer(() => ((timer = null), sync()), Math.max(0, until - now()) + 5);
  }

  function sync() {
    arm();
    if (!supported) return changed();
    if (wanted()) {
      if ((sentinel && !sentinel.released) || asking) return changed();
      requests += 1;
      asking = Promise.resolve()
        .then(() => nav.wakeLock.request('screen'))
        .then((s) => {
          asking = null;
          lastError = '';
          // Not wanted any more by the time it came (a quick take, the page hidden): let go at once.
          if (!wanted()) return void s.release?.().catch?.(() => {});
          sentinel = s;
          s.addEventListener?.('release', () => {
            if (sentinel !== s) return;
            sentinel = null;
            changed();
            // Released by the system while still wanted and in front (not by a hide: visibilitychange asks again).
            if (wanted()) sync();
          }, { once: true });
          changed();
        })
        .catch((e) => {
          asking = null;
          lastError = e?.name || String(e?.message ?? e);
          changed();
        });
      return changed();
    }
    if (sentinel) {
      const s = sentinel;
      sentinel = null;
      void Promise.resolve().then(() => s.release?.()).catch(() => {});
    }
    changed();
  }

  /** A reason to stay awake ('rec', 'sending', 'thinking', 'speaking', …) starts. */
  function hold(reason) {
    if (reasons.has(reason)) return;
    reasons.add(reason);
    sync();
  }
  /** It ended: the screen stays awake for the linger after it. */
  function drop(reason) {
    if (!reasons.delete(reason)) return;
    until = Math.max(until, now() + lingerMs);
    sync();
  }
  /** An interaction: awake for `ms` (the linger by default) from now. */
  function poke(ms = lingerMs) {
    const next = now() + ms;
    if (next <= until && (sentinel || !supported || mode() === 'off')) return;
    until = Math.max(until, next);
    sync();
  }

  const onVisible = () => sync();
  doc?.addEventListener?.('visibilitychange', onVisible);

  function dispose() {
    disposed = true;
    clearTimer(timer);
    doc?.removeEventListener?.('visibilitychange', onVisible);
    sync();
  }

  return { hold, drop, poke, sync, state, dispose, supported };
}
