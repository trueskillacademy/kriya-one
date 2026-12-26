// Document and Presentation on their own, before the desk is there: `node scripts/office-try.mjs <folder>` opens this
// page on that folder (?app=document|presentation&file=…&readonly=0 to allow typing&theme=dark). It stands in for the
// desk: events, theme and files. No model runs here; the tests call the app's open / look / do themselves.
const q = new URLSearchParams(location.search);
const which = q.get('app') === 'presentation' ? 'presentation' : 'document';
const { mount } = await import(which === 'presentation' ? '../presentation/app.js' : './app.js');
const $ = (id) => document.getElementById(id);
const root = document.documentElement;
if (q.get('theme')) root.dataset.theme = q.get('theme');
$('appname').textContent = which === 'presentation' ? 'Presentation' : 'Document';
const say = (t, ms = 6000) => {
  $('say').textContent = t;
  clearTimeout(say.t);
  if (ms) say.t = setTimeout(() => ($('say').textContent = ''), ms);
};
const listeners = {};
const kept = new Map();
const api = async (what, p, body) => {
  const r = await fetch(`/try/files/${what}?${new URLSearchParams(p)}`, body ? { method: 'POST', body } : {});
  const meta = JSON.parse(decodeURIComponent(r.headers.get('x-universe-meta') ?? '%7B%7D'));
  if (!r.ok) throw Object.assign(new Error(meta.error ?? `the server said ${r.status}`), { code: meta.code });
  return { ...meta, bytes: await r.arrayBuffer() };
};
const files = {
  async read(path) {
    const k = kept.get(path);
    return k ? { path, name: path.slice(5), stamp: k.stamp, bytes: k.bytes.slice(0) } : api('read', { path });
  },
  async write({ path, bytes, stamp }) {
    const k = kept.get(path);
    if (!k) return api('write', { path, stamp }, bytes);
    Object.assign(k, { bytes: new Uint8Array(bytes).buffer, stamp: String(Number(k.stamp) + 1) });
    return { path, stamp: k.stamp };
  },
  async create({ name, bytes }) {
    if (!kept.size) return api('create', { name }, bytes);
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes])), download: name });
    a.click();
    return { path: `page:${name}`, name, stamp: '1' };
  },
  async first(path) {
    const k = kept.get(path);
    return k ? { path, name: path.slice(5), stamp: k.stamp, bytes: k.first.slice(0) } : api('first', { path });
  },
};
export const events = [];
const host = {
  app: { id: which, name: $('appname').textContent },
  readonly: q.get('readonly') !== '0',
  get theme() {
    return root.dataset.theme;
  },
  room: { left: 0, right: 0, bottom: Number(q.get('dock') ?? 0) },
  on: (type, f) => (listeners[type] ??= []).push(f),
  emit(type, data) {
    events.push({ type, data });
    if (events.length > 500) events.shift();
    if (type === 'title') $('file').textContent = data.name;
  },
  files,
  working: false,
};
root.style.setProperty('--dock', `${host.room.bottom}px`);
const app = await mount($('app'), host);
const steps = [];
globalThis.officeTry = { app, host, events, steps };
const guard = (f) => async () => {
  try {
    await f();
  } catch (e) {
    say(e.message, 0);
  }
};
await guard(() => app.open(q.get('file') ? { path: q.get('file') } : null))();
$('open').onclick = () => $('pick').click();
$('pick').onchange = guard(async () => {
  const f = $('pick').files[0];
  if (!f) return;
  const bytes = await f.arrayBuffer();
  kept.set(`page:${f.name}`, { bytes, first: bytes.slice(0), stamp: '1' });
  $('pick').value = '';
  await app.open({ path: `page:${f.name}` });
});
$('look').onclick = () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  $('look').setAttribute('aria-pressed', String(root.dataset.theme === 'dark'));
  for (const f of listeners.theme ?? []) f(root.dataset.theme);
};
$('undo').onclick = guard(async () => {
  let left = 0;
  while (steps.length) left += (await app.undo(steps.pop())).left;
  $('undo').disabled = true;
  say(left ? `Taken back. ${left} left as changed later.` : 'Taken back.');
});
root.dataset.ready = '1';
