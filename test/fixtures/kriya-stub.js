// The stand-in desk of fixtures/kriya-stub.html: the `desk` object of the contract and two small apps that keep lines.
import { panelFetch, panelQuery } from '/ui/panelauth.js';
import { ORIGIN } from '/ui/app/api.js';
import { mountConversation, mountKriya, mountTalk } from '/ui/universe/kriya/window.js';
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
if (q.get('theme')) document.documentElement.dataset.theme = q.get('theme');
const on = {};
const fire = (t, x) => (on[t] ?? []).forEach((f) => f(x));
const NAMES = { test: 'Test Table', test2: 'Test Notes', workforce: 'AI Workforce' };
const data = {};
let front = null, sel = null, n = 0, sock = null;
const view = () => sock?.readyState === 1 && sock.send(JSON.stringify({ type: 'view', front, open: Object.keys(data), files: { test: 'Budget.xlsx' }, redo: Object.keys(data).filter((a) => data[a].undone.length), inst: Object.fromEntries(Object.keys(data).map((a) => [a, data[a].inst])) }));
const app = (a) => (data[a] ??= { inst: `i${++n}`, items: [], undone: [], rev: 1 });
function draw() { $('win').hidden = !front; $('name').textContent = front ? NAMES[front] ?? front : ''; $('lines').replaceChildren(...(data[front]?.items ?? []).map((x) => Object.assign(document.createElement('li'), { textContent: x.t }))); $('cell').hidden = !sel?.rect; if (sel?.rect) Object.assign($('cell').style, { left: `${sel.rect.x - 12}px`, top: `${sel.rect.y - 42}px` }); }
const desk = window.desk = {
  theme: q.get('theme') ?? 'light', phone: q.has('phone'), room: { left: 0, right: 0, bottom: 86, over: 0 }, got: [], toasts: [],
  on(t, f) { (on[t] ??= []).push(f); return () => (on[t] = on[t].filter((x) => x !== f)); },
  apps: () => ['test', 'test2'].map((id) => ({ id, name: NAMES[id], kind: 'app', front: front === id, open: !!data[id], working: false })),
  openApp(id, o) { desk.got.push(['open', id, o ?? null]); if (id !== 'workforce') { app(id); front = id; } sel = null; draw(); view(); fire('front'); fire('apps'); },
  closeApp(id) { delete data[id]; if (front === id) front = null; draw(); view(); fire('front'); },
  showDesktop() { front = null; draw(); view(); fire('front'); }, showTab(t) { desk.got.push(['tab', t]); $('kriya').toggleAttribute('data-off', t !== 'kriya'); },
  front: () => (front ? { id: front, name: NAMES[front], title: front === 'test' ? 'Budget.xlsx' : '', selection: sel } : null),
  point(s) { sel = s; draw(); sock.send(JSON.stringify({ type: 'event', app: front, event: 'selection', data: { label: s?.label ?? '' } })); fire('front'); },
  toast: (t) => desk.toasts.push(t), setKriya: (k) => (desk.kriya = k),
  async api(path, o = {}) { const r = await panelFetch(path, { method: o.method ?? 'GET', headers: { 'content-type': 'application/json', 'x-upa-origin': ORIGIN }, body: o.body === undefined ? undefined : JSON.stringify(o.body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw { error: j.error ?? `Kriya answered ${r.status}`, code: j.code ?? String(r.status) }; return j; },
};
const M = {
  open: (a) => ({ rev: app(a).rev, summary: `${data[a].items.length} lines`, guide: 'add: text' }), look: (a) => ({ rev: data[a].rev, text: data[a].items.map((x) => x.t).join('\n') }),
  do(a, x) { const c = x.commands[0]; if (c.send && !x.approved) return { ask: { action: 'mail.send', target: c.send, title: 'Send this table?', details: 'One page, as a PDF.', recipients: [c.send] } }; if (c.wait) return new Promise(() => {}); const id = `s${++n}`; for (const y of x.commands) app(a).items.push({ id, t: y.add ?? `sent to ${y.send}` }); data[a].undone = []; return { rev: ++data[a].rev, stepId: id }; },
  undo(a, id) { const d = data[a]; d.undone.push(...d.items.filter((x) => x.id === id)); d.items = d.items.filter((x) => x.id !== id); return { rev: ++d.rev, undone: true, left: 0 }; }, redo(a, id) { const d = data[a]; d.items.push(...d.undone.filter((x) => x.id === id)); d.undone = d.undone.filter((x) => x.id !== id); return { rev: ++d.rev, left: 0, done: true }; }, stop: () => ({ rolledBack: true }),
};
function connect() {
  const t = panelQuery();
  sock = new WebSocket(`ws://${location.host}/api/universe/ws?take=1&page=${crypto.randomUUID()}${t ? `&${t}` : ''}`);
  sock.onopen = view;
  sock.onclose = () => setTimeout(connect, 300);
  sock.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') return fire('state', m);
    if (m.type === 'show') return desk.openApp(m.app);
    if (m.type !== 'call') return;
    if (m.method === 'need') { app(m.app); front ??= m.app; draw(); view(); fire('front'); return sock.send(JSON.stringify({ type: 'answer', id: m.id, ok: true, result: {} })); }
    const result = await M[m.method](m.app, m.args);
    sock.send(JSON.stringify({ type: 'answer', id: m.id, ok: true, result })); draw(); view();
  };
}
connect();
if (desk.phone) { document.body.classList.add('phone'); mountConversation($('kriya'), desk); mountTalk($('talk'), $('strip'), desk); $('t-k').onclick = () => desk.showTab('kriya'); $('t-d').onclick = () => desk.showTab('desktop'); }
else window.kriya = mountKriya($('kriya'), desk);
window.ready = true;
