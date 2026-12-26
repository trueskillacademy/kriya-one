// A small stand-in for the OS view's desk (CONTRACT.md: "build against them with a small stub until the join"), for the
// panels' browser tests (test/os-panels-browser.test.ts). The test serves it in place of /ui/universe/universe.js, so
// it runs in the real /universe page with its sign-in, panel token and canvas origin. #panel=files&phone=1&path=…&tab=…
import { panelFetch } from '/ui/panelauth.js';

const q = new URLSearchParams(location.hash.slice(1));
for (const l of document.querySelectorAll('link[rel="stylesheet"]')) if (/universe\.css|companion\.css/.test(l.href)) l.remove();
document.body.className = '';
document.body.replaceChildren();
const area = document.createElement('main');
area.id = 'os-area';
Object.assign(area.style, { position: 'fixed', inset: '0', overflow: 'hidden' });
document.body.append(area);
document.documentElement.style.setProperty('--dock', '0px');

const subs = new Map();
const calls = [];
const toasts = [];
const fire = (type, v) => (subs.get(type) ?? []).forEach((f) => f(v));
const desk = {
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  phone: q.get('phone') === '1',
  room: { left: 0, right: 0, bottom: 0, over: null },
  on(type, f) {
    (subs.get(type) ?? subs.set(type, []).get(type)).push(f);
    return () => subs.set(type, subs.get(type).filter((x) => x !== f));
  },
  apps: () => [],
  openApp: (id, o) => calls.push(['openApp', id, o ?? {}]),
  closeApp: (id) => calls.push(['closeApp', id]),
  showDesktop: () => calls.push(['showDesktop']),
  front: () => null,
  say: (t) => calls.push(['say', t]),
  toast: (t) => toasts.push(t),
  menu: () => {},
  dialog: () => () => {},
  title: (t) => calls.push(['title', t]),
  async api(path, opts = {}) {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const r = await panelFetch(path, { method: opts.method ?? (body ? 'POST' : 'GET'), cache: 'no-store', headers: body ? { 'content-type': 'application/json' } : {}, body });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw { error: j.error || `HTTP ${r.status}`, code: j.code || 'failed', status: r.status };
    return j;
  },
};
const opts = { path: q.get('path') || undefined, tab: q.get('tab') || undefined };
const m = await import(`/ui/universe/panels/${q.get('panel')}.js`);
const inst = await m.mount(area, desk, opts);
inst.shown?.(true);
window.__os = {
  desk, calls, toasts, inst,
  setPhone(on) {
    desk.phone = on;
    fire('phone', on);
  },
  setTheme(t) {
    desk.theme = t;
    document.documentElement.dataset.theme = t;
    fire('theme', t);
  },
};
document.documentElement.dataset.osReady = '1';
