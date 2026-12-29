// The page around a review copy (panels/livereview.js puts it into its window). It has a page of its own for one reason: its
// address carries `frame-src 'self'` (server/http.ts), so the copy in it can't lead itself to another site and take something
// along. The window reaches in here (same origin) and the copy can't: it runs in an origin of its own.
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-downloads';
const marks = document.getElementById('marks');
const frames = { now: null, before: null };
const loads = new Map(); // frame → how many pages it had: only its first is told anything
let onHeld = () => {};
let n = 0;

function ask(f, m, ms = 2500) {
  const id = `q${++n}`;
  return new Promise((ok) => {
    const end = (v) => (clearTimeout(t), removeEventListener('message', on), ok(v));
    const on = (e) => e.source === f.contentWindow && e.data?.id === id && end(e.data);
    const t = setTimeout(end, ms, null);
    addEventListener('message', on);
    f.contentWindow?.postMessage({ ...m, id }, '*');
  });
}
/** A frame with this page, unseen until it is there and stands as `how` says. */
async function make(url, title, how) {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', SANDBOX);
  f.allow = "microphone 'none'; camera 'none'; geolocation 'none'; display-capture 'none'";
  f.referrerPolicy = 'no-referrer';
  f.title = title;
  f.className = 'behind';
  f.src = url;
  const there = new Promise((ok) => {
    const t = setTimeout(ok, 15_000);
    f.addEventListener('load', () => (loads.set(f, (loads.get(f) ?? 0) + 1), clearTimeout(t), ok()));
  });
  document.body.append(f);
  await there;
  if (how?.state) f.contentWindow?.postMessage({ upa: 'state', itemId: null, state: how.state, from: 'agent' }, '*');
  if (how?.keep) {
    await new Promise((ok) => {
      const on = (e) => e.source === f.contentWindow && e.data?.upa === 'kept' && done();
      const done = () => (clearTimeout(t), removeEventListener('message', on), ok());
      const t = setTimeout(done, 2500);
      addEventListener('message', on);
      f.contentWindow?.postMessage({ upa: 'keep', keep: how.keep }, '*');
    });
  } else await new Promise((ok) => setTimeout(ok, 150));
  return f;
}
const drop = (f) => (loads.delete(f), f?.remove());

// What the pins ask the page (../pointlayer.js): handed on to the copy, and its answer back. Only questions about how it looks.
const ASKS = ['probe', 'locate', 'scroll', 'show', 'keep', 'back'];
addEventListener('message', (e) => {
  const d = e.data;
  const copy = frames.now?.contentWindow;
  if (typeof d?.id !== 'string' || !copy) return;
  if (e.source === parent && e.origin === location.origin && ASKS.includes(d.upa)) copy.postMessage(d, '*');
  else if (e.source === copy && ASKS.some((a) => d.upa === `${a}:result`)) parent.postMessage(d, location.origin);
});
addEventListener('message', (e) => {
  if (e.data?.upa === 'held' && typeof e.data.what === 'string' && Object.values(frames).some((f) => f?.contentWindow === e.source)) onHeld(e.data.what.slice(0, 80), e.source === frames.now?.contentWindow);
  // Another page of the app asked to be loaded again with its place (web/bridge.js): done as after a change.
  else if (e.data?.upa === 'reload' && e.data.keep && e.source === frames.now?.contentWindow) window.stage.again?.();
});
window.stage = {
  again: null, // set by the window: load the copy once more
  set held(f) {
    onHeld = f;
  },
  /** The copy as it is now, in place of what is shown; → how many places look different. */
  async now(url, title) {
    const was = frames.now;
    const how = was && (await ask(was, { upa: 'lr:how' }));
    const at = how && typeof how.at === 'string' && how.at.startsWith(new URL(url, location.href).pathname.replace(/^\/_c\/[\w-]+/, '')) ? how.at : '';
    const next = await make(at ? url.replace(/^(\/_c\/[\w-]+).*/, `$1${at.replaceAll('\\', '')}`) : url, title, how);
    const had = document.activeElement === was;
    if (frames.now !== was) return drop(next), 0;
    frames.now = next;
    next.className = '';
    drop(was);
    if (had) next.focus({ preventScroll: true });
    if (!how?.looks) return 0;
    const d = await ask(next, { upa: 'lr:diff', looks: how.looks });
    marks.replaceChildren(...(d?.rects ?? []).map((r) => {
      const i = document.createElement('i');
      Object.assign(i.style, { left: `${r.x - 3}px`, top: `${r.y - 3}px`, width: `${r.w + 2}px`, height: `${r.h + 2}px` });
      return i;
    }));
    setTimeout(() => marks.replaceChildren(), 2600);
    return d?.rects?.length ?? 0;
  },
  /** The app as it was, over the copy, on the same screen. */
  async before(on, url, title) {
    if (!on) return void (frames.before && (frames.before.className = 'behind', frames.now && (frames.now.className = '')));
    const how = frames.now && (await ask(frames.now, { upa: 'lr:how' }, 800));
    if (!frames.before) {
      const f = await make(url, title, how);
      frames.before = f;
    } else if (how) {
      frames.before.contentWindow?.postMessage({ upa: 'state', itemId: null, state: how.state, from: 'agent' }, '*');
      frames.before.contentWindow?.postMessage({ upa: 'keep', keep: how.keep }, '*');
    }
    frames.before.className = '';
    if (frames.now) frames.now.className = 'behind';
  },
  get hasBefore() {
    return !!frames.before;
  },
  focus: () => frames.now?.focus(),
  close() {
    for (const f of Object.values(frames)) drop(f);
    frames.now = frames.before = null;
  },
};
document.documentElement.dataset.ready = '1';
