// Tricky controls for browser_act, each with a keyboard (or script) fallback: hover-only menus walked in one go, date
// pickers (typed, set, or picked on the calendar), searchable/custom dropdowns, sliders, drag and drop, and infinite
// scroll. Each step returns one short phrase, or throws with what went wrong.
import { VIEWPORT, sleep } from './browser.mjs';
import { JS_AT, locate, locateDom } from './ground.mjs';

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const at = (f) => `${f.under || 'element'} at (${Math.round(f.x)},${Math.round(f.y)})${f.via === 'dom' ? ' [dom]' : ''}`;

async function find(tab, target, opts = {}) {
  // controls first, then any element by its text (a menu <li>, a draggable card)
  const f = (await locate(tab, target, opts)) ?? (await locate(tab, target, { ...opts, text: true }));
  if (!f) throw new Error(`not found on screen: "${clip(target, 80)}" (scroll, or describe it by its visible text)`);
  if (!f.inView) throw new Error(`"${clip(target, 80)}" is off screen; scroll first`);
  return f;
}

/** Move the mouse in small steps (menus that close when the pointer leaves them see a real path). */
async function glide(tab, x, y, steps = 8) {
  const [x0, y0] = tab.pointer ?? [x, y];
  for (let i = 1; i <= steps; i++) await tab.hover(x0 + ((x - x0) * i) / steps, y0 + ((y - y0) * i) / steps);
  tab.pointer = [x, y];
}

/** Wait up to `ms` for a description to be on screen (DOM match, visible). */
async function appears(tab, target, ms = 1500) {
  const end = Date.now() + ms;
  do {
    const d = (await locateDom(tab, target, { scroll: false }).catch(() => []))[0] ?? (await locateDom(tab, target, { scroll: false, text: true }).catch(() => []))[0];
    if (d?.inView && d.score >= 40) return { ...d, via: 'dom' };
    await sleep(150);
  } while (Date.now() < end);
  return null;
}

// In the page: fire the events a script-driven menu listens to, on the element at a point.
const JS_ENTER = `(([x, y]) => { const e = document.elementFromPoint(x, y); if (!e) return false;
  for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']) e.dispatchEvent(new MouseEvent(t, { bubbles: !/enter/.test(t), clientX: x, clientY: y }));
  (e.closest('a,button,[role=menuitem],[tabindex],li') || e).focus?.(); return true; })`;

/**
 * A menu path: hover (or open) each item and click the last one, in one go, keeping the menu open between them.
 * Each item that doesn't open the next one is tried with a click, then script events (mouseenter), then the keyboard
 * (focus + ArrowDown / ArrowRight / Enter).
 */
export async function menuPath(tab, items, mark) {
  const done = [];
  let f = await find(tab, items[0]);
  for (let i = 0; i < items.length; i++) {
    const last = i === items.length - 1;
    mark({ kind: last ? 'click' : 'find', text: items[i], x: f.x, y: f.y, box: f.box, via: f.via });
    if (last) {
      await glide(tab, f.x, f.y, 4);
      const under = (await tab.js(JS_AT, [f.x, f.y]).catch(() => '')) || f.under;
      await tab.mouse(f.x, f.y);
      await tab.settle(500);
      done.push(`clicked ${at({ ...f, under })}`);
      break;
    }
    await glide(tab, f.x, f.y, 4);
    let next = await appears(tab, items[i + 1], 900);
    let how = 'hovered';
    if (!next) { await tab.mouse(f.x, f.y); tab.pointer = [f.x, f.y]; next = await appears(tab, items[i + 1], 900); how = 'clicked'; }
    if (!next) { await tab.js(JS_ENTER, [f.x, f.y]).catch(() => {}); next = await appears(tab, items[i + 1], 700); how = 'opened (script)'; }
    for (const k of ['ArrowDown', 'ArrowRight', 'Enter']) {
      if (next) break;
      await tab.js(JS_ENTER, [f.x, f.y]).catch(() => {});
      await tab.key(k);
      next = await appears(tab, items[i + 1], 600);
      how = `opened (keyboard ${k})`;
    }
    if (!next) throw new Error(`${how} ${at(f)} but "${clip(items[i + 1], 60)}" did not appear`);
    done.push(`${how} ${at(f)}`);
    // Into the submenu without leaving the open item: to its edge nearest the next one, across to the next one's edge
    // (a dropdown below, a flyout beside), then onto it.
    const edge = (b, x, y) => [Math.min(Math.max(x, b[0] + 2), b[2] - 2), Math.min(Math.max(y, b[1] + 2), b[3] - 2)];
    if (f.box) await glide(tab, ...edge(f.box, next.x, next.y), 3);
    if (next.box) await glide(tab, ...edge(next.box, ...tab.pointer), 3);
    f = next;
  }
  return done.join(', ');
}

// ---------------------------------------------------------------- dates

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const monthOf = (s) => { const i = MONTHS.findIndex((m) => m.startsWith(String(s).toLowerCase().slice(0, 3))); return i < 0 ? null : i + 1; };

/** "15/08/1990", "1990-08-15", "15 Aug 1990", "Aug 15, 1990", "15-Aug-1990" → {y, m, d}, or null. Numbers are day
 *  first (dd/mm/yyyy) unless that can't be (13/…), or ISO (yyyy-mm-dd). */
export function parseDate(s) {
  s = String(s).trim().replace(/(\d)(st|nd|rd|th)\b/gi, '$1');
  let m;
  const ok = (y, mo, d) => (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 1000 ? { y, m: mo, d } : null);
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) return ok(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) return +m[2] > 12 ? ok(+m[3], +m[1], +m[2]) : ok(+m[3], +m[2], +m[1]);
  if ((m = s.match(/^(\d{1,2})[\s-]+([a-z]{3,})\.?[\s,-]+(\d{4})$/i)) && monthOf(m[2])) return ok(+m[3], monthOf(m[2]), +m[1]);
  if ((m = s.match(/^([a-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})$/i)) && monthOf(m[1])) return ok(+m[3], monthOf(m[1]), +m[2]);
  return null;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');
/** Format a date the way a field asks for it (its placeholder or pattern, e.g. "DD/MM/YYYY", "dd-mmm-yyyy"). */
export function formatDate(dt, hint) {
  const h = String(hint || '').toLowerCase();
  const sep = (h.match(/[a-z]+([/.\- ])[a-z]+/) || [])[1] ?? '/';
  const mon = /mmm/.test(h) ? MONTHS[dt.m - 1].slice(0, 3).replace(/^./, (c) => c.toUpperCase()) : pad(dt.m);
  if (/^y/.test(h)) return [dt.y, mon, pad(dt.d)].join(sep);
  if (/^m/.test(h)) return [mon, pad(dt.d), dt.y].join(sep);
  return [pad(dt.d), mon, dt.y].join(sep);
}

// In the page: what kind of control is at a point (for "set X to Y").
const JS_KIND = `(([x, y]) => { let e = document.elementFromPoint(x, y); if (!e) return null;
  const lab = e.closest('label'); if (lab && lab.control) e = lab.control;
  const near = (sel) => e.matches?.(sel) ? e : e.closest(sel) || e.querySelector?.(sel) || (e.parentElement?.querySelectorAll(sel).length === 1 ? e.parentElement.querySelector(sel) : null);
  const combo = e.closest('[role=combobox],[aria-haspopup=listbox],[aria-autocomplete=list],[aria-autocomplete=both]');
  if (combo && combo.tagName !== 'SELECT') return { kind: 'combo' };
  const inp = near('input,select,textarea,[role=slider],[role=combobox],[role=listbox],[contenteditable=true]');
  if (!inp) return { kind: 'other' };
  const t = (inp.type || '').toLowerCase(), r = (inp.getAttribute('role') || '').toLowerCase();
  const hint = [inp.placeholder, inp.getAttribute('pattern'), inp.getAttribute('data-date-format'), inp.getAttribute('aria-label'), inp.title, inp.name, inp.id, inp.labels?.[0]?.innerText].filter(Boolean).join(' ');
  const b = inp.getBoundingClientRect();
  const kind = t === 'range' || r === 'slider' ? 'slider' : inp.tagName === 'SELECT' ? 'select' : /^(date|datetime-local|month|week|time)$/.test(t) ? 'native-date'
    : r === 'combobox' || r === 'listbox' ? 'combo' : /date|dob|birth|dd.?mm|mm.?dd|yyyy/i.test(hint) || /date|picker|calendar/i.test(inp.className + ' ' + (inp.parentElement?.className || '')) ? 'date' : 'text';
  return { kind, type: t, readOnly: !!inp.readOnly, hint, value: inp.value ?? inp.getAttribute('aria-valuenow'), box: [b.left, b.top, b.right, b.bottom],
    min: inp.min ?? inp.getAttribute('aria-valuemin'), max: inp.max ?? inp.getAttribute('aria-valuemax') }; })`;

// In the page: set the value of the field at a point as a user would (the framework's setter, input + change).
const JS_SETVAL = `(([x, y, v]) => { let e = document.elementFromPoint(x, y); const lab = e?.closest('label'); if (lab?.control) e = lab.control;
  const inp = e?.matches?.('input,textarea,select') ? e : e?.closest('input,textarea,select') || e?.querySelector?.('input,textarea,select') || (e?.parentElement?.querySelectorAll('input,select').length === 1 ? e.parentElement.querySelector('input,select') : null);
  if (!inp) return null; inp.focus();
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(inp), 'value')?.set; set ? set.call(inp, v) : (inp.value = v);
  inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); return inp.value; })`;

// In the page: the open calendar: its "Month Year" title, prev/next buttons, month/year selects, and the day cells.
const JS_CAL = `((want) => {
  const MON = ${JSON.stringify(MONTHS)};
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.top < innerHeight; };
  const pt = (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  let title = null;
  for (const e of document.querySelectorAll('body *')) {
    if (!vis(e) || e.children.length > 3) continue;
    const t = (e.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const m = t.match(/^([a-z]{3,9})\\.?,? (\\d{4})$/);
    if (m && MON.findIndex((x) => x.startsWith(m[1].slice(0, 3))) >= 0 && (!title || e.contains(title.e))) title = { e, m: MON.findIndex((x) => x.startsWith(m[1].slice(0, 3))) + 1, y: +m[2] };
  }
  const selects = [...document.querySelectorAll('select')].filter(vis);
  const monthSel = selects.find((s) => s.options.length >= 12 && [...s.options].some((o) => /^jan/i.test(o.text.trim())));
  const yearSel = selects.find((s) => [...s.options].some((o) => /^(19|20)\\d\\d$/.test(o.text.trim())));
  let root = title?.e || monthSel || yearSel; if (!root) return null;
  for (let i = 0; i < 6 && root.parentElement; i++) { root = root.parentElement; if (root.querySelectorAll('button,td,[role=gridcell],a,span,div').length > 28) break; }
  // buttons first; a span/div only by its label, class or a one- or two-character text (‹ ›)
  const ctl = (word, sym) => [...root.querySelectorAll('button,a,[role=button]'), ...root.querySelectorAll('span,div,th,i')].filter(vis).find((e) => {
    const t = (e.innerText || '').trim(), a = (e.getAttribute('aria-label') || '') + ' ' + (e.title || '') + ' ' + (typeof e.className === 'string' ? e.className : '');
    return word.test(a) || word.test(t) && t.length < 16 || t.length <= 2 && sym.test(t);
  });
  const prev = ctl(/\bprev(ious)?\b|prev-|-prev/i, /[‹«<←]/), next = ctl(/\bnext\b|next-|-next/i, /[›»>→]/);
  let m = title?.m, y = title?.y;
  if (monthSel) m = monthSel.selectedIndex + 1;
  if (yearSel) y = +yearSel.value || +yearSel.options[yearSel.selectedIndex]?.text;
  if (want && monthSel && yearSel) {
    for (const [s, v] of [[yearSel, String(want.y)], [monthSel, null]]) {
      if (v) { const o = [...s.options].find((o) => o.text.trim() === v || o.value === v); if (!o) return { err: 'no year ' + v + ' in the calendar' }; s.value = o.value; }
      else s.selectedIndex = [...s.options].findIndex((o) => /^[a-z]/i.test(o.text.trim()) && MON[want.m - 1].startsWith(o.text.trim().toLowerCase().slice(0, 3)));
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { m: want.m, y: want.y, set: true };
  }
  let day = null;
  if (want && m === want.m && y === want.y) {
    const cells = [...root.querySelectorAll('td,button,a,[role=gridcell],span,div')].filter((e) => vis(e) && e.children.length <= 1 && (e.innerText || '').trim() === String(want.d));
    const off = (e) => /other|outside|disabled|muted|adjacent|prev-month|next-month|old|new\\b/i.test(e.className + ' ' + (e.parentElement?.className || '')) || e.getAttribute('aria-disabled') === 'true' || e.disabled;
    const c = cells.find((e) => !off(e)) || cells[0];
    if (c) day = pt(c);
  }
  return { m, y, prev: prev && pt(prev), next: next && pt(next), day };
})`;

/** Set a date: a native date input is set, a text field typed (in its own format), a picker-only field picked. */
export async function setDate(tab, target, raw, mark) {
  const dt = parseDate(raw);
  if (!dt) throw new Error(`can't read the date "${clip(raw, 40)}" (say e.g. 15/08/1990, 1990-08-15 or 15 Aug 1990)`);
  const f = await find(tab, target);
  const k = (await tab.js(JS_KIND, [f.x, f.y])) ?? { kind: 'other' };
  mark({ kind: 'click', text: `date ${raw}`, x: f.x, y: f.y, box: f.box, via: f.via });
  const iso = `${dt.y}-${pad(dt.m)}-${pad(dt.d)}`;
  if (k.kind === 'native-date') {
    const v = await tab.js(JS_SETVAL, [f.x, f.y, k.type === 'month' ? iso.slice(0, 7) : k.type === 'datetime-local' ? `${iso}T00:00` : iso]);
    if (!v) throw new Error(`the date field ${at(f)} did not take ${iso}`);
    return `set ${at(f)} to ${v}`;
  }
  const want = formatDate(dt, k.hint);
  if (k.kind !== 'other' && !k.readOnly) {
    await tab.mouse(f.x, f.y);
    await sleep(150);
    await tab.key('a', 2);
    await tab.insertText(want);
    await sleep(150);
    const v = await tab.js(`(() => document.activeElement?.value ?? '')()`).catch(() => '');
    await tab.key('Escape'); // close the picker it may have opened
    if (v && String(v).includes(String(dt.y))) {
      await tab.key('Tab');
      await sleep(150);
      return `typed ${want} into ${at(f)}`;
    }
  }
  // A picker only: open it and walk the calendar (its month/year selects, else prev/next), then click the day.
  await tab.mouse(f.x, f.y);
  await sleep(400);
  for (let i = 0; i < 600; i++) {
    const c = await tab.js(JS_CAL, dt);
    if (!c) throw new Error(`no calendar opened from ${at(f)}`);
    if (c.err) throw new Error(c.err);
    if (c.set) { await sleep(200); continue; }
    if (c.day) {
      await tab.mouse(c.day.x, c.day.y);
      await tab.settle(300);
      const v = (await tab.js(JS_KIND, [f.x, f.y]).catch(() => null))?.value;
      return `picked ${iso} on the calendar of ${at(f)}${v ? ` (shows ${clip(String(v), 30)})` : ''}`;
    }
    if (c.m && c.y && c.m === dt.m && c.y === dt.y) throw new Error(`the calendar shows ${MONTHS[dt.m - 1]} ${dt.y} but no day ${dt.d}`);
    const back = c.y * 12 + c.m > dt.y * 12 + dt.m;
    const b = back ? c.prev : c.next;
    if (!b || !c.m) throw new Error(`the calendar of ${at(f)} has no ${back ? 'previous' : 'next'} button I can find`);
    await tab.mouse(b.x, b.y);
    await sleep(60);
  }
  throw new Error('the calendar did not reach that month');
}

// ---------------------------------------------------------------- dropdowns, sliders

// In the page: the visible options of an open custom dropdown that match a text, best first.
const JS_OPTIONS = `((want) => {
  const n = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase(); want = n(want);
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.top < innerHeight; };
  const all = [...document.querySelectorAll('[role=option],[role=menuitem],[role=treeitem],li,[class*=option],[class*=Option],[class*=item]')].filter(vis);
  const scored = all.map((e) => { const t = n(e.innerText); return { e, s: t === want ? 3 : t.startsWith(want) ? 2 : t.includes(want) ? 1 : 0, t }; }).filter((o) => o.s && o.t.length < 200);
  scored.sort((a, b) => b.s - a.s || a.t.length - b.t.length || (a.e.contains(b.e) ? 1 : b.e.contains(a.e) ? -1 : 0));
  return scored.slice(0, 3).map(({ e, t }) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, t: t.slice(0, 60) }; });
})`;
const JS_FOCUS_EDITABLE = `(() => { const a = document.activeElement; return !!a && (a.tagName === 'INPUT' && !/^(button|submit|checkbox|radio|file|hidden|range)$/.test(a.type) || a.isContentEditable); })()`;

/** A custom (react-select style) dropdown: open it, type to filter when it takes typing, click the option; the
 *  keyboard (ArrowDown + Enter) when no option can be clicked. */
export async function selectCustom(tab, f, option, mark) {
  await tab.mouse(f.x, f.y);
  await sleep(350);
  let opts = await tab.js(JS_OPTIONS, option);
  let typed = false;
  if ((!opts.length || opts[0] && !opts[0].t.startsWith(option.toLowerCase())) && (await tab.js(JS_FOCUS_EDITABLE))) {
    await tab.insertText(option);
    typed = true;
    for (let i = 0; i < 10; i++) {
      await sleep(200);
      if ((opts = await tab.js(JS_OPTIONS, option)).length) break;
    }
  }
  if (opts.length) {
    mark({ kind: 'click', text: `select ${option}`, x: opts[0].x, y: opts[0].y });
    await tab.mouse(opts[0].x, opts[0].y);
    await tab.settle(300);
    return `opened ${at(f)}${typed ? `, typed "${clip(option, 40)}"` : ''} and picked "${opts[0].t}"`;
  }
  if (typed) {
    await tab.key('ArrowDown');
    await tab.key('Enter');
    await tab.settle(300);
    return `opened ${at(f)}, typed "${clip(option, 40)}" and pressed Enter (no option to click: check the page)`;
  }
  throw new Error(`opened ${at(f)} but found no option "${clip(option, 50)}"`);
}

// In the page: a slider's value and range at a point (input[type=range] or role=slider).
const JS_SLIDER = `(([x, y]) => { let e = document.elementFromPoint(x, y); const lab = e?.closest('label'); if (lab?.control) e = lab.control;
  const s = e?.closest('input[type=range],[role=slider]') || e?.querySelector?.('input[type=range],[role=slider]') || e?.parentElement?.querySelector('input[type=range],[role=slider]');
  if (!s) return null; s.focus(); const r = s.getBoundingClientRect();
  const g = (a, d) => { const v = s.getAttribute(a); return v == null || v === '' ? d : +v; };
  const native = s.tagName === 'INPUT';
  return { native, value: native ? +s.value : g('aria-valuenow', 0), min: native ? +(s.min || 0) : g('aria-valuemin', 0), max: native ? +(s.max || 100) : g('aria-valuemax', 100), box: [r.left, r.top, r.right, r.bottom] }; })`;

/** A slider: a native range is set (input + change); a custom one is driven with the arrow keys from the keyboard
 *  (Home/End and steps), after a click on the track near the value. */
export async function setSlider(tab, f, value, mark) {
  const s = await tab.js(JS_SLIDER, [f.x, f.y]);
  if (!s) throw new Error(`no slider at ${at(f)}`);
  const v = Math.min(s.max, Math.max(s.min, value));
  mark({ kind: 'click', text: `slider ${v}`, x: f.x, y: f.y, box: f.box, via: f.via });
  if (s.native) {
    const got = await tab.js(JS_SETVAL, [f.x, f.y, String(v)]);
    return `set the slider ${at(f)} to ${got}`;
  }
  const [x1, y1, x2] = s.box;
  await tab.mouse(x1 + ((x2 - x1) * (v - s.min)) / (s.max - s.min || 1), (y1 + s.box[3]) / 2);
  await sleep(150);
  let cur = (await tab.js(JS_SLIDER, [f.x, f.y]))?.value ?? s.value;
  for (let i = 0; i < 1000 && cur !== v; i++) {
    await tab.key(cur < v ? 'ArrowRight' : 'ArrowLeft');
    const nxt = (await tab.js(JS_SLIDER, [f.x, f.y]))?.value ?? cur;
    if (nxt === cur || (cur < v) !== (nxt < v) && nxt !== v) { cur = nxt; break; } // stuck, or a step jumps over it
    cur = nxt;
  }
  return `set the slider ${at(f)} to ${cur}${cur === v ? '' : ` (the nearest step to ${v})`}`;
}

// ---------------------------------------------------------------- drag and drop, infinite scroll

/** Drag one element onto another: HTML5 drag and drop through intercepted drag data, else a mouse drag in steps. */
export async function drag(tab, from, to, mark) {
  const a = await find(tab, from);
  const b = await find(tab, to);
  mark({ kind: 'click', text: `drag ${from}`, x: a.x, y: a.y, box: a.box, via: a.via });
  const html5 = await tab.js(`(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[draggable=true]'))`, [a.x, a.y]);
  if (html5) {
    let data = null;
    const off = tab.c.on('Input.dragIntercepted', (p) => { data = p.data; });
    await tab.cmd('Input.setInterceptDrags', { enabled: true });
    try {
      await tab.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, button: 'none' });
      await tab.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 5 && !data; i++) {
        await tab.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / 10, y: a.y + ((b.y - a.y) * i) / 10, button: 'left', buttons: 1 });
        await sleep(50);
      }
      if (data) {
        for (const type of ['dragEnter', 'dragOver', 'drop']) await tab.cmd('Input.dispatchDragEvent', { type, x: b.x, y: b.y, data });
      }
      await tab.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
    } finally {
      await tab.cmd('Input.setInterceptDrags', { enabled: false }).catch(() => {});
      off();
    }
    await tab.settle(300);
    if (data) return `dragged ${at(a)} onto ${at(b)}`;
  }
  await tab.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, button: 'none' });
  await tab.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 12; i++) {
    await tab.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / 12, y: a.y + ((b.y - a.y) * i) / 12, button: 'left', buttons: 1 });
    await sleep(25);
  }
  await tab.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
  tab.pointer = [b.x, b.y];
  await tab.settle(300);
  return `dragged ${at(a)} to ${at(b)} (mouse)`;
}

export const JS_HEIGHT = `(() => { let h = document.documentElement.scrollHeight; for (const e of document.querySelectorAll('*')) { if (e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)) h += e.scrollHeight; } return h; })()`;
const JS_BOTTOM = `(() => { scrollTo(0, document.documentElement.scrollHeight); for (const e of document.querySelectorAll('*')) { if (e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight; } })()`;

/** Scroll until something is on screen, loading more as the page grows (infinite scroll); at most `max` rounds. */
export async function scrollUntil(tab, target, max = 30, mark) {
  for (let i = 0; i <= max; i++) {
    const d = (await locateDom(tab, target, { scroll: true, text: true }).catch(() => []))[0];
    if (d && d.score >= 50) {
      await sleep(250);
      const v = (await locateDom(tab, target, { scroll: false, text: true }))[0] ?? d;
      mark({ kind: 'find', text: target, x: v.x, y: v.y, box: v.box, via: 'dom' });
      return `scrolled to ${v.under}${i ? ` (after loading more ${i} time${i > 1 ? 's' : ''})` : ''}`;
    }
    if (i === max) break;
    const h0 = await tab.js(JS_HEIGHT);
    await tab.wheel(VIEWPORT.height * 2);
    await tab.js(JS_BOTTOM);
    const end = Date.now() + 2500;
    while (Date.now() < end && (await tab.js(JS_HEIGHT)) === h0) await sleep(150);
    if ((await tab.js(JS_HEIGHT)) === h0 && i > 0) {
      await sleep(800); // a slow loader gets one more look
      if ((await tab.js(JS_HEIGHT)) === h0) throw new Error(`reached the end of the page without "${clip(target, 60)}"`);
    }
  }
  throw new Error(`"${clip(target, 60)}" not found after scrolling ${max} times`);
}

export { JS_KIND };
