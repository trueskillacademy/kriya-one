// Point and comment in any app window of the OS view: the button in its title bar turns it on (pointlayer.js has the pins and
// the comment boxes), "Send all" sends every comment to Kriya as one message: the same screenshot and message on the server
// as Point & say (server/review.ts, osreview.ts; canvas.ts for a page on the Whiteboard).
//
//   makePointNotes(desk, page) → { toggle(id), has(id), any(), leave(id) → may it go?, drop(id), stand() }
//   page: { win(id): its window's record, name(id), visible(id), busy(id), front(): id, free(id): its review has ended }
import { pointWindow, styles } from './pointlayer.js';

const SHOTS = 4; // server/osreview.ts MAX_SHOTS
const many = (n) => `${n} comment${n === 1 ? '' : 's'}`;

export function makePointNotes(desk, page) {
  const on = new Map(); // window id → its review
  styles();

  // What the button in the title bar offers. `live`: what the server says about a Live review of this app (live/index.js offer).
  const WAYS = [
    { id: 'notes', name: () => 'Send notes', note: () => 'Tap places, comment, and send it all to Kriya at once.', start: notes },
    { id: 'live', name: (live) => (live?.review ? 'Continue Live review' : 'Live review'), note: (live) => (live?.ok || live?.review ? 'Change a copy while you talk, and see it at once.' : live?.why ?? 'Kriya didn’t answer. Try again.'), off: (live) => !live?.ok && !live?.review, start: (id) => void desk.liveReview.open(appOf(id)) },
  ];
  /** The app in a window, as Live review names it: on the Whiteboard it is the page in front. */
  const appOf = (id) => {
    const c = page.win(id)?.panel?.point?.()?.canvas;
    return c ? { item: c.id } : id;
  };
  async function ask(id) {
    const w = page.win(id);
    const live = await desk.liveReview.offer(appOf(id)).catch(() => null);
    if (page.win(id) !== w || !page.visible(id) || on.has(id)) return;
    const r = w.el.querySelector('[data-win="point"]').getBoundingClientRect();
    desk.menu(r.left, r.bottom + 6, [...WAYS.map((x) => ({ label: x.name(live), note: x.note(live), icon: x.id === 'live' ? 'eye' : 'crosshair', off: x.off?.(live), run: () => x.start(id) })), ...(live?.back ? [null, { label: 'Go back to the old version', icon: 'rotate-ccw', run: () => desk.liveReview.back(appOf(id), live.back.data) }] : [])]);
  }
  function notes(id) {
    if (page.busy(id)) return void desk.toast(`Kriya is working in ${page.name(id)}. Point and comment when it is done, or stop the work first.`);
    if (!on.has(id) && page.visible(id)) on.set(id, sendNotes(id));
  }

  /** Comments first, then all of them to Kriya as one message. → what pointWindow gives */
  function sendNotes(id) {
    const w = page.win(id);
    const name = page.name(id);
    let sent = null; // tried again with the same comments it is the same message
    return pointWindow(desk, {
      w, id, name,
      visible: () => page.visible(id),
      send: {
        label: (n) => `Send all (${n})`,
        doing: 'Sending…',
        async run(places, tools) {
          const words = JSON.stringify(places().map((p) => [p.key, p.note]));
          if (sent?.words !== words) sent = { words, id: crypto.randomUUID() };
          const n = places().length;
          await (tools.spot?.canvas ? sendPage(places, tools) : sendApp(id, w, sent.id, places, tools));
          desk.toast(`Sent to Kriya: ${many(n)} on ${name}.`);
        },
      },
      onEnd: () => (on.delete(id), page.free(id)),
    });
  }

  const told = ({ key, ref, seen, ...p }) => p;
  /** A page on the Whiteboard: today's review of a canvas item, with its id and version. */
  async function sendPage(places, { spot, readable, ask, follow, view }) {
    await follow();
    const snap = readable() ? await ask('snapshot') : null;
    const pins = places().map(told);
    await desk.api(`/api/canvas/${spot.canvas.id}/review`, { body: { version: spot.canvas.version, pins, viewport: view(snap?.viewport), snapshot: snap?.html ? { html: snap.html, path: snap.path } : null, elements: pins.some((p) => p.el) } });
  }
  /** Any other app: a picture for each part of it that has pins, then the app is put back as it was. */
  async function sendApp(app, w, id, places, { spot, readable, ask, follow, view }) {
    const out = new Map(); // key → its pin as it is sent
    const shots = [];
    let vp = null;
    if (readable()) {
      await ask('keep');
      try {
        await follow();
        for (let left = places(); left.length && shots.length < SHOTS;) {
          let now = left.filter((p) => p.seen);
          if (!now.length) {
            await ask('show', { key: left[0].key, path: left[0].el?.path ?? '', ref: left[0].ref });
            await follow();
            left = places().filter((p) => !out.has(p.key));
            now = left.filter((p) => p.seen);
          }
          if (!now.length) (now = [left[0]]), out.set(left[0].key, { ...told(left[0]), hidden: true });
          else {
            const snap = await ask('snapshot');
            if (!snap?.html) break;
            vp ??= snap.viewport;
            shots.push({ html: snap.html, path: snap.path, viewport: snap.viewport });
            for (const p of now) out.set(p.key, { ...told(p), shot: shots.length });
          }
          left = places().filter((p) => !out.has(p.key));
        }
      } finally {
        await ask('back');
        await follow();
      }
    }
    const pins = places().map((p) => out.get(p.key) ?? { ...told(p), ...(p.seen ? {} : { hidden: true }) });
    await desk.api('/api/os/review', { body: { id, app, file: w.path ?? null, title: w.file || null, item: spot?.item ?? null, pins, viewport: view(vp), shots, elements: pins.some((p) => p.el) } });
  }

  function toggle(id) {
    if (on.has(id)) return void on.get(id).leave();
    const w = page.win(id);
    void Promise.resolve(w.ready).then(() => {
      if (on.has(id) || page.win(id) !== w || !page.visible(id)) return;
      if (w.panel?.tap?.()) return; // a review copy: its window takes the taps itself (panels/livereview.js)
      void ask(id);
    }, () => {});
  }

  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const r = on.get(page.front());
    if (!r || document.querySelector('dialog[open], .os-menu')) return;
    const a = document.activeElement;
    if (a && a !== document.body && !r.el.contains(a)) return; // in Kriya's window, say: it means something there
    e.preventDefault();
    r.back();
  });

  return {
    toggle,
    has: (id) => on.has(id),
    /** One is on, in a window that is on the screen. */
    any: () => [...on.keys()].some((id) => page.visible(id)),
    leave: async (id) => (on.has(id) ? on.get(id).leave() : true),
    drop: (id) => on.get(id)?.end(),
    stand: () => on.forEach((r) => r.stand()),
  };
}
