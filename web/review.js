// Point & say: review a canvas item by pointing at it. In point mode a soft spotlight follows the pointer (a mouse, a
// touch, or a presenter's air mouse) over the canvas; a click (or the clicker's "pin" button) drops a numbered pin,
// press-and-drag draws a box. Each pin gets a note, typed or spoken (talk while pointing records into the active pin).
// "Send review" posts one message to the assistant: every pin with its note, where it is, and what is under it (the
// canvas bridge reports the element), plus a screenshot with the pins drawn on (the server renders it).
//
// Draft pins are kept per item and version in this browser. Sent reviews are kept on the version by the server, and
// "Last review" shows their pins again, also on the next version.

import { icon } from './icons.js';
import { startListening, voice } from './voice.js';

const LONG_MS = 550;
const DRAG_PX = 12;
const SHOW_LAST_KEY = 'upa.review.showLast';

const R = {
  on: false,
  pins: [], // { n, x, y, sx, sy, box: {x, y, w, h} | null, note, spoken, el, inside }
  active: -1,
  ptr: null, // { x, y } in the overlay
  vp: null, // the page's viewport as the bridge last reported it: { w, h, sx, sy, dpr, dark }
  item: null,
  version: null,
  frame: null, // { el, itemId, url }
  body: null,
  layer: null,
  bar: null,
  drag: null,
  hold: null, // { id, at } point mode turned on by a button that is still held
  showLast: false,
  sending: false,
  bridged: null, // null = not asked yet, true = the page answers (same origin), false = it doesn't (cross-origin)
};
let deps = null; // { api, toast, onSent(spoken), talkToItem, focusPanel }
let seq = 0;
const waiting = new Map(); // request id → resolve

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// ---- talking to the page (web/bridge.js) ----

/** A request to the page in the canvas; resolves with its answer, or null (no bridge: a cross-origin page). */
function ask(upa, body = {}, ms = 700) {
  const win = R.frame?.el.contentWindow;
  if (!win) return Promise.resolve(null);
  const id = `ps${++seq}`;
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      waiting.delete(id);
      if (upa === 'probe') R.bridged = false;
      resolve(null);
    }, ms);
    waiting.set(id, (d) => {
      clearTimeout(t);
      R.bridged = true;
      resolve(d);
    });
    win.postMessage({ upa, id, ...body }, '*');
  });
}

function onMessage(e) {
  const d = e.data;
  if (!d || typeof d.id !== 'string' || !waiting.has(d.id) || e.source !== R.frame?.el.contentWindow) return;
  const f = waiting.get(d.id);
  waiting.delete(d.id);
  if (d.viewport) R.vp = d.viewport;
  f(d);
}

// ---- drafts ----

const draftKey = () => (R.item ? `upa.review.draft.${R.item.id}.v${R.version}` : null);
function saveDraft() {
  const k = draftKey();
  if (!k) return;
  try {
    if (R.pins.length) localStorage.setItem(k, JSON.stringify(R.pins));
    else localStorage.removeItem(k);
  } catch {}
}
function loadDraft() {
  R.pins = [];
  R.active = -1;
  try {
    const j = JSON.parse(localStorage.getItem(draftKey()) ?? '[]');
    if (Array.isArray(j)) R.pins = j.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
  } catch {}
  R.pins.forEach((p, i) => (p.n = i + 1));
  R.active = R.pins.length - 1;
}

// ---- pins ----

const scroll = () => ({ sx: R.vp?.sx ?? 0, sy: R.vp?.sy ?? 0 });
/** Where a pin is on screen now (the page may have scrolled since it was dropped). */
function screenPos(p) {
  const { sx, sy } = scroll();
  const dx = (p.sx ?? 0) - sx;
  const dy = (p.sy ?? 0) - sy;
  return { x: p.x + dx, y: p.y + dy, box: p.box ? { x: p.box.x + dx, y: p.box.y + dy, w: p.box.w, h: p.box.h } : null };
}

async function addPin(at, box = null) {
  if (!R.layer) return;
  const { sx, sy } = scroll();
  const p = { n: R.pins.length + 1, x: Math.round(at.x), y: Math.round(at.y), sx, sy, box, note: '', spoken: false, el: null, inside: [] };
  R.pins.push(p);
  R.active = R.pins.length - 1;
  saveDraft();
  render();
  const r = await ask('probe', { points: [{ x: p.x, y: p.y, box }] });
  const res = r?.results?.[0];
  if (res) {
    p.el = res.el ?? null;
    p.inside = res.inside ?? [];
    saveDraft();
    render();
  } else if (R.bridged === false) render();
}

function undo() {
  if (!R.pins.length) return deps.toast('No pins to undo', 1500);
  const p = R.pins.pop();
  R.active = R.pins.length - 1;
  saveDraft();
  render();
  deps.toast(`Removed pin ${p.n}`, 1500);
}

function clear() {
  if (!R.pins.length) return;
  R.pins = [];
  R.active = -1;
  saveDraft();
  render();
}

function removePin(i) {
  R.pins.splice(i, 1);
  R.pins.forEach((p, j) => (p.n = j + 1));
  R.active = Math.min(R.active, R.pins.length - 1);
  saveDraft();
  render();
}

function center() {
  const r = R.layer?.getBoundingClientRect();
  return r ? { x: r.width / 2, y: r.height / 2 } : { x: 0, y: 0 };
}

/** Talk while pointing: the words go to the active pin (a new one where the pointer is, if there is none yet). */
async function talk() {
  if (voice.state !== 'idle') return;
  if (!R.pins.length) await addPin(R.ptr ?? center());
  const p = R.pins[R.active] ?? R.pins.at(-1);
  if (!p) return;
  void startListening(
    {
      label: `Pin ${p.n}`,
      kind: 'item',
      deliver: async (text) => {
        p.note = p.note ? `${p.note} ${text}` : text;
        p.spoken = true;
        saveDraft();
        render();
        return `Note added to pin ${p.n}`;
      },
    },
    `say what should change at pin ${p.n} · press again to stop`,
  );
}

// ---- sending ----

async function send() {
  if (R.sending) return;
  if (!R.item || !R.pins.length) return deps.toast('Drop a pin first: click (or press the pin button) where something should change', 3000);
  R.sending = true;
  render();
  try {
    const snap = R.bridged === false ? null : await ask('snapshot', {}, 5000);
    const box = R.layer.getBoundingClientRect();
    const vp = snap?.viewport ?? R.vp ?? { w: Math.round(box.width), h: Math.round(box.height), sx: 0, sy: 0 };
    vp.dpr = Math.min(2, vp.dpr ?? devicePixelRatio ?? 1);
    if (vp.dark === undefined) vp.dark = matchMedia('(prefers-color-scheme: dark)').matches;
    R.vp = vp;
    const pins = R.pins.map((p) => {
      const s = screenPos(p);
      return { n: p.n, note: p.note.trim(), spoken: p.spoken, x: s.x, y: s.y, box: s.box, el: p.el, inside: p.inside };
    });
    const r = await deps.api(`/api/canvas/${R.item.id}/review`, { version: R.version, pins, viewport: vp, snapshot: snap?.html ? { html: snap.html, path: snap.path } : null, elements: pins.some((p) => p.el) });
    const spoken = pins.some((p) => p.spoken);
    deps.onSent(spoken);
    deps.toast(`Review sent · ${pins.length} pin${pins.length === 1 ? '' : 's'}${r.image ? ' · with a screenshot' : r.imageError ? ' · no screenshot' : ''}`, 3500);
    R.pins = [];
    R.active = -1;
    saveDraft();
    setShowLast(true);
    setOn(false);
  } catch (e) {
    deps.toast(`Review not sent: ${e.message}`, 6000);
  } finally {
    R.sending = false;
    render();
  }
}

// ---- the last review's pins ----

/** The latest review of this version, else of the newest earlier version that has one. */
function lastReview() {
  const vs = (R.item?.versions ?? []).filter((v) => v.review && v.n <= (R.version ?? Infinity)).sort((a, b) => b.n - a.n);
  return vs[0]?.review ?? null;
}
function setShowLast(on) {
  R.showLast = on;
  try {
    localStorage.setItem(SHOW_LAST_KEY, on ? '1' : '0');
  } catch {}
  render();
}

// ---- point mode ----

function setOn(on) {
  if (on && !R.item) return deps.toast('Open a canvas item to point at it', 2500);
  if (R.on === on) return render();
  R.on = on;
  R.drag = null;
  R.hold = null;
  if (on) {
    // Keep the keys (the clicker) in the panel, not in the page under review.
    if (document.activeElement === R.frame?.el) deps.focusPanel();
    if (R.bridged === null) ask('probe', { points: [] });
    deps.toast('Point & say: click to pin, drag for a box, hold Talk to say what to change', 3000);
  }
  render();
}

/** Point mode from a clicker button: a press turns it on or off; held, it is on only while held. */
function toggle(info = {}) {
  if (!R.on) {
    setOn(true);
    if (R.on && info.id) R.hold = { id: info.id, at: Date.now() };
  } else setOn(false);
}
function released(id) {
  if (!R.hold || R.hold.id !== id) return;
  const held = Date.now() - R.hold.at;
  R.hold = null;
  if (held >= LONG_MS) setOn(false);
}

// ---- the air mouse through the clicker bridge (pointer deltas, when the TV's PC can't move the real pointer) ----

function rubberTo(d, p) {
  const rubber = R.layer.querySelector('.ps-rubber');
  const w = Math.abs(p.x - d.x);
  const hh = Math.abs(p.y - d.y);
  if (w > DRAG_PX || hh > DRAG_PX) d.box = true;
  if (!d.box) return;
  rubber.hidden = false;
  Object.assign(rubber.style, { left: `${Math.min(p.x, d.x)}px`, top: `${Math.min(p.y, d.y)}px`, width: `${w}px`, height: `${hh}px` });
}
function dropAt(d, p) {
  R.layer.querySelector('.ps-rubber').hidden = true;
  if (d?.box) addPin({ x: Math.min(p.x, d.x), y: Math.min(p.y, d.y) }, { x: Math.round(Math.min(p.x, d.x)), y: Math.round(Math.min(p.y, d.y)), w: Math.round(Math.abs(p.x - d.x)), h: Math.round(Math.abs(p.y - d.y)) });
  else addPin(p);
}
function vmove(dx, dy) {
  if (!R.on || !R.layer) return;
  const W = R.layer.clientWidth;
  const H = R.layer.clientHeight;
  const p = R.ptr ?? center();
  R.ptr = { x: Math.max(0, Math.min(W, p.x + dx)), y: Math.max(0, Math.min(H, p.y + dy)) };
  spot(R.ptr);
  if (R.vdrag) rubberTo(R.vdrag, R.ptr);
}
function vbutton(down) {
  if (!R.on || !R.layer) return;
  const p = R.ptr ?? center();
  if (down) {
    R.ptr = p;
    spot(p);
    R.vdrag = { x: p.x, y: p.y, box: false };
    return;
  }
  const d = R.vdrag;
  R.vdrag = null;
  dropAt(d, p);
}

// ---- the overlay ----

function layerPoint(e) {
  const r = R.layer.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function spot(p) {
  if (!R.layer) return;
  if (!p) return R.layer.classList.remove('lit');
  R.layer.classList.add('lit');
  R.layer.style.setProperty('--px', `${p.x}px`);
  R.layer.style.setProperty('--py', `${p.y}px`);
}

function buildLayer() {
  const layer = h('div', { class: 'ps-layer', 'aria-label': 'Point & say: click to drop a pin, drag to draw a box' });
  const rubber = h('div', { class: 'ps-rubber', hidden: true });
  layer.append(h('div', { class: 'ps-spot' }), h('div', { class: 'ps-marks' }), rubber);
  layer.addEventListener('pointermove', (e) => {
    if (!R.on) return;
    const p = layerPoint(e);
    R.ptr = p;
    spot(p);
    const d = R.drag;
    if (d && d.id === e.pointerId) {
      const w = Math.abs(p.x - d.x);
      const hh = Math.abs(p.y - d.y);
      if (w > DRAG_PX || hh > DRAG_PX) d.box = true;
      if (d.box) {
        rubber.hidden = false;
        Object.assign(rubber.style, { left: `${Math.min(p.x, d.x)}px`, top: `${Math.min(p.y, d.y)}px`, width: `${w}px`, height: `${hh}px` });
      }
    }
  });
  layer.addEventListener('pointerdown', (e) => {
    if (!R.on || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    const p = layerPoint(e);
    R.ptr = p;
    spot(p);
    R.drag = { id: e.pointerId, x: p.x, y: p.y, box: false };
    try {
      layer.setPointerCapture(e.pointerId);
    } catch {}
  });
  const end = (e) => {
    const d = R.drag;
    if (!d || d.id !== e.pointerId) return;
    R.drag = null;
    rubber.hidden = true;
    if (e.type === 'pointercancel') return;
    const p = layerPoint(e);
    if (d.box) addPin({ x: Math.min(p.x, d.x), y: Math.min(p.y, d.y) }, { x: Math.round(Math.min(p.x, d.x)), y: Math.round(Math.min(p.y, d.y)), w: Math.round(Math.abs(p.x - d.x)), h: Math.round(Math.abs(p.y - d.y)) });
    else addPin(p);
  };
  layer.addEventListener('pointerup', end);
  layer.addEventListener('pointercancel', end);
  layer.addEventListener('pointerleave', (e) => e.pointerType !== 'touch' && !R.drag && spot(null));
  // The wheel scrolls the page underneath (same-origin pages; the pins move with it).
  layer.addEventListener(
    'wheel',
    (e) => {
      if (!R.on) return;
      e.preventDefault();
      ask('scroll', { dx: e.deltaX, dy: e.deltaY }, 500).then(() => render());
    },
    { passive: false },
  );
  return layer;
}

function place() {
  if (!R.layer || !R.frame) return;
  const f = R.frame.el;
  Object.assign(R.layer.style, { left: `${f.offsetLeft}px`, top: `${f.offsetTop}px`, width: `${f.offsetWidth}px`, height: `${f.offsetHeight}px` });
}
const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => place()) : null;

const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const elShort = (el) => (el ? `${el.tag}${el.id ? `#${el.id}` : el.classes?.[0] ? `.${el.classes[0]}` : ''}${el.text ? ` “${short(el.text, 28)}”` : ''}` : '');

// Where a past review's pins go now. Its elements are looked up again in the page (by their CSS path), so the pins land
// on the same things even when the new version moved them or the canvas is another size. Without the element (another
// site, or it's gone): the same pixels on a same-width canvas, else the same fraction of the canvas.
const ghost = { key: null, rects: null };
function ghostRects(review) {
  const key = `${review.id}|${R.frame?.url}|${R.layer.clientWidth}x${R.layer.clientHeight}|${scroll().sx},${scroll().sy}`;
  if (ghost.key === key) return ghost.rects;
  ghost.key = key;
  ghost.rects = null;
  if (R.bridged !== false && review.pins.some((p) => p.el)) {
    ask('locate', { paths: review.pins.map((p) => p.el ?? '') }, 700).then((r) => {
      if (ghost.key !== key || !r?.rects) return;
      ghost.rects = r.rects;
      renderMarks();
    });
  }
  return null;
}
function ghostPos(review, p, now) {
  const W = R.layer.clientWidth;
  const H = R.layer.clientHeight;
  const was = p.elRect;
  if (now && was && was.w > 0 && was.h > 0) {
    const fx = now.w / was.w;
    const fy = now.h / was.h;
    const map = (x, y) => ({ x: now.x + (x - was.x) * fx, y: now.y + (y - was.y) * fy });
    if (p.box) {
      const a = map(p.box.x, p.box.y);
      return { ...a, box: { ...a, w: p.box.w * fx, h: p.box.h * fy } };
    }
    return { ...map(p.x, p.y), box: null };
  }
  if (Number.isFinite(p.x) && Math.abs((review.viewport?.w ?? 0) - W) < 2) return { x: p.box ? p.box.x : p.x, y: p.box ? p.box.y : p.y, box: p.box ? { x: p.box.x, y: p.box.y, w: p.box.w, h: p.box.h } : null };
  if (p.box) return { x: p.box.nx * W, y: p.box.ny * H, box: { x: p.box.nx * W, y: p.box.ny * H, w: p.box.nw * W, h: p.box.nh * H } };
  return { x: p.nx * W, y: p.ny * H, box: null };
}

/** Which way a pin's note opens, so it stays inside the canvas near its edges. */
const side = (x) => (x < 140 ? ' at-left' : x > R.layer.clientWidth - 140 ? ' at-right' : '');

function renderMarks() {
  const marks = R.layer.querySelector('.ps-marks');
  const out = [];
  const last = R.showLast ? lastReview() : null;
  if (last) {
    const rects = ghostRects(last);
    for (const [i, p] of last.pins.entries()) {
      const g = ghostPos(last, p, rects?.[i]);
      if (g.box) out.push(h('div', { class: 'ps-box ghost', style: `left:${g.box.x}px;top:${g.box.y}px;width:${g.box.w}px;height:${g.box.h}px` }));
      const x = g.x;
      const y = g.y;
      out.push(h('div', { class: `ps-pin ghost${side(x)}`, style: `left:${x}px;top:${y}px`, title: `v${last.version} review · ${p.n}. ${p.note}` }, String(p.n), h('span', { class: 'ps-note' }, h('b', {}, `v${last.version}`), ' ', short(p.note || '(no note)', 70))));
    }
  }
  if (R.on) {
    R.pins.forEach((p, i) => {
      const s = screenPos(p);
      if (s.box) out.push(h('div', { class: `ps-box${i === R.active ? ' active' : ''}`, style: `left:${s.box.x}px;top:${s.box.y}px;width:${s.box.w}px;height:${s.box.h}px` }));
      const x = s.box ? s.box.x : s.x;
      const y = s.box ? s.box.y : s.y;
      const pin = h('button', { type: 'button', class: `ps-pin${i === R.active ? ' active' : ''}${side(x)}`, style: `left:${x}px;top:${y}px`, 'data-n': p.n, title: `Pin ${p.n}${p.el ? ` · ${elShort(p.el)}` : ''}` }, String(p.n), p.note ? h('span', { class: 'ps-note' }, short(p.note, 90)) : null);
      pin.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        R.active = i;
        render();
      });
      out.push(pin);
    });
  }
  marks.replaceChildren(...out);
}

function renderBar() {
  if (!R.bar) return;
  if (!R.on) return void R.bar.remove();
  const p = R.pins[R.active];
  const old = R.bar.querySelector('.ps-input');
  const caret = p && old === document.activeElement && R.noteFor === p ? [old.selectionStart, old.selectionEnd] : null; // being written in: it goes on after the redraw
  R.noteFor = p;
  const note = h('input', { class: 'ps-input', type: 'text', placeholder: p ? `Note for pin ${p.n} (or hold Talk and say it)` : 'Click the canvas to drop a pin, drag for a box', 'aria-label': p ? `Note for pin ${p.n}` : 'Note', disabled: !p });
  if (p) note.value = p.note;
  note.addEventListener('input', () => {
    if (!p) return;
    p.note = note.value;
    p.spoken = false;
    saveDraft();
    renderMarks();
  });
  note.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) (e.preventDefault(), note.blur(), deps.focusPanel()); // an IME's own Enter picks a candidate
    if (e.key === 'Escape') (e.preventDefault(), note.blur(), deps.focusPanel());
  });
  const last = lastReview();
  const where = R.bridged === false ? h('span', { class: 'ps-where warn', title: 'This page is on another site: the review sends coordinates and a server-rendered screenshot, no element info' }, 'cross-origin · coordinates only') : null;
  R.bar.replaceChildren(...[
    h('span', { class: 'ps-flag' }, icon('crosshair'), 'Point & say'),
    h('span', { class: 'ps-chips' }, R.pins.length
      ? R.pins.map((x, i) => h('button', { type: 'button', class: `ps-chip${i === R.active ? ' active' : ''}${x.note ? ' noted' : ''}`, title: `${x.box ? 'Box' : 'Pin'} ${x.n}${x.el ? ` · ${elShort(x.el)}` : ''}${x.note ? ` · ${x.note}` : ''}`, onclick: () => ((R.active = i), render()) }, String(x.n), i === R.active ? h('span', { class: 'ps-x', title: `Remove pin ${x.n}`, onclick: (e) => (e.stopPropagation(), removePin(i)) }, '×') : null))
      : h('span', { class: 'muted small' }, 'no pins yet')),
    where,
    p?.el ? h('span', { class: 'ps-el mono', title: p.el.path }, elShort(p.el)) : null,
    note,
    h('button', { type: 'button', class: 'ghost', title: 'Say the note for the active pin (or hold the clicker\'s talk button)', onclick: () => talk(), disabled: voice.state !== 'idle' }, icon('mic'), h('span', { class: 'lbl' }, 'Speak')),
    h('button', { type: 'button', class: 'ghost', title: 'Undo the last pin', onclick: undo, disabled: !R.pins.length }, icon('undo-2'), h('span', { class: 'lbl' }, 'Undo')),
    h('button', { type: 'button', class: 'ghost', title: 'Remove all pins', onclick: clear, disabled: !R.pins.length }, icon('trash-2'), h('span', { class: 'lbl' }, 'Clear')),
    h('label', { class: `ps-last${last ? '' : ' none'}`, title: last ? `Show the pins of the v${last.version} review` : 'No review sent for this item yet' }, h('input', { type: 'checkbox', checked: R.showLast, disabled: !last, onchange: (e) => setShowLast(e.target.checked) }), 'Last review'),
    h('button', { type: 'button', class: 'primary', title: 'Send every pin and its note to the assistant, with a screenshot', onclick: send, disabled: !R.pins.length || R.sending }, icon('send'), h('span', { class: 'lbl' }, R.sending ? 'Sending…' : `Send review${R.pins.length ? ` (${R.pins.length})` : ''}`)),
    h('button', { type: 'button', class: 'ghost icon-btn', title: 'Leave point mode (the pins are kept)', 'aria-label': 'Leave point mode', onclick: () => setOn(false) }, icon('x')),
  ].filter(Boolean));
  // Below the canvas, like the approval bar.
  if (R.bar.parentElement !== R.body || R.bar.previousElementSibling !== R.frame.el) R.frame.el.after(R.bar);
  if (caret) note.focus({ preventScroll: true }), note.setSelectionRange(...caret);
}

function render() {
  if (!R.layer) return;
  R.layer.classList.toggle('on', R.on);
  R.layer.hidden = !R.on && !(R.showLast && lastReview());
  if (!R.on) spot(null);
  renderBar();
  place();
  renderMarks();
  btn?.classList.toggle('on', R.on);
  btn?.setAttribute('aria-pressed', String(R.on));
}

let btn = null;
/** The item bar's Point toggle (mouse and touch). */
export function pointButton() {
  btn = h('button', { type: 'button', class: `ghost ps-toggle${R.on ? ' on' : ''}`, title: 'Point & say: pin what should change and say it', 'aria-pressed': String(R.on), onclick: () => setOn(!R.on) }, icon('crosshair'), h('span', { class: 'lbl' }, 'Point'));
  return btn;
}

/** Show the overlay over this item's iframe (called on every canvas render; cheap when nothing changed). */
export function attachReview(body, frame, item) {
  const n = item.current;
  const changed = R.item?.id !== item.id || R.version !== n;
  if (R.frame?.el !== frame.el) {
    R.bridged = null;
    R.vp = null;
    if (R.frame) ro?.unobserve(R.frame.el);
    ro?.observe(frame.el);
    frame.el.addEventListener('load', () => {
      R.bridged = null;
      R.vp = null;
      ghost.key = null;
      if (R.showLast) render();
      if (R.on) ask('probe', { points: [] }).then(render);
    });
  }
  R.body = body;
  R.frame = frame;
  R.item = item;
  R.version = n;
  if (changed) loadDraft();
  if (!R.layer) R.layer = buildLayer();
  if (!R.bar) R.bar = h('div', { class: 'ps-bar', role: 'toolbar', 'aria-label': 'Point & say' });
  body.classList.add('ps-host');
  if (R.layer.parentElement !== body) body.append(R.layer);
  render();
}

/** The canvas shows something else (workers, tools, nothing): no overlay. */
export function detachReview() {
  R.on = false;
  R.layer?.remove();
  R.bar?.remove();
  R.item = null;
  R.frame = null;
}

export function initReview(d) {
  deps = d;
  try {
    R.showLast = localStorage.getItem(SHOW_LAST_KEY) === '1';
  } catch {}
  window.addEventListener('message', onMessage);
  addEventListener('resize', () => R.layer && render());
}

/** What the clicker drives (web/clicker.js handlers.point). */
export const pointApi = {
  active: () => R.on,
  hasPins: () => R.pins.length > 0,
  toggle,
  released,
  pin: () => (R.on ? addPin(R.ptr ?? center()) : setOn(true)),
  move: vmove,
  button: vbutton,
  undo: () => (R.on || R.pins.length ? undo() : deps.toast('Not in point mode', 1500)),
  send,
  talk,
  set: setOn,
  /** The page scrolled by other means (the clicker in review mode): the pins follow it. */
  scrolled: () => R.on && ask('scroll', { dx: 0, dy: 0 }, 500).then(() => render()),
};

/** For tests and the TV view. */
export const reviewState = () => ({ on: R.on, pins: R.pins.map((p) => ({ ...p })), active: R.active, bridged: R.bridged, showLast: R.showLast });
