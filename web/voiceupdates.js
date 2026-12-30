// Background updates: what the assistant said on its own (a worker finished). The list of the ones that wait, playing and
// dismissing them, and auto-play (in focus, or always). Classic (web/app/updates.js) and the OS view
// (web/universe/kriya/updates.js) share this; each says when it may speak. Without a page or a voice of its own, so that
// test/voiceupdates.test.ts can run it.
import { isDesk } from './desk.js';

const store = (k, v) => {
  try {
    if (v === undefined) return localStorage.getItem(k);
    localStorage.setItem(k, v ? '1' : '0');
  } catch {}
  return null;
};

// "Read updates aloud when this window is in focus": on by default, remembered per browser, one choice for both views.
const ALOUD_KEY = 'upa.updatesAloud';
export let aloudOn = store(ALOUD_KEY) !== '0';
// "Auto-play spoken updates": the same, in focus or not, for as long as the panel is open and not paused (desk.pause),
// and after a take the ones it interrupted go on. On by default on the UPA Desk (its Electron shell allows autoplay),
// off elsewhere; remembered per browser.
const AUTO_KEY = 'upa.autoPlayUpdates';
export let autoOn = typeof window !== 'undefined' && isDesk();
const readAuto = () => {
  const v = store(AUTO_KEY);
  if (v !== null) autoOn = v === '1';
};
readAuto();
export const saveAloud = (on) => ((aloudOn = on), store(ALOUD_KEY, on));
export const saveAuto = (on) => ((autoOn = on), store(AUTO_KEY, on));
/** The other view of this browser may have changed them since. */
export function readChoices() {
  const v = store(ALOUD_KEY);
  if (v !== null) aloudOn = v !== '0';
  readAuto();
}

export const AUTO_IDLE_MS = 1500; // quiet this long (no recording, typing or audio) before auto-play starts
export const AUTO_RETRY_MS = 5000; // another device was reading updates: try again this often
const CLAIM_RENEW_MS = 10_000; // renew the claim on the updates being read this often (it lapses after 30 s)
const BUSY_MS = 500;

/**
 * Auto-play: while it is allowed, a new update is read aloud right away, and the ones waiting are read in order (a chime
 * before each), each acked as played (gone on every device, the phone's notifications too). Otherwise they wait in the
 * pill. A server claim keeps two focused panels from both reading the same one. Stale ones (older than 6 hours when
 * listed) only wait in the pill, as in the Android app.
 *
 * o: { api(path, body), client: this tab's name, get(), set(list): the list, changed(): draw it, fresh(list): new ones came,
 *   allowed(): auto-play may run now, busy or not, busy(): it has to wait (a number: look again after so many ms),
 *   goOn(): nobody talks, whenQuiet(), chime(), speak(text), hush(): stop the line of speak, blocked(): the browser would not
 *   play audio before a gesture, toast(text, ms),
 *   events: true: while busy it waits for poke(), without a timer; false: it looks again every half second }
 */
export function createUpdates(o) {
  let loading = null;
  let again = null; // null, or whether the next fetch announces
  let autoT = null;
  let running = false;
  let busyAt = 0; // when something last kept auto-play waiting
  let blocked = false; // the browser wouldn't play audio before a gesture: waiting for one
  let waits = false; // events: it was busy, and goes on when that is over
  let halted = false; // Stop was pressed

  const keep = (list) => list.filter((u) => u.kind !== 'handoff');
  // A burst of update events is one fetch in flight and at most one more after it, not one each.
  function load(announce) {
    if (loading) {
      again = (again ?? false) || announce;
      return loading;
    }
    return (loading = (async () => {
      try {
        const before = new Set(o.get().map((u) => u.id));
        // A browser hand-off's update is the phone's notification: here the live view's banner and the chat line show it
        // (web/browserhandoff.js, 0.4.10 W3), so no toast, pill or reading aloud for it. It ends by itself on hand-back.
        o.set(keep((await o.api('/api/voice/updates').catch(() => ({ updates: o.get() }))).updates));
        o.changed();
        const fresh = o.get().filter((u) => !before.has(u.id) && !u.stale);
        if (announce && fresh.length) {
          o.fresh?.(fresh);
          schedule();
        }
      } finally {
        loading = null;
      }
      if (again !== null) {
        const a = again;
        again = null;
        await load(a);
      }
    })());
  }

  function ack(played, ids = o.get().map((u) => u.id)) {
    o.set(o.get().filter((u) => !ids.includes(u.id)));
    o.changed(true);
    return o.api('/api/voice/updates/ack', { ids, played }).catch(() => {});
  }

  function schedule(ms = 0) {
    clearTimeout(autoT);
    autoT = setTimeout(auto, ms);
  }
  function cancel() {
    clearTimeout(autoT);
    autoT = null;
    waits = false;
  }

  async function auto() {
    autoT = null;
    if (running || blocked || !o.allowed() || !o.get().some((u) => !u.stale)) return;
    // Don't interrupt: wait until the user has stopped talking or typing and nothing has played for a moment.
    const busy = o.busy();
    if (busy) {
      busyAt = Date.now();
      if (!o.events) schedule(BUSY_MS);
      else if (typeof busy === 'number') schedule(busy);
      else waits = true;
      return;
    }
    const wait = busyAt + AUTO_IDLE_MS - Date.now();
    if (wait > 0) return schedule(wait);
    waits = false;
    await read(o.get().filter((u) => !u.stale).map((u) => u.id), () => o.goOn() && o.allowed(), true);
  }

  /** Reads these, oldest first. Barge-in: talking (or anything else that stops the audio) ends it; the rest stay pending. */
  async function read(ids, goOn, byItself) {
    running = true;
    halted = false;
    o.changed();
    let mine = [];
    let stopped = false;
    let renew = null;
    let result = 'done';
    const played = [];
    const may = () => !halted && goOn();
    /** Between two: somebody types, or an answer is on its way (only where poke() tells when that is over). */
    const later = () => {
      const busy = byItself && o.events && o.busy();
      if (typeof busy === 'number') schedule(busy);
      else if (busy) waits = true;
      return !!busy;
    };
    try {
      // One device at a time: while another panel or the phone reads updates, this one waits (busy) and tries again.
      const claim = await o.api('/api/voice/updates/claim', { ids, client: o.client, exclusive: true });
      mine = claim.ids ?? [];
      if (claim.busy) {
        result = 'busy';
        if (byItself) schedule(AUTO_RETRY_MS);
      }
      if (!mine.length) return result;
      // The claim lapses after 30 s unless renewed (a tab that dies mid-read lets the others go on): renew it while
      // these play.
      renew = setInterval(() => {
        const left = mine.filter((id) => !played.includes(id));
        if (left.length) o.api('/api/voice/updates/claim', { ids: left, client: o.client }).catch(() => {});
      }, CLAIM_RENEW_MS);
      for (const id of mine) {
        if (!o.get().some((x) => x.id === id)) continue; // dismissed or played elsewhere meanwhile
        if (!may()) {
          stopped = true;
          break;
        }
        await o.whenQuiet(); // a line that came in meanwhile (a reply, "Approval needed") ends before the chime
        if (!may() || later()) {
          stopped = true;
          break;
        }
        const u = o.get().find((x) => x.id === id);
        if (!u) continue;
        await o.chime();
        if (!may() || !(await o.speak(u.text))) {
          stopped = true;
          if (o.blocked()) waitForGesture();
          else if (autoOn && !halted) later(); // what he sent stopped it: it goes on after the answer
          break;
        }
        played.push(id);
        void ack(true, [id]);
      }
    } catch {
      stopped = true;
    } finally {
      clearInterval(renew);
      running = false;
      const left = mine.filter((id) => !played.includes(id));
      if (left.length) o.api('/api/voice/updates/claim', { ids: left, client: o.client, release: true }).catch(() => {});
      o.changed();
      // Updates that came in while these played are next.
      if (!stopped && mine.length) schedule();
    }
    return result;
  }

  // A browser that blocks audio until the user has interacted with the page (not the desk's shell): say so once, and
  // play the waiting updates on the first tap or key.
  function waitForGesture() {
    if (blocked) return;
    blocked = true;
    o.changed();
    o.toast('This browser plays audio only after a tap: tap or press a key to hear the updates', 6000);
    for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, gesture, true);
  }
  /** A press or a key (one in an app's frame is told from outside). */
  function gesture() {
    if (!blocked) return;
    for (const ev of ['pointerdown', 'keydown']) window.removeEventListener(ev, gesture, true);
    blocked = false;
    o.changed();
    schedule(AUTO_IDLE_MS);
  }

  return {
    load, ack, schedule, cancel, gesture,
    /** The whole list as the server's state has it. */
    take: (list) => (o.set(keep(list ?? [])), o.changed()),
    /** Something that keeps auto-play waiting is there now, or was until now. */
    busyNow: () => (busyAt = Date.now()),
    /** events: what it waited for may be over. */
    poke() {
      if (!waits || autoT || running) return;
      waits = false;
      busyAt = Date.now();
      schedule(AUTO_IDLE_MS);
    },
    /** After a take, in the auto-play mode: what it interrupted goes on after the turn. */
    goOn: () => autoOn && o.get().length && !autoT && !running && !halted && schedule(),
    /** Play: all that wait, one after the other. Resolves 'done', 'busy' (another device reads them) or 'none'. */
    async play() {
      if (running) return 'done';
      if (!o.get().length) return 'none';
      cancel();
      return read(o.get().map((u) => u.id), o.goOn, false);
    },
    /** Stop: the one being read and the rest stay, and nothing of them goes on by itself after a take. */
    stop() {
      cancel();
      if (!running) return;
      halted = true;
      o.hush?.();
    },
    get running() {
      return running;
    },
    get blocked() {
      return blocked;
    },
  };
}
