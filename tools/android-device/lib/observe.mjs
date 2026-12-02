// The screen as numbered elements, like browser_read({elements: true}):
//   [12] button "Add" @612,1120 · in: card "Havells 9W LED Bulb ₹99"
//   [7] icon (no label · id close · top-right of the pop-up · near "Get ₹100 off") @1000,460
//   [3] search field "Search \"milk\"" = "dal" (focused) @540,260
//   [4] list (scrolls) "Item 1 Item 2 …" @540,1300
// "[n]" then names that exact element for device_tap / device_type / device_act (refused if the screen changed:
// lib/phone.mjs and the bridge check that it is still there). And the "→ what changed" line after an action, computed
// on sorted rows (Android returns windows in a different order on every read, so a plain comparison never settles).
// Plain functions over lib/ui.mjs nodes (document order, with depth).
import { guardNames, label, tapElement, visibleName } from './ui.mjs';

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const shortId = (id) => String(id ?? '').replace(/^.*:id\//, '');
const SEARCHY = /search|query|find|\bq\b|SearchView|search_src_text/i;
const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const inside = (a, b) => a[0] >= b[0] && a[2] <= b[2] && a[1] >= b[1] && a[3] <= b[3];

const interactive = (n) => n.click || n.edit || n.check || n.scroll;

function roleOf(n, name, texts) {
  if (n.edit) return SEARCHY.test(`${n.id} ${n.hint} ${n.desc} ${n.cls}`) ? 'search field' : 'field';
  if (n.check) return /Switch|Toggle/i.test(n.cls) ? 'switch' : /Radio/i.test(n.cls) ? 'radio' : 'checkbox';
  if (n.scroll && !n.click) return 'list (scrolls)';
  if (/Image/i.test(n.cls) && !label(n)) return 'icon';
  if (/Button/i.test(n.cls)) return 'button';
  if (texts >= 2 && !label(n)) return 'card';
  if (/Tab\b|TabView/i.test(n.cls) || /tab/i.test(shortId(n.id))) return 'tab';
  return n.click ? 'button' : 'text';
}

/** Where an unlabelled element sits in its box: "top-right of the pop-up". */
function corner(n, box, screen) {
  const cx = (n.b[0] + n.b[2]) / 2, cy = (n.b[1] + n.b[3]) / 2;
  const w = box[2] - box[0], h = box[3] - box[1];
  const v = cy < box[1] + h / 3 ? 'top' : cy > box[3] - h / 3 ? 'bottom' : 'middle';
  const hz = cx < box[0] + w / 3 ? 'left' : cx > box[2] - w / 3 ? 'right' : 'centre';
  const where = v === 'middle' && hz === 'centre' ? 'centre' : v === 'middle' ? hz : hz === 'centre' ? v : `${v}-${hz}`;
  const full = screen && area(box) >= 0.8 * screen.w * screen.h;
  return `${where} of the ${full ? 'screen' : 'pop-up'}`;
}

// Android's accessibility chooser ("Tap a feature to start using it", listing "Kriya agent mode"): the system's, over
// the app. Left out of the rows (it would shift the [n] numbers and show up in "what changed"). The bridge drops it too.
const CHOOSER = /^(tap a feature to start using it|choose (a )?features? to use( when you tap the accessibility button| with the accessibility (button|shortcut))?|choose what to use with the accessibility (button|shortcut))/i;

/** nodes without the accessibility chooser's window (a window = a depth-0 node and what follows it). */
export function withoutChooser(nodes) {
  const out = [];
  let win = [];
  const flush = () => {
    const sys = win.length && ['com.android.systemui', 'android'].includes(win[0].pkg);
    if (!(sys && win.some((m) => CHOOSER.test(String(m.text ?? '').trim())))) out.push(...win);
    win = [];
  };
  for (const n of nodes) {
    if (n.depth === 0 && win.length) flush();
    win.push(n);
  }
  flush();
  return out;
}

/**
 * The numbered element rows. nodes: lib/ui.mjs nodes in document order. Returns {rows: [{n, role, name, value,
 * state, x, y, b, id, ctx, label}], text, pkg}. `query` keeps the rows that contain it (numbers stay the same).
 */
export function elements(nodes, { screen = null, max = 1500, query = null } = {}) {
  nodes = withoutChooser(nodes);
  const N = nodes.length;
  // descendants by depth (document order): j in (i, end(i))
  const end = new Array(N);
  for (let i = 0; i < N; i++) {
    let j = i + 1;
    while (j < N && nodes[j].depth > nodes[i].depth) j++;
    end[i] = j;
  }
  const used = new Set(); // text nodes that name an interactive row
  const rows = [];
  const rowOf = new Map(); // node index → row
  for (let i = 0; i < N; i++) {
    const n = nodes[i];
    if (!interactive(n)) continue;
    let name = norm(n.edit ? n.hint || n.desc : label(n));
    let texts = 0;
    let nested = 0;
    // a clickable without text of its own is named by the text inside it (not inside a nested interactive one)
    const inner = [];
    for (let j = i + 1; j < end[i]; j++) {
      const m = nodes[j];
      if (interactive(m) && j !== i) { nested++; j = end[j] - 1; continue; }
      const l = norm(label(m));
      if (l) { inner.push(l); texts++; if (!name && !n.scroll) used.add(j); }
    }
    if (!name && !n.scroll) name = inner.join(' ');
    if (n.scroll && !name) name = inner.slice(0, 3).join(' · ');
    const row = { i, role: roleOf(n, name, texts + (nested && texts ? 1 : 0)), name: clip(name, 80), value: null, state: [], x: n.x, y: n.y, b: n.b, id: shortId(n.id), ctx: '', label: label(n) || name };
    // what the user sees on it ("Add to cart", not the tree's "Submit"), and what the send guard judges (a chat row:
    // its title, not the "Missed voice call" preview inside it)
    row.vis = n.edit ? row.label : visibleName(nodes, n) || row.label;
    row.judge = n.edit || n.scroll ? [] : guardNames(nodes, n, row.vis);
    if (n.edit && n.text && !n.password && n.text !== n.hint) row.value = clip(norm(n.text), 50);
    if (n.edit && n.password && n.text) row.value = '••••';
    if (n.check) row.state.push(n.checked ? 'on' : 'off');
    if (n.focus) row.state.push('focused');
    if (n.selected) row.state.push('selected');
    if (n.enabled === false) row.state.push('disabled');
    rows.push(row);
    rowOf.set(i, row);
  }
  // plain text that names nothing interactive: its own row
  for (let i = 0; i < N; i++) {
    const n = nodes[i];
    if (interactive(n) || used.has(i)) continue;
    const l = norm(label(n));
    if (!l) continue;
    // inside an interactive row's subtree it was already counted
    let covered = false;
    for (const r of rows) if (r.i < i && i < end[r.i] && !nodes[r.i].scroll) { covered = true; break; }
    if (covered) continue;
    const row = { i, role: 'text', name: clip(l, 120), value: null, state: [], x: n.x, y: n.y, b: n.b, id: shortId(n.id), ctx: '', label: l, vis: l, judge: [l] };
    // a text inside a clickable's box (a web button's caption is its sibling in the tree): the tap goes to that one
    const te = tapElement(nodes, n.x, n.y);
    if (te.el && te.el !== n && (te.names.length || te.el.click)) row.judge = te.names; // b22: [] for a row that only navigates
    rows.push(row);
    rowOf.set(i, row);
  }
  rows.sort((a, b) => a.i - b.i);
  // context: the nearest enclosing interactive row with a name (a card, a list item); unlabelled: id, place, nearest text
  for (const r of rows) {
    for (let k = r.i - 1; k >= 0; k--) {
      if (r.i >= end[k]) continue; // not an ancestor
      const a = rowOf.get(k);
      if (a && a.name && a.role !== 'list (scrolls)') { r.ctx = `${a.role} "${clip(a.name, 40)}"`; break; }
    }
    if (!r.name && r.role !== 'text') {
      const bits = ['no label'];
      if (r.id) bits.push(`id ${r.id.replace(/_/g, ' ')}`);
      // its box: the smallest enclosing node that isn't itself
      let box = screen ? [0, 0, screen.w, screen.h] : null;
      for (let k = r.i - 1; k >= 0; k--) if (r.i < end[k] && area(nodes[k].b) > area(r.b) * 1.5) { box = nodes[k].b; break; }
      if (box) bits.push(corner(nodes[r.i], box, screen));
      let near = null, dist = Infinity;
      for (const m of nodes) {
        const l = norm(label(m));
        if (!l || m === nodes[r.i]) continue;
        const d = Math.hypot(m.x - r.x, m.y - r.y);
        if (d < dist) { dist = d; near = l; }
      }
      if (near && dist < 600) bits.push(`near "${clip(near, 30)}"`);
      r.name = '';
      r.hint = bits.join(' · ');
    }
  }
  rows.forEach((r, k) => { r.n = k + 1; });
  const fmt = (r) => {
    let s = `[${r.n}] ${r.role}`;
    if (r.name) s += ` "${r.name}"`;
    else if (r.hint) s += ` (${r.hint})`;
    if (r.value != null) s += ` = "${r.value}"`;
    if (r.state.length) s += ` (${r.state.join(', ')})`;
    s += ` @${r.x},${r.y}`;
    if (r.ctx) s += ` · in: ${r.ctx}`;
    return s;
  };
  let list = rows;
  if (query) {
    const q = String(query).toLowerCase();
    list = rows.filter((r) => fmt(r).toLowerCase().includes(q));
  }
  let text = '';
  let shown = 0;
  for (const r of list) {
    const line = fmt(r);
    if (text.length + line.length + 1 > max) break;
    text += (text ? '\n' : '') + line;
    shown++;
  }
  if (query && !list.length) text = '(nothing on screen matches)';
  if (shown < list.length) text += `\n[… ${list.length - shown} more rows: max_chars, or query]`;
  if (!rows.length) text = '(nothing readable on screen: device_screenshot shows it)';
  const pkg = nodes.find((n) => n.pkg && n.pkg !== 'com.android.systemui')?.pkg ?? nodes[0]?.pkg ?? '';
  return { rows, text, pkg };
}

/** "[12]", "#12", "element 12" → 12; else null. */
export function refOf(target) {
  const m = /^\s*(?:the\s+)?(?:element\s+|item\s+)?(?:\[(\d{1,4})\]|#(\d{1,4}))\s*$/i.exec(String(target ?? '')) || /^\s*(?:the\s+)?element\s+(\d{1,4})\s*$/i.exec(String(target ?? ''));
  return m ? Number(m[1] ?? m[2]) : null;
}

const keyOf = (r) => `${r.role}|${r.name || (r.id ? `id ${r.id}` : '')}${r.value != null ? `=${r.value}` : ''}${r.state.includes('on') ? '|on' : r.state.includes('off') ? '|off' : ''}`;

/** "→ what changed" between two observations ({rows, pkg}): sorted multisets of rows, so window order doesn't matter. */
export function whatChanged(prev, next) {
  if (!prev) return '';
  const count = (rows) => { const m = new Map(); for (const r of rows) m.set(keyOf(r), (m.get(keyOf(r)) ?? 0) + 1); return m; };
  const a = count(prev.rows), b = count(next.rows);
  const added = [], removed = [];
  for (const [k, v] of b) for (let i = 0; i < v - (a.get(k) ?? 0); i++) added.push(k);
  for (const [k, v] of a) for (let i = 0; i < v - (b.get(k) ?? 0); i++) removed.push(k);
  const show = (ks) => ks.slice(0, 4).map((k) => { const [role, name] = k.split('|'); return name ? `"${clip(name.split('=')[0], 30)}"` : role; }).join(', ') + (ks.length > 4 ? '…' : '');
  const bits = [];
  if (prev.pkg !== next.pkg && next.pkg) bits.push(`app ${prev.pkg || '?'} → ${next.pkg}`);
  if (added.length) bits.push(`+${added.length} (${show(added.sort())})`);
  if (removed.length) bits.push(`−${removed.length} (${show(removed.sort())})`);
  return bits.length ? `→ what changed: ${bits.join('; ')}` : '→ nothing changed on screen';
}
