// Point and comment in any app window of the OS view: the button in its title bar turns review mode on. Then a tap drops a
// numbered pin with a comment box instead of working the app, and "Send all" sends every comment to Kriya as one message.
// It is Point & say (web/review.js) for a window: the same questions to the page (web/bridge.js; web/pointpage.js where
// there is no bridge), the same screenshot and message on the server (server/review.ts, osreview.ts; canvas.ts for a page
// on the Whiteboard). One layer lies over the window's page, so nothing reaches the app, and nothing of the app's own
// isolation changes: a page that can't be asked gets its pins by position only.
//
//   makePointNotes(desk, page) → { toggle(id), has(id), any(), leave(id) → may it go?, drop(id), stand() }
//   page: { win(id): its window's record, name(id), visible(id), busy(id), front(): id, free(id): its review has ended }
import { boxCss, boxOf, elShort, frameAsk, h, isDrag, short } from '../pointlib.js';
import { pointPage } from '../pointpage.js';
import { micAvailable, onVoice, startListening, stopListening, voice } from '../voice.js';
import { glyph } from './icons.js';
import { talkFor } from './kriya/talk.js';

const MAX = 40; // server/review.ts cleanPins
const SHOTS = 4; // server/osreview.ts MAX_SHOTS
const NEAR = 240; // px: in something smaller a pin keeps its share of the size, in something larger its distance from the edge
const DAY = 86_400_000;
const calls = { keep: 1500, back: 1500, snapshot: 8000, show: 2500, turn: 4000 };

let css = null;
function styles() {
  if (css) return;
  css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: new URL('./pointnotes.css', import.meta.url).href });
  document.head.append(css);
}
const sign = (name) => {
  const s = h('span', { class: 'pn-ic', 'aria-hidden': 'true' });
  s.innerHTML = glyph(name); // our own shapes
  return s;
};
const many = (n) => `${n} comment${n === 1 ? '' : 's'}`;

export function makePointNotes(desk, page) {
  const on = new Map(); // window id → its review
  styles();

  /** Yes to throwing the comments away? The careful answer has the focus. */
  const question = (n, name) => new Promise((ok) => {
    let yes = false;
    const stay = h('button', { type: 'button', class: 'btn', autofocus: true, onclick: () => close() }, 'Keep commenting');
    const go = h('button', { type: 'button', class: 'btn pn-bad', onclick: () => ((yes = true), close()) }, `Discard ${many(n)}`);
    const body = h('div', { class: 'pn-ask' }, h('p', {}, `Your ${many(n)} on ${name} ${n === 1 ? 'has' : 'have'} not been sent.`), h('div', { class: 'pn-ask-go' }, stay, go));
    const close = desk.dialog(body, { title: 'Leave without sending?' });
    body.closest('dialog').addEventListener('close', () => ok(yes));
    stay.focus();
  });

  function review(id) {
    const w = page.win(id);
    const name = page.name(id);
    const spot = w.panel?.point?.() ?? null; // { el, item? } a tool's page, { el, canvas: { id, version } } one on the Whiteboard
    const el = spot?.el ?? w.frame ?? w.body;
    const item = spot?.canvas ?? null;
    let readable = null; // null: not known yet, false: its page can't be asked
    let turns = null; // 'slide', 'sheet'
    let pins = []; // { key, x, y, box, note, spoken, el, where, ref, at: [x, y] in it, was: its size, seen }
    let open = null; // the pin whose comment box is open
    let sending = false;
    let sendId = null;
    let over = false;
    let muted = false;

    // ---- asking the page
    const line = el.tagName === 'IFRAME' && !w.tell ? frameAsk(() => el.contentWindow) : null;
    let quiet = []; // what can't be reached while the review is on
    const free = (f) => {
      quiet.forEach((x) => (x.inert = false));
      try {
        return f();
      } finally {
        quiet.forEach((x) => (x.inert = true));
      }
    };
    const own = !line && !w.tell ? pointPage({ root: el, free }) : null;
    async function ask(op, body = {}) {
      const ms = calls[op] ?? 900;
      const r = await Promise.race([line ? line.ask(op, body, ms) : w.tell ? w.point(op, body) : own(op, body).catch((e) => (console.warn(e), null)), new Promise((ok) => setTimeout(() => ok(null), ms))]);
      return r?.error ? null : r;
    }

    // ---- what is drawn
    const marks = h('div', { class: 'pn-marks' });
    const cross = h('div', { class: 'pn-cross', hidden: true });
    const rubber = h('div', { class: 'pn-box pn-rubber', hidden: true });
    const help = h('p', { class: 'pn-sr', id: `pn-help-${id.replace(/\W/g, '-')}` }, 'The arrow keys move the cross, with Shift in small steps. Enter puts a comment there. Page Up and Page Down scroll. Escape leaves.');
    const layer = h('div', { class: 'pn-layer', tabindex: '0', role: 'application', 'aria-label': `${name}: point at a place to comment on it`, 'aria-describedby': help.id }, rubber, cross, marks);
    const cover = h('div', { class: 'pn' }, layer, help);
    const says = h('span', { class: 'pn-says', role: 'status' });
    const chips = h('span', { class: 'pn-chips', role: 'group', 'aria-label': 'Comments' });
    const turner = h('span', { class: 'pn-turn', role: 'group', hidden: true });
    const cancel = h('button', { type: 'button', class: 'btn pn-cancel', onclick: () => void leave() }, 'Cancel');
    const send = h('button', { type: 'button', class: 'btn pn-send', onclick: () => void sendAll() });
    const bar = h('div', { class: 'pn-bar', role: 'group', 'aria-label': `Comments on ${name}` }, h('div', { class: 'pn-row' }, chips, says, turner), h('div', { class: 'pn-go' }, cancel, send));
    const box = h('div', { class: 'pn-note', role: 'dialog', hidden: true });
    cover.append(box);

    const say = (t) => says.textContent !== t && (says.textContent = t);
    const hint = () => (readable === false ? 'This page can’t be read: pins go by position.' : pins.length ? '' : 'Tap where something should change.');
    const written = () => pins.filter((p) => p.note.trim());

    // ---- drafts: a page that is loaded again has them back
    const draft = `kriya-point:${id}:${item ? `${item.id}:${item.version}` : w.path ?? ''}`;
    const keep = () => {
      sendId = null;
      try {
        const list = written();
        if (list.length) sessionStorage.setItem(draft, JSON.stringify({ at: Date.now(), pins: list }));
        else sessionStorage.removeItem(draft);
      } catch {}
    };
    try {
      const d = JSON.parse(sessionStorage.getItem(draft));
      if (Date.now() - d.at < DAY) pins = d.pins.filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y) && typeof p.note === 'string').map((p) => ({ ...p, key: crypto.randomUUID() }));
    } catch {}

    // ---- pins
    const size = () => ({ w: layer.clientWidth, h: layer.clientHeight });
    const inside = (p) => ({ x: Math.max(0, Math.min(size().w - 1, p.x)), y: Math.max(0, Math.min(size().h - 1, p.y)) });
    async function look(p) {
      const r = await ask('probe', { points: [{ x: p.box ? p.box.x : p.x, y: p.box ? p.box.y : p.y, box: p.box, key: p.key }] });
      const res = r?.results?.[0];
      if (r) (readable = true), (turns = r.turn ?? null);
      else if (readable === null) readable = false;
      if (!pins.includes(p)) return;
      if (res) {
        const at = res.rect ?? res.el?.rect;
        Object.assign(p, { el: res.el ?? null, inside: res.inside ?? [], where: res.where ?? '', ref: res.ref ?? null, at: at ? [p.x - at.x, p.y - at.y] : null, was: at ? [at.w, at.h] : null });
        keep();
      }
      draw();
    }
    function add(at, b = null) {
      if (sending) return;
      shut();
      if (pins.length >= MAX) return say(`That is the most: ${MAX}. Send these first.`);
      const p = { key: crypto.randomUUID(), x: Math.round(at.x), y: Math.round(at.y), box: b, note: '', spoken: false, el: null, inside: [], where: '', ref: null, at: null, was: null, seen: true };
      pins.push(p);
      edit(p);
      void look(p);
    }
    function remove(p, focus = true) {
      const i = pins.indexOf(p);
      if (i < 0) return;
      if (open === p) hush(), (open = null);
      pins.splice(i, 1);
      keep();
      draw();
      if (focus) say(`Comment ${i + 1} deleted.`), layer.focus({ preventScroll: true });
    }
    function moveTo(p, at) {
      const to = inside(at);
      if (p.box) p.box = { ...p.box, x: p.box.x + Math.round(to.x - p.x), y: p.box.y + Math.round(to.y - p.y) };
      Object.assign(p, { x: Math.round(to.x), y: Math.round(to.y), at: null });
      draw();
    }
    /** Where the pins are now: the page was scrolled, has another size or changed by itself. */
    let following = null;
    let again = false;
    function follow() {
      if (following) return (again = true), following;
      following = (async () => {
        do {
          again = false;
          const list = pins.filter((p) => p.at && p !== dragged?.pin);
          if (!list.length || readable === false) break;
          const r = await ask('locate', { keys: list.map((p) => ({ key: p.key, path: p.el?.path ?? '', ref: p.ref, at: p.at })) });
          if (!r?.rects) break;
          list.forEach((p, i) => {
            const now = r.rects[i];
            if (!now || !p.at) return; // it is gone from the page: the pin stays where it was
            if (now.away) return void (p.seen = false);
            const part = (off, was, is) => (was > 0 && was <= NEAR ? (off * is) / was : is < was ? Math.min(off, is) : off);
            const [x, y] = [now.x + part(p.at[0], p.was[0], now.w), now.y + part(p.at[1], p.was[1], now.h)];
            if (p.box) p.box = { ...p.box, x: Math.round(x), y: Math.round(y) };
            Object.assign(p, { x: Math.round(x), y: Math.round(y), seen: now.seen !== false });
          });
          draw();
        } while (again && !over);
      })().finally(() => (following = null));
      return following;
    }

    // ---- the comment box
    const mine = () => voice.state !== 'idle' && voice.target?.pin && voice.target.pin === open;
    const hush = () => mine() && voice.state === 'rec' && void stopListening(false);
    /** Closes the box; a pin without a word goes. */
    function shut(focus = false) {
      const p = open;
      if (!p) return;
      hush();
      open = null;
      if (!p.note.trim()) remove(p, false);
      draw();
      if (focus) (marks.querySelector(`[data-key="${p.key}"]`) ?? layer).focus({ preventScroll: true });
    }
    let field = null;
    let words = null; // what is heard, while it is said
    let mic = null;
    function edit(p) {
      if (open && open !== p) shut();
      open = p;
      const n = pins.indexOf(p) + 1;
      field = h('textarea', { class: 'pn-text', rows: '3', maxlength: '2000', placeholder: 'What should change here?', 'aria-label': `Comment ${n}` });
      field.value = p.note;
      field.addEventListener('input', () => {
        p.note = field.value;
        if (!p.note.trim()) p.spoken = false;
        keep();
        drawBar();
      });
      field.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        shut(true);
      });
      words = h('p', { class: 'pn-heard', hidden: true, 'aria-live': 'polite' });
      mic = h('button', { type: 'button', class: 'icon-btn pn-mic', onclick: () => talk(p) });
      mic.append(sign('mic'));
      const bin = h('button', { type: 'button', class: 'icon-btn', title: 'Delete', 'aria-label': `Delete comment ${n}`, onclick: () => remove(p) }, sign('trash-2'));
      box.setAttribute('aria-label', `Comment ${n}`);
      box.replaceChildren(h('p', { class: 'pn-under' }), field, words, h('div', { class: 'pn-tools' }, mic, bin, h('span', { class: 'sp' }), h('button', { type: 'button', class: 'btn pn-done', onclick: () => shut(true) }, 'Done')));
      box.hidden = false;
      drawMic();
      draw();
      field.focus({ preventScroll: true });
    }
    // By voice: the words go into the comment, through Kriya's own voice notes (web/voice.js).
    function talk(p) {
      if (mine()) return void (voice.state === 'rec' && stopListening(true));
      if (voice.state !== 'idle') return;
      void startListening({
        label: `Comment ${pins.indexOf(p) + 1}`, kind: 'item', pin: p,
        deliver: (text) => {
          if (!pins.includes(p) || over) return '';
          p.note = [p.note.trim(), text].filter(Boolean).join(' ');
          p.spoken = true;
          if (open === p) (field.value = p.note), field.focus({ preventScroll: true });
          keep();
          draw();
          return `Added to comment ${pins.indexOf(p) + 1}`;
        },
      }, '');
    }
    function drawMic() {
      if (!open || !mic) return;
      const rec = mine() && voice.state === 'rec';
      const busy = mine() && !rec;
      const label = !micAvailable() ? 'The microphone is not available here' : rec ? 'Stop and keep what I said' : 'Say it';
      mic.title = label;
      mic.setAttribute('aria-label', label);
      mic.setAttribute('aria-pressed', String(rec));
      mic.disabled = !micAvailable() || busy || (voice.state !== 'idle' && !mine());
      words.hidden = !rec && !busy;
      const t = rec ? voice.live || 'Listening…' : busy ? 'Writing it down…' : '';
      if (words.textContent !== t) words.textContent = t;
      stand();
    }
    const offVoice = onVoice(drawMic);

    // ---- drawing
    let bare = '';
    function draw() {
      if (over) return;
      const had = marks.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      const now = JSON.stringify(pins.map((p) => [p.key, p.x, p.y, p.box, p.seen, p === open, !!p.note, !!p.el]));
      if (now !== bare) {
        bare = now;
        marks.replaceChildren(...pins.flatMap((p, i) => {
          if (!p.seen) return [];
          const b = h('button', { type: 'button', class: `pn-pin${p === open ? ' active' : ''}`, 'data-key': p.key, 'aria-label': `Comment ${i + 1}${p.el || p.where ? ` on ${p.where || elShort(p.el)}` : ''}: ${p.note || 'empty'}. Enter opens it, the arrow keys move it, Delete removes it.`, title: p === open ? null : short(p.note, 200) || null }, String(i + 1));
          Object.assign(b.style, { left: `${p.x}px`, top: `${p.y}px` });
          const frame = p.box && h('div', { class: 'pn-box' });
          if (frame) Object.assign(frame.style, boxCss(p.box));
          return [frame, b].filter(Boolean);
        }));
        if (had) marks.querySelector(`[data-key="${had}"]`)?.focus({ preventScroll: true });
      }
      const under = open ? open.where || (open.el ? elShort(open.el) : '') : '';
      const u = box.querySelector('.pn-under');
      if (u && u.textContent !== under) u.textContent = under;
      if (!open) box.hidden = true;
      drawBar();
      stand();
    }
    let chipKey = '';
    function drawBar() {
      const n = written().length;
      const key = JSON.stringify(pins.map((p) => [p.key, !!p.note.trim(), p.seen, p === open]));
      if (key !== chipKey) {
        chipKey = key;
        const had = chips.contains(document.activeElement) ? document.activeElement.dataset.key : null;
        chips.replaceChildren(...pins.map((p, i) => h('button', { type: 'button', class: `pn-chip${p === open ? ' active' : ''}${p.seen ? '' : ' away'}`, 'data-key': p.key, 'aria-label': `Comment ${i + 1}${p.seen ? '' : ', out of view: shows it'}`, onclick: () => void reach(p) }, String(i + 1))));
        if (had) chips.querySelector(`[data-key="${had}"]`)?.focus({ preventScroll: true });
      }
      send.disabled = !n || sending;
      const label = sending ? 'Sending…' : `Send all (${n})`;
      if (send.textContent !== label) send.textContent = label;
      cancel.disabled = sending;
      turner.hidden = !turns;
      if (turns && !turner.children.length) for (const [by, ic, t] of [[-1, 'chevron-left', 'Previous'], [1, 'chevron-right', 'Next']]) turner.append(h('button', { type: 'button', class: 'icon-btn', title: `${t} ${turns}`, 'aria-label': `${t} ${turns}`, onclick: () => void turn(by) }, sign(ic)));
      if (!sending && (hint() || !pins.length)) say(hint());
      else if (says.textContent === 'Tap where something should change.') say('');
    }
    const turn = async (by) => (shut(), await ask('turn', { by }), await follow());
    async function reach(p) {
      if (!p.seen) await ask('show', { key: p.key, path: p.el?.path ?? '', ref: p.ref }), await follow();
      edit(p);
    }
    /** Everything in its place: the layer over the app's page, the comment box beside its pin and never off the screen. */
    function stand() {
      if (over || !el.isConnected) return;
      const o = w.el.getBoundingClientRect();
      const put = (x, r, from) => Object.assign(x.style, { left: `${r.left - from.left}px`, top: `${r.top - from.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      const b = w.body.getBoundingClientRect();
      put(cover, b, o);
      const f = el.getBoundingClientRect();
      put(layer, f, b);
      // Kriya's small window lies over the end of the bar, perhaps: the buttons keep clear of it.
      const her = desk.phone ? null : desk.room.over;
      const r = bar.getBoundingClientRect();
      const hit = her && her.x < r.right && her.x + her.w > r.left && her.y < r.bottom && her.y + her.h > r.top;
      const [left, right] = hit ? [Math.max(0, her.x - r.left), Math.max(0, r.right - her.x - her.w)] : [0, 0];
      bar.style.paddingRight = hit && left >= right ? `${r.right - her.x + 8}px` : '';
      bar.style.paddingLeft = hit && left < right ? `${her.x + her.w - r.left + 8}px` : '';
      if (!open || box.hidden) return;
      const vv = window.visualViewport;
      const see = vv ? { l: vv.offsetLeft, t: vv.offsetTop, r: vv.offsetLeft + vv.width, b: vv.offsetTop + vv.height } : { l: 0, t: 0, r: innerWidth, b: innerHeight }; // what a phone's keyboard leaves
      const room = { l: Math.max(b.left, see.l) + 8, t: Math.max(b.top, see.t) + 8, r: Math.min(b.right, see.r) - 8, b: Math.min(b.bottom, see.b) - 8 };
      const [px, py] = [f.left + open.x, f.top + open.y];
      if (her && her.y < room.b && her.y + her.h > room.t) {
        if (her.x > px && her.x < room.r) room.r = her.x - 8;
        else if (her.x + her.w < px && her.x + her.w > room.l) room.l = her.x + her.w + 8;
      }
      const [bw, bh] = [box.offsetWidth, box.offsetHeight];
      const mid = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      let x = px + 26;
      let y = py - 22;
      if (x + bw > room.r) x = px - 26 - bw;
      if (x < room.l) (x = px - bw / 2), (y = py + 24 + bh > room.b && py - 24 - bh > room.t ? py - 24 - bh : py + 24);
      Object.assign(box.style, { left: `${Math.round(mid(x, room.l, room.r - bw) - b.left)}px`, top: `${Math.round(mid(y, room.t, room.b - bh) - b.top)}px` });
    }

    // ---- the pointer and the keys
    const point = (e) => {
      const r = layer.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    let down = null; // { id, touch, x, y, last, moved }
    let dragged = null; // { pin, dx, dy, moved }
    let by = null; // { x, y, dx, dy } to scroll at the next picture
    function scroll(x, y, dx, dy, same = false) {
      if (by) return void ((by.dx += dx), (by.dy += dy));
      by = { x, y, dx, dy, same };
      requestAnimationFrame(() => {
        const s = by;
        by = null;
        void ask('scroll', s).then(follow);
      });
    }
    layer.addEventListener('pointerdown', (e) => {
      if (e.button || !e.isPrimary || sending) return;
      e.preventDefault();
      const at = point(e);
      const pin = pins.find((p) => p.key === e.target.closest?.('.pn-pin')?.dataset.key);
      if (pin) dragged = { pin, dx: pin.x - at.x, dy: pin.y - at.y, moved: false, from: at };
      else down = { touch: e.pointerType === 'touch', x: at.x, y: at.y, last: at, moved: false };
      cross.hidden = true;
      layer.setPointerCapture(e.pointerId);
    });
    layer.addEventListener('pointermove', (e) => {
      const at = point(e);
      if (dragged) {
        dragged.moved ||= isDrag(at, dragged.from) || Math.hypot(at.x - dragged.from.x, at.y - dragged.from.y) > 6;
        if (dragged.moved) moveTo(dragged.pin, { x: at.x + dragged.dx, y: at.y + dragged.dy });
      } else if (down) {
        down.moved ||= isDrag(at, down);
        if (!down.moved) return;
        if (down.touch) scroll(down.x, down.y, down.last.x - at.x, down.last.y - at.y, down.goes), (down.goes = true); // a finger scrolls, as everywhere
        else (rubber.hidden = false), Object.assign(rubber.style, boxCss(boxOf(down, at)));
        down.last = at;
      }
    });
    const up = (e) => {
      const at = point(e);
      const [d, g] = [down, dragged];
      down = dragged = null;
      rubber.hidden = true;
      if (g) {
        if (g.moved) void look(g.pin), keep();
        else if (e.type === 'pointerup') edit(g.pin);
      } else if (d && e.type === 'pointerup') {
        if (!d.moved) add(at);
        else if (!d.touch) {
          const b = boxOf(d, inside(at));
          add(b, b);
        }
      }
    };
    layer.addEventListener('pointerup', up);
    layer.addEventListener('pointercancel', up);
    cover.addEventListener('contextmenu', (e) => !box.contains(e.target) && e.preventDefault());
    cover.addEventListener('pointerdown', (e) => e.target === cover && (e.preventDefault(), say(item ? 'Only the page itself takes comments here.' : ''))); // beside the page, on the Whiteboard's own bars
    layer.addEventListener('wheel', (e) => {
      e.preventDefault();
      const k = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? size().h : 1;
      const at = point(e);
      scroll(at.x, at.y, (e.shiftKey ? e.deltaY : e.deltaX) * k, e.shiftKey ? 0 : e.deltaY * k);
    }, { passive: false });
    // Pressed by a screen reader: no pointer goes with it.
    marks.addEventListener('click', (e) => {
      const pin = !e.detail && pins.find((p) => p.key === e.target.closest('.pn-pin')?.dataset.key);
      if (pin) edit(pin);
    });
    let at = null; // the cross, for the keyboard
    layer.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const n = e.shiftKey ? 4 : 24;
      const d = { ArrowRight: [n, 0], ArrowLeft: [-n, 0], ArrowDown: [0, n], ArrowUp: [0, -n] }[e.key];
      const pin = pins.find((p) => p.key === e.target.dataset?.key);
      const { w: W, h: H } = size();
      if (pin) {
        if (d) moveTo(pin, { x: pin.x + d[0], y: pin.y + d[1] }), clearTimeout(pin.later), (pin.later = setTimeout(() => (void look(pin), keep()), 250));
        else if (e.key === 'Delete' || e.key === 'Backspace') remove(pin);
        else if (e.key === 'Enter') edit(pin);
        else return;
      } else if (e.target !== layer) return;
      else if (d) {
        at = inside(at ? { x: at.x + d[0], y: at.y + d[1] } : { x: W / 2, y: H / 2 });
        cross.hidden = false;
        Object.assign(cross.style, { left: `${at.x}px`, top: `${at.y}px` });
        clearTimeout(cross.t);
        cross.t = setTimeout(async () => {
          const r = (await ask('probe', { points: [{ x: at.x, y: at.y }] }))?.results?.[0];
          if (r && !over && !open) say(r.where || elShort(r.el));
        }, 250);
      } else if (e.key === 'Enter') add(at ?? { x: W / 2, y: H / 2 });
      else if (e.key === 'PageDown' || e.key === 'PageUp') scroll(at?.x ?? W / 2, at?.y ?? H / 2, 0, (e.key === 'PageDown' ? 0.8 : -0.8) * H);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    layer.addEventListener('blur', () => (cross.hidden = true));

    // ---- sending
    async function sendAll() {
      if (sending) return;
      if (mine() && voice.state === 'rec') await stopListening(true);
      for (let n = 0; mine() && n < 150; n++) await new Promise((r) => setTimeout(r, 100)); // the last words are still being written down
      shut();
      const list = written();
      if (!list.length || over) return;
      pins = list;
      sending = true;
      say('');
      draw();
      try {
        await (item ? sendPage(list) : sendApp(list));
        sessionStorage.removeItem(draft);
        end();
        desk.toast(`Sent to Kriya: ${many(list.length)} on ${name}.`);
      } catch (e) {
        desk.toast(`Not sent. ${e.status ? e.message : 'Kriya didn’t answer. Your comments are still here: try again.'}`);
      } finally {
        sending = false;
        if (!over) drawBar();
      }
    }
    const told = (p, n) => ({ n, note: p.note.trim(), spoken: p.spoken, x: p.box ? p.box.x : p.x, y: p.box ? p.box.y : p.y, box: p.box, el: p.el, inside: p.inside, where: p.where });
    const view = (v) => ({ ...size(), sx: 0, sy: 0, dark: desk.theme === 'dark', ...v, dpr: Math.min(2, v?.dpr ?? devicePixelRatio ?? 1) });
    /** A page on the Whiteboard: today's review of a canvas item, with its id and version. */
    async function sendPage(list) {
      await follow();
      const snap = readable === false ? null : await ask('snapshot');
      await desk.api(`/api/canvas/${item.id}/review`, { body: { version: item.version, pins: list.map((p, i) => told(p, i + 1)), viewport: view(snap?.viewport), snapshot: snap?.html ? { html: snap.html, path: snap.path } : null, elements: list.some((p) => p.el) } });
    }
    async function sendApp(list) {
      const out = [];
      const shots = [];
      let vp = null;
      if (readable !== false) {
        await ask('keep');
        try {
          await follow();
          for (let left = list; left.length && shots.length < SHOTS;) {
            let now = left.filter((p) => p.seen);
            if (!now.length) {
              await ask('show', { key: left[0].key, path: left[0].el?.path ?? '', ref: left[0].ref });
              await follow();
              now = left.filter((p) => p.seen);
            }
            if (!now.length) (now = [left[0]]), out.push([left[0], { ...told(left[0], list.indexOf(left[0]) + 1), hidden: true }]);
            else {
              const snap = await ask('snapshot');
              if (!snap?.html) break;
              vp ??= snap.viewport;
              shots.push({ html: snap.html, path: snap.path, viewport: snap.viewport });
              for (const p of now) out.push([p, { ...told(p, list.indexOf(p) + 1), shot: shots.length }]);
            }
            left = left.filter((p) => !now.includes(p));
          }
        } finally {
          await ask('back');
          await follow();
        }
      }
      for (const p of list) if (!out.some(([x]) => x === p)) out.push([p, { ...told(p, list.indexOf(p) + 1), ...(p.seen ? {} : { hidden: true }) }]);
      sendId ??= crypto.randomUUID(); // tried again it is the same message
      const body = { id: sendId, app: id, file: w.path ?? null, title: w.file || null, item: spot?.item ?? null, pins: out.map(([, p]) => p).sort((a, b) => a.n - b.n), viewport: view(vp), shots, elements: list.some((p) => p.el) };
      await desk.api('/api/os/review', { body });
    }

    // ---- on and off
    /** What is not under the layer's page is out of reach too; a page in a frame stays askable, but the keyboard is kept out. */
    function still() {
      if (el.tagName !== 'IFRAME') quiet = [el];
      else for (let x = el; x !== w.body && x.parentElement; x = x.parentElement) quiet.push(...[...x.parentElement.children].filter((y) => y !== x && !y.inert));
      quiet.forEach((x) => (x.inert = true));
      if (el.tagName === 'IFRAME') el.tabIndex = -1, document.activeElement === el && el.blur();
    }
    function end() {
      if (over) return;
      hush();
      over = true;
      on.delete(id);
      clearInterval(timer);
      offVoice?.();
      offRoom();
      line?.close();
      sized.disconnect();
      removeEventListener('resize', stand);
      window.visualViewport?.removeEventListener('resize', stand);
      window.visualViewport?.removeEventListener('scroll', stand);
      el.removeEventListener('load', loaded);
      quiet.forEach((x) => (x.inert = false));
      el.removeAttribute('tabindex');
      cover.remove();
      bar.remove();
      w.el.classList.remove('pointing');
      button(id)?.setAttribute('aria-pressed', 'false');
      if (muted && ![...on.values()].length) talkFor(desk).mute(false);
      w.panel?.hold?.(false);
      page.free(id);
    }
    /** → may it go? */
    async function leave() {
      if (sending) return false;
      hush();
      const n = written().length;
      if (n && !(await question(n, name))) return (open ? field : layer).focus({ preventScroll: true }), false;
      try {
        sessionStorage.removeItem(draft);
      } catch {}
      end();
      if (w.el.isConnected) button(id)?.focus({ preventScroll: true });
      return true;
    }
    function loaded() {
      // The app loaded its page again by itself: what the pins point at is found by its path.
      readable = null;
      void ask('probe', { points: [] }).then((r) => ((readable = !!r), follow(), drawBar()));
    }

    w.panel?.hold?.(true);
    still();
    w.el.classList.add('pointing');
    w.el.append(cover, bar);
    button(id)?.setAttribute('aria-pressed', 'true');
    const sized = new ResizeObserver(() => (stand(), void follow()));
    sized.observe(w.body);
    if (el !== w.body) sized.observe(el);
    sized.observe(bar);
    addEventListener('resize', stand);
    window.visualViewport?.addEventListener('resize', stand);
    window.visualViewport?.addEventListener('scroll', stand);
    el.addEventListener('load', loaded);
    const offRoom = desk.on('room', stand);
    const timer = setInterval(() => page.visible(id) && !document.hidden && !sending && (stand(), pins.length && void follow()), 500);
    // Hands-free would take a spoken comment for something said to Kriya.
    const L = talkFor(desk).L;
    if (L.way === 'hands' && !L.muted) (muted = true), talkFor(desk).mute(true);
    draw();
    layer.focus({ preventScroll: true });
    void ask('probe', { points: [] }).then((r) => {
      if (over) return;
      readable = !!r;
      turns = r?.turn ?? null;
      drawBar();
      void follow();
    });
    return {
      leave, end,
      /** Escape: the comment box first, then review mode. */
      back: () => (open ? shut(true) : void leave()),
      el: w.el,
      stand,
    };
  }

  const button = (id) => page.win(id)?.el.querySelector('[data-win="point"]');

  function toggle(id) {
    if (on.has(id)) return void on.get(id).leave();
    const w = page.win(id);
    if (page.busy(id)) return void desk.toast(`Kriya is working in ${page.name(id)}. Point and comment when it is done, or stop the work first.`);
    void Promise.resolve(w.ready).then(() => {
      if (!on.has(id) && page.win(id) === w && page.visible(id)) on.set(id, review(id));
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
