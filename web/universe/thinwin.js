// A window without the usual frame: the phone (`"frame": "thin"` in the manifest of a tool that comes with Kriya,
// server/oswindow.ts). A thin edge, the page fills it, and the window's own buttons stand in a strip beside it that comes when
// the pointer, a finger or the keyboard is there. All of it is Kriya's: the page only says what it has to offer, as plain data,
// and is told what was pressed. So such a window is moved and closed like any other, also when its page hangs.
//
//   the page → {upa: 'window', shape?: {width, height}, controls?: [...], items?: [...], who?, near?: true | 'keys'}   (panels/tool.js passes it on)
//     a control, in the strip: { id, label, icon?, on?, off? } · { …, kind: 'range', value }
//     an item, in the window's menu: { id?, label, on? } (without id: only words)
//     who has it now: { tone: 'kriya' | 'mine' | 'free', text, id, action } (the line beside the edge; the button presses `id`)
//   → the page {upa: 'window-press', id, value?}
import { glyph } from './icons.js';
import { pull } from './windowhands.js';
import { EDGE, stripPlace } from './winrect.js';

/** The edge: 'dark' metal, or 'light' (universe.css .thin[data-metal]). */
const METAL = 'dark';
const NEAR = 64; // px around the window: the pointer is coming
const REST = 1600; // the strip stays this long after the pointer came to rest or left
const TAPPED = 4500;

const words = (v, n = 80) => (typeof v === 'string' ? v.slice(0, n) : '');
const idOf = (v) => (typeof v === 'string' && /^[\w:.-]{1,60}$/.test(v) ? v : '');
const list = (v) => (Array.isArray(v) ? v.slice(0, 50).filter((x) => x && typeof x === 'object') : []);
const pct = (v) => Math.max(0, Math.min(100, Math.round(Number(v)) || 0));
/** What the page said, checked: only what is in the list above, and proportions a screen can have. */
export function cleanInfo(d) {
  const out = {};
  if (!d || typeof d !== 'object') return out;
  const { width: w, height: h } = d.shape && typeof d.shape === 'object' ? d.shape : {};
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= 20_000 && h <= 20_000 && w / h <= 3 && h / w <= 3) out.shape = { width: w, height: h };
  if (Array.isArray(d.controls)) {
    out.controls = list(d.controls).filter((c) => idOf(c.id) && words(c.label)).slice(0, 10).map((c) => ({
      id: c.id, label: words(c.label), ...(/^[a-z0-9-]{1,30}$/.test(c.icon ?? '') ? { icon: c.icon } : {}), ...(typeof c.on === 'boolean' ? { on: c.on } : {}), ...(c.off === true ? { off: true } : {}),
      ...(c.kind === 'range' ? { kind: 'range', value: pct(c.value) } : {}),
    }));
  }
  if (Array.isArray(d.items)) out.items = list(d.items).filter((i) => words(i.label)).slice(0, 20).map((i) => ({ ...(idOf(i.id) ? { id: i.id } : {}), label: words(i.label, 160), on: i.on === true }));
  if ('who' in d) out.who = d.who && ['kriya', 'mine', 'free'].includes(d.who.tone) && words(d.who.text) && idOf(d.who.id) && words(d.who.action) ? { tone: d.who.tone, text: words(d.who.text, 60), id: d.who.id, action: words(d.who.action, 30) } : null;
  if (d.near === true || d.near === 'keys') out.near = d.near;
  return out;
}

const make = (tag, props) => Object.assign(document.createElement(tag), props);

/** o: { name, hold(e) → a pull's start/to/end, menu(x, y), fill(), focus(), press(id, value), move(dx, dy), size(n), again(): it has to be placed anew } */
export function thinWindow(el, o) {
  const bar = el.querySelector('.win-top');
  const edge = make('button', { type: 'button', className: 'thin-edge', innerHTML: '<i class="metal"></i><i class="key k1"></i><i class="key k2"></i>' });
  edge.setAttribute('aria-label', `The edge of ${o.name}`);
  edge.setAttribute('aria-description', 'Arrow keys move it, with Shift in small steps. Plus and minus change its size.');
  const own = make('span', { className: 'thin-own' });
  own.setAttribute('role', 'group');
  own.setAttribute('aria-label', 'Controls');
  const who = make('div', { className: 'thin-who', hidden: true, innerHTML: '<i></i><span role="status"></span><button type="button"></button>' });
  // A slider has no room in the strip: it opens beside it.
  const fly = make('div', { className: 'thin-fly', popover: 'auto', innerHTML: '<label></label><input type="range" min="0" max="100"><output></output>' });
  const [flyName, slider, flyValue] = fly.children;
  slider.id = `${el.id}-slider`;
  flyName.htmlFor = slider.id;
  const menuButton = bar.querySelector('[data-win="menu"]');
  const menuFace = menuButton.innerHTML;
  const menuName = menuButton.getAttribute('aria-label');
  let on = false;
  let timer = 0;
  let drawn = null;
  let controls = [];
  let items = [];

  // ---- there and away
  function near(ms = REST) {
    if (!on) return;
    clearTimeout(timer);
    el.classList.add('near');
    if (ms) timer = setTimeout(away, ms);
  }
  const away = () => {
    if ([bar, who].some((x) => x.matches(':hover, :has(:focus-visible)')) || edge.matches(':focus-visible') || fly.matches(':popover-open') || document.querySelector('.os-menu')) return near();
    el.classList.remove('near');
  };
  // Coming near is enough, but not through a window that lies over it.
  const coming = (e) => {
    if (e.pointerType === 'touch' || el.classList.contains('off')) return;
    const over = e.target.closest?.('.win');
    if (over && over !== el) return;
    const r = el.getBoundingClientRect();
    if (e.clientX > r.left - NEAR && e.clientX < r.right + NEAR && e.clientY > r.top - NEAR && e.clientY < r.bottom + NEAR) near();
  };
  el.addEventListener('pointerdown', (e) => e.pointerType === 'touch' && near(TAPPED));
  for (const x of [edge, bar, who]) x.addEventListener('focusin', () => near()), x.addEventListener('focusout', () => near());

  // ---- the edge: it moves the window; a press without moving brings the strip
  edge.addEventListener('pointerdown', (e) => {
    e.preventDefault(); // the keyboard stays where it is
    if (!e.button && !el.contains(document.activeElement)) o.focus();
    pull(e, edge, { cursor: 'grabbing', ...o.hold(e) });
  });
  edge.addEventListener('click', () => near(TAPPED));
  edge.addEventListener('dblclick', () => o.fill());
  edge.addEventListener('contextmenu', (e) => (e.preventDefault(), o.menu(e.clientX, e.clientY)));
  edge.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const n = e.shiftKey ? 4 : 20;
    const d = { ArrowRight: [n, 0], ArrowLeft: [-n, 0], ArrowDown: [0, n], ArrowUp: [0, -n] }[e.key];
    const s = { '+': 20, '=': 20, '-': -20, _: -20 }[e.key];
    if (!d && !s) return;
    e.preventDefault();
    if (d) o.move(...d);
    else o.size(s);
  });

  // ---- what the page offers
  const keyOf = ({ value, ...c }) => JSON.stringify(c); // what changes without a new button
  const now = (id) => controls.find((c) => c.id === id);
  function press(id) {
    o.press(id);
    if (el.dataset.who === 'mine') o.focus(); // who types into the phone goes on typing
  }
  function control(c) {
    const b = make('button', { type: 'button', className: 'icon-btn', title: c.label });
    b.setAttribute('aria-label', c.label);
    if (c.icon) b.innerHTML = glyph(c.icon); // our own shapes, by name
    else b.textContent = c.label.slice(0, 2);
    if (c.off) b.setAttribute('aria-disabled', 'true'); // it can be read, but does nothing
    if (c.on !== undefined) b.setAttribute('aria-pressed', String(c.on));
    if (c.kind === 'range') b.setAttribute('aria-haspopup', 'dialog');
    b.onclick = (e) => {
      if (c.off) return;
      if (c.kind === 'range') openFly(c.id, b);
      else if (e.detail) press(c.id);
      else o.press(c.id); // by the keyboard: it stays in the strip
    };
    return b;
  }
  function openFly(id, at) {
    const c = now(id);
    fly.dataset.id = id;
    flyName.textContent = c.label;
    slider.value = flyValue.value = String(c.value);
    fly.showPopover();
    const [r, f, side] = [at.getBoundingClientRect(), fly.getBoundingClientRect(), bar.dataset.side];
    const x = side === 'right' ? r.right + 12 : side === 'left' ? r.left - f.width - 12 : r.left + r.width / 2 - f.width / 2;
    const y = side === 'bottom' ? r.top - f.height - 12 : side === 'top' ? r.bottom + 12 : r.top + r.height / 2 - f.height / 2;
    Object.assign(fly.style, { left: `${Math.max(8, Math.min(x, innerWidth - f.width - 8))}px`, top: `${Math.max(8, Math.min(y, innerHeight - f.height - 8))}px` });
    slider.focus();
  }
  slider.oninput = () => ((flyValue.value = slider.value), o.press(fly.dataset.id, Number(slider.value)));
  function draw() {
    // One that stayed the same stays the same element: the keyboard stays on it.
    const had = new Map([...own.children].map((x) => [x.dataset.id, x]));
    own.replaceChildren(...controls.map((c) => {
      const key = keyOf(c);
      const was = had.get(c.id);
      if (was?.dataset.key === key) return was;
      const x = control(c);
      Object.assign(x.dataset, { id: c.id, key });
      return x;
    }));
  }
  function drawWho(w) {
    const changed = who.hidden !== !w || who.children[1].textContent !== (w?.text ?? '');
    el.dataset.who = w?.tone ?? '';
    who.hidden = !w;
    if (w) {
      if (changed) who.children[1].textContent = w.text;
      who.lastChild.textContent = w.action;
      who.lastChild.onclick = (e) => (near(TAPPED), o.press(w.id), (w.tone !== 'mine' || e.detail) && o.focus()); // taken over: the keys go to the phone
    }
    return changed;
  }
  // The arrows go along the strip, as in any bar of buttons; Escape goes back into the page.
  function keys(e) {
    if (!on || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || el.matches('.pointing, .pulled')) return;
    if (e.key === 'Escape') return e.preventDefault(), o.focus();
    if (!bar.contains(e.target)) return;
    const all = [...bar.querySelectorAll('button')].filter((b) => b.offsetWidth);
    const i = all.indexOf(e.target);
    const to = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || i < 0) return;
    e.preventDefault();
    all[(to + all.length) % all.length].focus();
  }
  for (const x of [bar, who, edge]) x.addEventListener('keydown', keys);

  function set(to) {
    if (to === on) return;
    on = to;
    el.classList.toggle('thin', on);
    el.classList.remove('near');
    menuButton.innerHTML = on ? glyph('ellipsis') : menuFace;
    menuButton.setAttribute('aria-label', on ? 'More' : menuName);
    menuButton.title = on ? 'More' : '';
    if (on) {
      el.dataset.metal = METAL;
      el.style.setProperty('--e', `${EDGE}px`);
      el.prepend(edge);
      bar.prepend(own);
      bar.after(who, fly);
      addEventListener('pointermove', coming, { passive: true });
    } else {
      for (const x of [edge, own, who, fly]) x.remove();
      bar.removeAttribute('style');
      delete bar.dataset.side;
      removeEventListener('pointermove', coming);
    }
  }

  return {
    get on() {
      return on;
    },
    /** With the thin edge, or (on a phone's screen) as any other window. */
    set,
    /** What the page has for the window's menu. */
    items: () => (on && items.length ? [...items.map((i) => ({ label: i.label, off: !i.id, ...(i.on ? { icon: 'check' } : {}), run: () => press(i.id) })), null] : []),
    told(d) {
      if (d.items) items = d.items;
      let moved = 'who' in d && drawWho(d.who);
      if (d.controls) {
        controls = d.controls;
        const key = controls.map(keyOf).join();
        if (key !== drawn) {
          const many = own.children.length;
          const at = own.contains(document.activeElement) ? document.activeElement.dataset.id : null;
          drawn = key;
          draw();
          if (at && !own.contains(document.activeElement)) own.querySelector(`[data-id="${at}"]`)?.focus();
          moved ||= many !== own.children.length;
        }
      }
      if (moved) o.again();
      if (d.near) near(TAPPED);
      if (d.near === 'keys') (own.querySelector('button') ?? bar.querySelector('button')).focus({ focusVisible: true });
    },
    near,
    close: () => set(false),
    /** r: its rectangle, area and her (Kriya's small window) in the same px. */
    stand(r, area, her) {
      if (!on) return;
      el.style.setProperty('--round', `${Math.round((Math.min(r.w, r.h) - 2 * EDGE) * 0.1)}px`);
      el.dataset.turn = r.h >= r.w ? 'up' : 'side';
      if (el.classList.contains('pulled')) return; // the strip is away
      const put = (x, box) => Object.assign(x.style, { left: `${box.x - r.x}px`, top: `${box.y - r.y}px` });
      const taken = [her];
      const notes = el.querySelector(':scope > .pn-bar'); // the comments' own bar
      if (notes) {
        const b = stripPlace(r, { long: notes.offsetWidth, thick: notes.offsetHeight }, area, taken, true);
        put(notes, b);
        taken.push(b);
      }
      let side = r.h >= r.w ? 'right' : 'bottom';
      for (let n = 0; n < 2; n++) {
        bar.dataset.side = side;
        const up = side === 'right' || side === 'left';
        const s = stripPlace(r, { long: up ? bar.offsetHeight : bar.offsetWidth, thick: up ? bar.offsetWidth : bar.offsetHeight }, area, taken);
        put(bar, s);
        bar.dataset.side = s.side;
        if (up === (s.side === 'right' || s.side === 'left') || n) {
          taken.push(s);
          break;
        }
        side = s.side; // it lies now, or stands: measured again
      }
      if (!who.hidden) put(who, stripPlace(r, { long: who.offsetWidth, thick: who.offsetHeight }, area, taken, true));
    },
  };
}
