// Kriya put a page on the canvas (canvas_show): when the Whiteboard comes to the front with it, and when there is only a
// notice. Runs without a page too (test/canvasfront.test.ts); universe.js gives it the screen.

/** So long after the last key somebody still counts as typing, if they are still in that line and it holds words. */
export const TYPING_MS = 15_000;
const LOOK_MS = 250;

/** Is somebody typing? `typed(el)`: a line of text, or the frame of an app, just took a key. */
export function typingWatch({ now = () => performance.now(), active = () => document.activeElement } = {}) {
  let at = -Infinity;
  let where = null;
  return {
    typed: (el) => ((at = now()), (where = el)),
    /** What they said since, or sent, ended it. */
    done: () => (at = -Infinity),
    /** Sent or emptied, or gone elsewhere: they have finished. */
    on: () => now() - at < TYPING_MS && !!where && active() === where && (typeof where.value !== 'string' || where.value.trim() !== ''),
  };
}

/**
 * page: { busy(): typing or recording, ready(): the apps are there, seen(): somebody can see this page,
 *         front(item): the Whiteboard with this page, notice(item, n): a note to tap }
 */
export function canvasFront(page) {
  let next = null; // the page that waits to come to the front: only the last one
  let note = null; // … and the notice that waits for somebody to see it
  let timer = null;
  function look() {
    clearTimeout(timer);
    timer = null;
    if (note && page.ready() && page.seen()) {
      const { item, n } = note;
      note = null;
      page.notice(item, n);
    }
    if (next && page.ready() && !page.busy()) {
      const item = next;
      next = null;
      page.front(item);
    }
    if (next || note) timer = setTimeout(look, LOOK_MS);
  }
  return {
    look,
    /** e: the server's `canvas` event. Its `shown` is there only when Kriya has just done it: never for old pages, or after a reload. */
    heard(e) {
      const find = (id) => e.items.find((i) => i.id === id);
      if (next && !find(next.id)) next = null; // closed or deleted meanwhile
      if (note && !find(note.item.id)) note = null;
      const item = e.shown && find(e.shown.id);
      if (!item) return;
      if (e.shown.front) {
        next = item;
        if (note?.item.id === item.id) note = null;
      } else if (next?.id !== item.id) note = { item, n: e.shown.n };
      look();
    },
    get waits() {
      return next?.id ?? null;
    },
  };
}
