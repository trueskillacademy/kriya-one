// Sheet on its own, before the desk is there: `node scripts/sheet-try.mjs <folder>` opens this page on that folder.
// It stands in for the desk (API.md section 5): events, theme and files. Without that script (?static) files stay in
// this page and are saved with the browser's download.
import { mount } from './app.js';

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const say = (t, ms = 6000) => {
  $('say').textContent = t;
  clearTimeout(say.t);
  if (ms) say.t = setTimeout(() => ($('say').textContent = ''), ms);
};
const root = document.documentElement;
if (q.get('theme')) root.dataset.theme = q.get('theme');
const listeners = {};
const kept = new Map(); // path → { bytes, first, stamp }: files picked in the page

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
    if (!q.has('static') && !kept.size) return api('create', { name }, bytes);
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes])), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    return { path: `page:${name}`, name, stamp: '1' };
  },
  async first(path) {
    const k = kept.get(path);
    return k ? { path, name: path.slice(5), stamp: k.stamp, bytes: k.first.slice(0) } : api('first', { path });
  },
};
export const events = [];
const host = {
  app: { id: 'sheet', name: 'Sheets' },
  readonly: q.has('readonly'),
  get theme() {
    return root.dataset.theme;
  },
  room: { left: 0, right: Number(q.get('room') ?? 0), bottom: Number(q.get('dock') ?? 0) },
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
globalThis.sheetTry = { app, host, events };
const steps = [];
const guard = (f) => async () => {
  try {
    await f();
  } catch (e) {
    say(e.message, 0);
  }
};
const open = (path) => guard(() => app.open(path ? { path } : null))();
await open(q.get('file'));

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
export const SAMPLE = [['Region', 'October', 'November', 'December'], ['North', 412, 455, 498], ['South', 388, 402, 431], ['East', 295, 318, 340], ['West', 460, 471, 502], ['Export', 160, 174, 190]];
$('sample').onclick = guard(async () => {
  const { rev } = await app.look();
  const r = await app.do({ rev, label: 'Sample numbers', commands: [{ op: 'set', at: 'A1', rows: SAMPLE }, { op: 'width', cols: 'B:D', px: 92 }, { op: 'format', at: 'A1:D1', bold: true }] });
  if (r.conflict) say(r.conflict.join('; '));
});
// Stands in for Kriya: the two steps a worker sends for "add totals and a chart". No model runs here.
$('kriya').onclick = guard(async () => {
  const { rev } = await app.look();
  const label = 'Totals and chart';
  const a = await app.do({ rev, label, commands: [
    { op: 'set', at: 'E1', rows: [['Quarter']] }, { op: 'fill', at: 'E2:E6', formula: '=SUM(B2:D2)' }, { op: 'set', at: 'A7', value: 'Total' }, { op: 'fill', at: 'B7:E7', formula: '=SUM(B2:B6)' },
    { op: 'format', at: 'E1', bold: true }, { op: 'format', at: 'A7:E7', bold: true, fill: '#FEF3DC' }, { op: 'format', at: 'B2:E7', num: '#,##0' }] });
  if (a.conflict) return say(a.conflict.join('; '));
  steps.push(a.stepId);
  const b = await app.do({ rev: a.rev, label, commands: [{ op: 'chart', kind: 'column', title: 'Quarter sales by region', x: 'A2:A6', y: ['E1:E6'] }] });
  if (b.stepId) steps.push(b.stepId);
  $('undo').disabled = false;
});
$('undo').onclick = guard(async () => {
  let left = 0;
  while (steps.length) left += (await app.undo(steps.pop())).left;
  $('undo').disabled = true;
  say(left ? `Taken back. ${left} ${left === 1 ? 'place was' : 'places were'} left as you changed ${left === 1 ? 'it' : 'them'}.` : 'Taken back.');
});
root.dataset.ready = '1';
