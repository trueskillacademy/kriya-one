// The inside of an app's frame: loads the app's module, gives it its `host`, and passes the desk's calls on to it, one
// at a time (stop may come in between). The desk's page (universe.js) hands over one end of a channel; this page takes
// nothing from anywhere else and can reach nothing else. The contract with an app: docs/UNIVERSE.md.
const root = document.documentElement;
const first = await new Promise((ok) => {
  addEventListener('message', function on(e) {
    if (e.source !== parent || e.data?.universe !== 'init' || !e.ports[0]) return;
    removeEventListener('message', on);
    ok({ ...e.data, port: e.ports[0] });
  });
  parent.postMessage({ universe: 'hello' }, '*');
});
const { port } = first;
const base = new URL('../../', import.meta.url); // /_c/<token>/
for (const href of first.styles) {
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = new URL(href.replace(/^\//, ''), base).href;
  document.head.prepend(l);
  await new Promise((r) => (l.onload = l.onerror = r)); // the app measures itself with the right type
}

const listeners = new Map();
const tell = (type, data) => listeners.get(type)?.forEach((f) => f(data));
const files = new Map();
let lookOnly = false; // the open file is in a folder linked as Look only: it is not changed, not even on the screen
let n = 0;
const file = (op, args, transfer = []) => new Promise((ok, no) => {
  const id = ++n;
  files.set(id, { ok, no });
  port.postMessage({ t: 'files', id, op, args }, transfer);
});
const host = {
  app: first.app,
  theme: '',
  room: null,
  readonly: first.readonly === true, // view only for the person: Kriya changes the file
  working: false,
  emit: (type, data) => port.postMessage({ t: 'event', type: String(type), data }),
  on: (type, f) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(f);
    return () => listeners.get(type).delete(f);
  },
  files: {
    read: (path) => file('read', { path }).then((r) => ((lookOnly = r.lookOnly === true), r)),
    write: ({ path, bytes, stamp }) => file('write', { path, bytes, stamp }),
    create: ({ name, bytes }) => file('create', { name, bytes }).then((r) => (name.endsWith('.pdf') || (lookOnly = false), r)),
    first: (path) => file('first', { path }),
  },
};
function look({ theme, contrast, room }) {
  if (theme) {
    root.dataset.theme = host.theme = theme;
    if (contrast) root.dataset.contrast = contrast;
    else delete root.dataset.contrast;
    tell('theme', theme);
  }
  if (room) {
    host.room = room;
    root.style.setProperty('--room-l', `${room.left}px`);
    root.style.setProperty('--room-r', `${room.right}px`);
    root.style.setProperty('--dock', `${room.bottom}px`);
    root.style.setProperty('--room', `${room.beside ?? 0}px`);
    tell('room', room);
  }
}
look(first);

let app = null;
let chain = Promise.resolve();
const METHODS = new Set(['open', 'look', 'do', 'undo', 'redo', 'save', 'exportPdf', 'close']);
async function run(m) {
  if (m.method === 'stop') return (await app.stop?.()) ?? { rolledBack: false };
  if (!METHODS.has(m.method) || typeof app[m.method] !== 'function') throw new Error(`This app has no “${m.method}”.`);
  if (m.method === 'do' && lookOnly && !m.args?.commands?.every((c) => c?.op === 'show')) throw new Error('This file is in a folder linked as Look only, so nothing was changed. Offer to make a copy in another folder and change that.');
  const r = await app[m.method](m.args);
  return m.method === 'open' ? { ...r, guide: app.guide } : r ?? {};
}
port.onmessage = ({ data: m }) => {
  if (m.t === 'look') return look(m);
  if (m.t === 'shown') return tell('shown', { on: m.on });
  if (m.t === 'place') return tell('place'); // "Show me": to what Kriya changed last
  if (m.t === 'working') return void ((host.working = m.on), tell('working', { on: m.on }));
  if (m.t === 'focus') return document.hasFocus() ? takeFocus() : void (wanted = true);
  if (m.t === 'file') {
    const f = files.get(m.id);
    files.delete(m.id);
    return m.ok ? f?.ok(m.result) : f?.no(Object.assign(new Error(m.error?.message ?? 'That did not work.'), { code: m.error?.code }));
  }
  if (m.t === 'changed') return void (chain = chain.then(() => app?.changed?.(m)).catch((e) => console.warn('the changed file was not loaded', e))); // another program wrote the open file
  if (m.t === 'point') return void point(m);
  if (m.t !== 'call') return;
  const go = () => run(m).then(
    (result) => port.postMessage({ t: 'answer', id: m.id, ok: true, result: JSON.parse(JSON.stringify(result ?? {})) }),
    (e) => port.postMessage({ t: 'answer', id: m.id, ok: false, error: { message: String(e?.message ?? e), code: typeof e?.code === 'string' ? e.code : undefined } }),
  );
  if (m.method === 'stop') void go();
  else chain = chain.then(go);
};
// The person points at places in the app and leaves comments (pointnotes.js): what is there, where it is now, how it looks.
let pointer = null;
async function point({ id, op, body }) {
  try {
    pointer ??= (await import('../pointpage.js')).pointPage({ app: () => app?.point ?? null });
    port.postMessage({ t: 'pointed', id, result: JSON.parse(JSON.stringify(await pointer(op, body))) });
  } catch (e) {
    console.warn('point:', e);
    port.postMessage({ t: 'pointed', id, result: null });
  }
}
// The desk gives this frame the keyboard and says so; the two may arrive in either order. The frame never takes the keyboard
// itself: the person may have gone on to Kriya's line meanwhile, and what they type belongs there.
let wanted = false;
function takeFocus() {
  wanted = false;
  // Only looked at: the keyboard is in the app, on none of its buttons.
  if (host.readonly && !document.querySelector('[data-first]')) return void Object.assign(document.getElementById('app'), { tabIndex: -1, style: 'outline: none' }).focus({ preventScroll: true });
  (document.querySelector('[data-first]') ?? document.querySelector('button, input, [tabindex="0"], [contenteditable]'))?.focus({ preventScroll: true });
}
addEventListener('focus', () => (port.postMessage({ t: 'focused' }), wanted && takeFocus()));
addEventListener('blur', () => (wanted = false));
// The desk's keys work from inside an app too.
addEventListener('keydown', (e) => {
  if (!e.ctrlKey || !e.altKey || e.metaKey || !['KeyH', 'KeyJ', 'KeyK'].includes(e.code)) return;
  e.preventDefault();
  if (!e.repeat) port.postMessage({ t: 'key', code: e.code, shift: e.shiftKey });
  if (e.code === 'KeyK') held = true;
}, true);
// Ctrl+Alt+K is held to talk: letting go of any of the three, or leaving the app, ends it.
let held = false;
const letGo = () => held && ((held = false), port.postMessage({ t: 'key', code: 'KeyK', up: true }));
addEventListener('keyup', (e) => ['KeyK', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight'].includes(e.code) && letGo(), true);
addEventListener('blur', letGo);
// Nothing is typed into an app that is only looked at: Space is held to talk there too, as beside it. Not in a line of text, and
// not on a button someone walked to with the keyboard.
let walks = false;
let space = false;
if (host.readonly) {
  const spaceUp = () => space && ((space = false), port.postMessage({ t: 'key', code: 'Space', up: true }));
  addEventListener('pointerdown', () => (walks = false), true);
  addEventListener('keydown', (e) => {
    if (e.key === 'Tab') walks = true;
    if (e.code !== 'Space' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const at = e.composedPath()[0];
    if (at instanceof Element && (at.matches('input:not([readonly]), textarea:not([readonly]), select, [contenteditable="true"]') || (walks && at.matches('button, a, summary, [role="tab"]')))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat && !space) (space = true), port.postMessage({ t: 'key', code: 'Space' });
  }, true);
  addEventListener('keyup', (e) => e.code === 'Space' && spaceUp(), true);
  addEventListener('blur', spaceUp);
}
// Somebody types in this app: what would come to the front waits for them (canvasfront.js).
let typedAt = 0;
addEventListener('input', () => Date.now() - typedAt > 500 && ((typedAt = Date.now()), port.postMessage({ t: 'typing' })), true);
addEventListener('pointerdown', () => ((wanted = false), port.postMessage({ t: 'pressed' })), true);
setInterval(() => void fetch('frame.css', { method: 'HEAD' }).catch(() => {}), 10 * 60_000); // keeps this page's token

try {
  const mod = await import(new URL(`apps/${first.app.id}/${first.module}`, import.meta.url));
  app = await mod.mount(document.getElementById('app'), host);
  port.postMessage({ t: 'ready', redo: typeof app.redo === 'function' });
} catch (e) {
  console.error(e);
  port.postMessage({ t: 'failed', message: String(e?.message ?? e) });
}
