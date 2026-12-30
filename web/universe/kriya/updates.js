// What Kriya said by herself (a worker finished …), in the OS view: the pill with how many wait, Play, Stop and Dismiss, and
// reading them aloud when nobody talks. The list and the reading are Classic's (web/voiceupdates.js); here is when Kriya's
// window may speak. Nothing runs while none wait, and none is asked for: the page's one event stream (feed.js) brings them.
import { chime } from '/ui/cue.js';
import { h } from '/ui/app/dom.js';
import { api, ORIGIN } from '/ui/app/api.js';
import { hushListening, isSpeaking, onSpeaking, onVoice, queuedCount, speak, speakBlocked, stopLine, voice, whenQuiet } from '/ui/voice.js';
import { aloudOn, autoOn, createUpdates, readChoices, saveAloud, saveAuto } from '/ui/voiceupdates.js';
import { drawPill } from '/ui/voiceupdatespill.js';

const TAG = 'updates';

/** L, feed: talk.js. working(): Kriya works on what the person asked. typing(el): is it a line of text? paint(): draw the window. */
export function osUpdates({ desk, L, feed, working, typing, paint }) {
  let list = [];
  let missed = false; // they would have been read, but the window was not in focus
  const inFocus = () => document.visibilityState === 'visible' && document.hasFocus();
  function allowed() {
    readChoices(); // Classic may have changed them
    if (!L.aloud || L.closing || L.paused || navigator.onLine === false) return false;
    if (autoOn || (aloudOn && inFocus())) return true;
    missed ||= aloudOn;
    return false;
  }
  const talking = () => voice.state !== 'idle' || L.take || L.gotIt;
  /** A line of this page with something in it. */
  function composing() {
    const el = document.activeElement;
    return !!el && el.tagName !== 'IFRAME' && typing(el) && !!String(el.value ?? el.textContent ?? '').trim();
  }
  function busy() {
    if (talking() || isSpeaking() || queuedCount() || L.sending || working() || L.app || L.hold || L.away || composing() || desk.commenting?.()) return true;
    return desk.typing?.() ? 1000 : false; // in an app's own page: nothing tells when that is over
  }
  const U = createUpdates({
    api, client: ORIGIN, events: true,
    get: () => list,
    set: (l) => (list = l),
    changed: paint,
    allowed, busy,
    goOn: () => !talking(),
    whenQuiet,
    // Hands-free does not hear it either.
    async chime() {
      const was = hushListening(true); // another window speaks: it stays so
      try {
        await chime();
      } finally {
        if (!was) hushListening(false);
      }
    },
    speak: (text) => speak(text, undefined, TAG),
    hush: () => stopLine(TAG),
    blocked: speakBlocked,
    toast: (t) => desk.toast(t),
  });

  async function play() {
    if (talking()) return desk.toast('Finish what you are saying first, then press Play.');
    if ((await U.play()) === 'busy') desk.toast('Another window or device is reading them now.');
  }
  /** Gone everywhere, and quiet: also the one being read. */
  function dismiss() {
    void U.ack(false);
    U.stop();
  }
  const toggle = () => (U.running ? U.stop() : list.length ? void play() : desk.toast('No updates waiting'));

  // ---- when they may be read again
  let had = false;
  function focusSeen() {
    const now = inFocus();
    if (now && list.length && (!had || missed)) (missed = false), U.schedule();
    had = now;
  }
  const offs = [
    feed.on((what, e) => {
      if (what === 'updates') void U.load(!e.cleared);
      if (what === 'all') U.take(feed.updates), list.length && U.schedule();
    }),
    onVoice((v) => (v.state !== 'idle' ? U.busyNow() : U.goOn())),
    onSpeaking((on) => on || U.busyNow()),
    desk.on('touched', (how) => (how === 'press' && U.gesture(), focusSeen())), // in an app's frame
  ];
  const on = (target, types, f) => {
    for (const t of types) target.addEventListener(t, f, { passive: true });
    offs.push(() => types.forEach((t) => target.removeEventListener(t, f)));
  };
  const soon = () => setTimeout(focusSeen, 0);
  on(window, ['focus', 'blur', 'online'], soon);
  // Back in the window while an app's frame has the keyboard: this page hears of it by the pointer.
  on(document, ['visibilitychange', 'pointerover'], focusSeen);
  const look = () => list.length && (busy() ? U.busyNow() : U.poke());
  on(document, ['input', 'focusout'], () => setTimeout(look, 0));
  offs.push(desk.on('front', look)); // an app with comments on it was put away

  return {
    toggle,
    /** Something about the talking changed. */
    look,
    stop: U.stop,
    schedule: () => U.schedule(),
    get count() {
      return list.length;
    },
    get running() {
      return U.running;
    },
    choices: () => (readChoices(), { aloud: aloudOn, auto: autoOn }),
    setAloud: (v) => (saveAloud(v), v && U.schedule(), paint()),
    setAuto: (v) => (saveAuto(v), v && U.schedule(), paint()),
    /** A pill for one place: { el, draw(brief) }. */
    pill() {
      const el = h('span', { class: 'k-upd', role: 'status', hidden: true });
      const draw = (brief = false) => {
        el.toggleAttribute('data-brief', brief);
        el.toggleAttribute('data-reads', U.running);
        drawPill(el, list, { play, stop: U.stop, dismiss, running: U.running, brief, hint: U.blocked ? 'Tap or press a key to hear them' : '' });
      };
      return { el, draw };
    },
    close() {
      U.cancel();
      U.stop();
      offs.forEach((f) => f?.());
    },
  };
}
