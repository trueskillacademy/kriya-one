// The `desk` of CONTRACT.md, as small as it can be: icons, menu, dialog, toast, api. What it was asked is in `calls`.
import { iconSrc } from '/ui/universe/icons.js';
import { openIcon, openNewApp, watchNewApps } from '/ui/universe/newapp/newapp.js';
const $ = (s) => document.querySelector(s);
const icons = new Map();
const calls = (window.calls = []);
const q = new URLSearchParams(location.search);
document.documentElement.dataset.theme = q.get('theme') ?? 'light';
let front = null;
const draw = (i) => {
  let b = document.getElementById(i.id);
  if (!b) $('#icons').append((b = Object.assign(document.createElement('button'), { id: i.id, className: 'ico' })));
  b.toggleAttribute('data-building', i.building !== undefined);
  b.dataset.state = i.state;
  b.replaceChildren(Object.assign(new Image(), { src: iconSrc(i.icon), alt: '' }), ...(i.building !== undefined ? [Object.assign(document.createElement('progress'), { max: 1, value: i.building })] : []), i.name, Object.assign(document.createElement('small'), { textContent: i.note ?? '' }));
  b.onclick = () => openIcon(desk, i.id);
};
const desk = (window.desk = {
  theme: q.get('theme') ?? 'light', phone: innerWidth <= 700, on: () => () => {}, apps: () => [],
  front: () => front, showDesktop: () => void (calls.push(['showDesktop']), (front = null)),
  openApp: (id, o) => void (calls.push(['openApp', id, o]), (front = { id, name: id })), closeApp() {},
  addIcon: (i) => (icons.set(i.id, i), draw(i)), updateIcon: (id, p) => (icons.set(id, { ...icons.get(id), ...p }), draw(icons.get(id))), removeIcon: (id) => (icons.delete(id), document.getElementById(id)?.remove()),
  say: (t) => calls.push(['say', t]),
  toast(t, o) { calls.push(['toast', t]); $('#toast').replaceChildren(t); if (o?.action) $('#toast').append(Object.assign(document.createElement('button'), { textContent: o.action.label, onclick: () => ($('#toast').replaceChildren(), o.action.run()) })); },
  dialog(el, { title }) {
    const d = document.createElement('dialog');
    const h = document.createElement('header');
    h.append(Object.assign(document.createElement('h2'), { textContent: title }), Object.assign(document.createElement('button'), { textContent: '×', ariaLabel: 'Close', onclick: () => d.close() }));
    d.append(h, el);
    d.onclose = () => d.remove();
    document.body.append(d);
    d.showModal();
    return () => d.close();
  },
  async api(p, o = {}) {
    const r = await fetch(p, { headers: { 'x-upa-panel': 'the-page' }, method: o.method, body: o.body && JSON.stringify(o.body) });
    const j = await r.json();
    if (!r.ok) throw j;
    return j;
  },
});
window.setFront = (f) => (front = f);
const menu = (x, y) => {
  $('#menu')?.remove();
  const m = Object.assign(document.createElement('div'), { id: 'menu' });
  m.style.cssText = `left:${x}px;top:${y}px`;
  m.append(Object.assign(document.createElement('button'), { textContent: 'Add New App', onclick: () => (m.remove(), openNewApp(desk)) }));
  document.body.append(m);
};
$('#desk').oncontextmenu = (e) => (e.preventDefault(), menu(e.clientX, e.clientY));
await watchNewApps(desk);
window.deskReady = true;
