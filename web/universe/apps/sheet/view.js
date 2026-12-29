// What the person sees: Kriya's short bar, the editor's grid (without its ribbon), the sheets, and Kriya's marks.
import { cellInputText, createGridMetrics, usedRange } from '../../../vendor/ooxml-sheet/core.js';
import { defineXlsxEditor } from '../../../vendor/ooxml-sheet/grid.js';
import { cellName, colsOf, overlaps, rangeName, rowsOf, size } from './refs.js';
import { valueText } from './look.js';

const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const MARK_MS = 1400;

export class SheetView {
  /** `on`: { bold, sum, pdf, first, edited } … what the bar's buttons do (app.js). */
  constructor(el, host, on) {
    Object.assign(this, { el, host, on, marks: [], markListeners: new Set() });
    defineXlsxEditor();
    el.classList.add('sheet-app');
    const button = (label, text, f, cls = '') => {
      const b = h('button', { type: 'button', className: cls, title: label, onclick: f });
      b.setAttribute('aria-label', label);
      b.append(text);
      return b;
    };
    this.boldBtn = button('Bold', h('b', { textContent: 'B' }), () => on.bold());
    this.where = h('b', { className: 'sheet-where', textContent: 'A1' });
    this.fx = h('input', { type: 'text', spellcheck: false, autocomplete: 'off' });
    this.fx.setAttribute('aria-label', 'What is in the cell');
    this.saved = h('span', { className: 'sheet-saved' });
    this.saved.setAttribute('role', 'status');
    this.firstBtn = button('Go back to the file as it was when you first opened it', 'First copy', () => on.first(), 'sheet-word');
    this.firstBtn.hidden = true;
    this.pdfBtn = button('Make a PDF, one page wide', 'PDF', () => on.pdf(), 'sheet-word');
    this.sumBtn = button('Add up the cells above', h('b', { textContent: 'Σ' }), () => on.sum());
    this.bar = h('div', { className: 'sheet-bar' }, this.boldBtn, this.sumBtn, this.where, this.fx, this.saved, this.firstBtn, this.pdfBtn);
    this.copyBtn = button('Keep what you see as a new Excel file', 'Save a copy', () => on.copy(), 'sheet-word');
    this.copyBtn.hidden = true;
    this.saved.after(this.copyBtn);
    this.box = h('div', { className: 'sheet-grid' });
    this.tabs = h('div', { className: 'sheet-tabs' });
    this.tabs.setAttribute('role', 'tablist');
    this.tabs.setAttribute('aria-label', 'Sheets');
    this.stat = h('div', { className: 'sheet-status' });
    el.replaceChildren(this.bar, this.box, this.tabs, this.stat);

    const ed = (this.ed = document.createElement('xlsx-editor'));
    ed.surfaceOnly = true;
    ed.googleFonts = false;
    ed.theme = 'light';
    // Kriya's marks use the grid's own way of showing where somebody else is.
    const { ctx } = ed.core;
    ctx.remoteSelections = () => this.marks;
    ctx.onRemoteSelectionsChange = (f) => (this.markListeners.add(f), () => this.markListeners.delete(f));
    this.theme(host.theme);
    this.box.append(ed);
    if (host.readonly === true) this.viewOnly();
    // The grid draws in its own shadow, where sheet.css does not reach.
    const inside = new CSSStyleSheet();
    inside.replaceSync('.xg-obj.xg-chart { filter: var(--sheet-chart, none); border-radius: 8px; overflow: hidden; }');
    if (ed.shadowRoot) ed.shadowRoot.adoptedStyleSheets = [...ed.shadowRoot.adoptedStyleSheets, inside];
    ed.addEventListener('selection-change', () => (this.selected(), void this.stand(true)));
    ed.shadowRoot?.addEventListener('scroll', () => void this.stand(false), true);
    ed.addEventListener('sheet-change', () => (this.drawTabs(), this.selected()));
    this.fx.addEventListener('focus', () => (this.fxAt = this.at()));
    this.fx.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.typeFx();
      else if (e.key === 'Escape') this.selected(true);
      else return;
      e.preventDefault();
      ed.focusGrid();
    });
    this.fx.addEventListener('blur', () => this.typeFx());
  }

  /** OS view: the person looks, selects, scrolls, zooms and copies; only Kriya's commands change the file. The editor's
      own Viewing mode does most of it; the guard below takes what still reaches the grid (paste, cut, drop, keys that write). */
  viewOnly() {
    this.readonly = true;
    this.el.classList.add('sheet-readonly');
    this.ed.readOnly = true;
    this.boldBtn.hidden = this.sumBtn.hidden = true;
    this.fx.readOnly = true;
    this.fx.setAttribute('aria-readonly', 'true');
    this.fx.title = 'Ask Kriya to change it';
    const no = (e) => (e.preventDefault(), e.stopImmediatePropagation());
    const WRITES = /^(Delete|Backspace|Enter|F2|Tab)$/;
    for (const t of ['paste', 'cut', 'drop', 'beforeinput', 'dragstart'])
      this.box.addEventListener(t, (e) => { if (t !== 'dragstart' || !e.composedPath().some((n) => n === this.fx)) no(e); }, true);
    this.box.addEventListener('keydown', (e) => {
      const ctrl = e.ctrlKey || e.metaKey;
      // Moving, selecting, copying and zooming stay; everything that would write is stopped before the grid sees it.
      if (ctrl ? /^[xvzyd]$/i.test(e.key) || e.key === 'Enter' : (e.key.length === 1 && !e.altKey) || (WRITES.test(e.key) && e.key !== 'Tab')) no(e);
    }, true);
    this.box.addEventListener('dblclick', no, true); // a double click starts typing in a cell
  }

  get core() {
    return this.ed.core;
  }
  get session() {
    return this.ed.core.session;
  }

  // ---------------------------------------------------------------- what the document asks (doc.js `ui`)

  activeSheet = () => this.core.activeSheet;
  selection = () => {
    const x = this.core.selection.get();
    return { s: x.sheet, range: x.ranges[0] ?? { start: x.active, end: x.active }, ranges: x.ranges, drawing: x.drawing };
  };
  at() {
    const x = this.core.selection.get();
    return { s: x.sheet, ...x.active };
  }
  typingAt = () => {
    const grid = this.core.ctx.grid();
    if (grid?.isEditing()) return this.at();
    if (this.fxAt && this.fxDirty()) return { s: this.fxAt.s, row: this.fxAt.row, col: this.fxAt.col };
    return null;
  };
  commitTyping = () => {
    this.typeFx();
    if (this.core.ctx.grid()?.isEditing()) this.ed.commitEdit();
  };
  measure = (text, style) => this.core.ctx.grid()?.measureText(text, `${style.font?.italic ? 'italic ' : ''}${style.font?.bold ? 'bold ' : ''}${((style.font?.size ?? 11) * 4) / 3}px "${style.font?.name ?? 'Calibri'}", Carlito, sans-serif`) ?? text.length * 7;
  painted = () => new Promise((r) => {
    const end = () => (clearTimeout(t), r());
    const t = setTimeout(end, 200); // a page in the background paints nothing
    requestAnimationFrame(() => requestAnimationFrame(end));
  });

  /** Beside the table when there is room left of Kriya's window, else under it; never over cells or another chart. */
  placeChart = (s, w, ht, area) => {
    const sheet = this.session.workbook.sheets[s];
    const m = createGridMetrics(sheet, { zoom: 100 });
    const used = usedRange(sheet) ?? area;
    const right = m.colLeft(used.end.col + 1);
    const bottom = m.rowTop(used.end.row + 1);
    const zoom = (this.ed.zoom || 100) / 100;
    let x = right + 13;
    let y = m.rowTop(Math.min(area?.start.row ?? 0, used.start.row)) + 10;
    const over = this.host.room?.over; // Kriya's window: what is new does not start behind it
    const room = (over && over.y < this.box.offsetTop + (y + ht) * zoom && over.x > this.box.clientWidth / 2 ? over.x : this.box.clientWidth) / zoom - 40;
    if (x + w > room && this.box.clientWidth) [x, y] = [10, bottom + 16];
    const others = sheet.drawings.filter((d) => d.anchor?.from).map((d) => {
      const a = d.anchor;
      const l = m.colLeft(a.from.col) + a.from.colOffset / 9525;
      const t = m.rowTop(a.from.row) + a.from.rowOffset / 9525;
      const [r, b] = a.to ? [m.colLeft(a.to.col) + a.to.colOffset / 9525, m.rowTop(a.to.row) + a.to.rowOffset / 9525] : [l + (a.ext?.cx ?? 0) / 9525, t + (a.ext?.cy ?? 0) / 9525];
      return { l, t, r, b };
    });
    for (let again = true, n = 0; again && n < 50; n++) {
      again = false;
      for (const o of others)
        if (x < o.r && o.l < x + w && y < o.b && o.t < y + ht) {
          y = o.b + 12;
          again = true;
        }
    }
    const cell = { row: m.rowAt(y), col: m.colAt(x) };
    return { cell, dx: x - m.colLeft(cell.col), dy: y - m.rowTop(cell.row) };
  };

  /** A short orange frame on what Kriya just changed. */
  landed = (plans) => {
    const list = [];
    for (const p of plans)
      for (const w of p.writes ?? []) {
        const last = list.at(-1);
        if (last && last.sheet === p.s && overlaps(last.range, w)) continue;
        list.push({ clientId: list.length + 1, userName: '', userColor: getComputedStyle(this.el).getPropertyValue('--sheet-mark').trim() || '#E8930C', sheet: p.s, range: w });
      }
    if (list.length) this.mark((this.last = list.slice(0, 30)));
  };
  /** The sheet and the cell the person was on, in the file as it is now. */
  goTo({ s, row, col }) {
    const sheet = this.session.workbook.sheets[s] ? s : 0;
    if (this.core.activeSheet !== sheet) this.ed.setActiveSheet(sheet);
    const at = { row, col };
    this.core.selection.set({ sheet, ranges: [{ start: at, end: at }], anchor: at, active: at });
  }
  /** "Show me": the sheet and the first cell that Kriya changed last, marked again. */
  async place() {
    const at = this.last?.[0];
    const sheet = at && this.session?.workbook.sheets[at.sheet];
    if (!sheet) return;
    if (this.core.activeSheet !== at.sheet) this.ed.setActiveSheet(at.sheet), await this.painted();
    const m = createGridMetrics(sheet, { zoom: 100 });
    const zoom = (this.ed.zoom || 100) / 100;
    const box = this.ed.shadowRoot?.querySelector('.xg-scroller');
    const [x, y] = [m.colLeft(at.range.start.col) * zoom, m.rowTop(at.range.start.row) * zoom];
    if (box && (y < box.scrollTop || y > box.scrollTop + box.clientHeight * 0.8)) box.scrollTop = Math.max(0, y - box.clientHeight / 3);
    if (box && (x < box.scrollLeft || x > box.scrollLeft + box.clientWidth * 0.7)) box.scrollLeft = Math.max(0, x - box.clientWidth / 3);
    this.mark(this.last);
  }
  mark(list) {
    clearTimeout(this.markTimer);
    this.marks = list;
    for (const f of this.markListeners) f();
    if (list.length) this.markTimer = setTimeout(() => this.mark([]), MARK_MS);
  }

  // ---------------------------------------------------------------- drawing

  theme(name) {
    const dark = name === 'dark';
    this.ed.theme = dark ? 'dark' : 'light';
    this.ed.themeColors = {
      background: 'var(--sheet-bg)', foreground: 'var(--sheet-ink)', sheetBg: 'var(--sheet-bg)', gridLine: 'var(--sheet-line)', headerBg: 'var(--sheet-head)', headerFg: 'var(--sheet-ink)',
      headerActiveBg: 'var(--sheet-head-on)', selection: 'var(--sheet-sel)', selectionBorder: 'var(--sheet-focus)', primary: 'var(--sheet-focus)', primaryInk: 'var(--sheet-focus)', ring: 'var(--sheet-focus)', border: 'var(--sheet-line)',
    };
  }

  selected(force) {
    if (!this.session) return;
    const { workbook } = this.session;
    const { s, row, col } = this.at();
    const { range, ranges } = this.selection();
    this.where.textContent = size(range) > 1 ? rangeName(range) : cellName(row, col);
    if (force || document.activeElement !== this.fx) {
      this.fx.value = cellInputText(workbook, s, row, col);
      this.fxAt = null;
    }
    const st = workbook.styles[workbook.sheets[s]?.rows.get(row)?.get(col)?.styleId ?? 0];
    this.boldBtn.setAttribute('aria-pressed', String(!!st?.font?.bold));
    this.drawStatus(s, ranges ?? [range]);
    this.on.selected?.();
  }

  /** Where the active cell is on the screen, for the desk: Kriya's window steps aside for it. Behind the bar of apps, the
      table scrolls up. */
  async stand(scroll) {
    if (this.standing) return void (this.standing.scroll ||= scroll);
    const now = (this.standing = { scroll });
    // The grid draws a moment after it tells: measured until the place holds still.
    let r = null;
    for (let n = 0, was = null; n < 8; n++) {
      await this.painted();
      r = this.activeRect();
      const key = r ? `${r.left},${r.top},${r.width},${r.height}` : '';
      if (key === was) break;
      was = key;
    }
    this.standing = null;
    const under = r && r.height < innerHeight / 2 ? r.bottom - (innerHeight - (this.host.room?.bottom ?? 0)) : 0;
    if (now.scroll && under > 0 && Math.abs((r.left + r.right) / 2 - innerWidth / 2) < 170 + r.width / 2) {
      this.ed.shadowRoot.querySelector('.xg-scroller')?.scrollBy(0, under + 8);
      return void this.stand(false);
    }
    this.on.stands?.(r && r.width < innerWidth / 2 && r.height < innerHeight / 2 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null);
  }
  activeRect() {
    let r = null;
    for (const el of this.ed.shadowRoot?.querySelectorAll('.xg-active, .xg-outline') ?? []) {
      const b = el.getBoundingClientRect();
      const q = el.closest('.xg-q')?.getBoundingClientRect();
      if (b.width && q && b.right > q.left && b.left < q.right && b.bottom > q.top && b.top < q.bottom && (!r || el.className.includes('xg-active'))) r = b;
    }
    return r;
  }

  drawStatus(s, ranges) {
    let n = 0;
    let sum = 0;
    let looked = 0;
    const sheet = this.session.workbook.sheets[s];
    const used = usedRange(sheet);
    if (used && ranges.some((r) => size(r) > 1))
      for (const r of ranges)
        for (let row = Math.max(r.start.row, used.start.row); row <= Math.min(r.end.row, used.end.row) && looked < 200_000; row++) {
          const line = sheet.rows.get(row);
          if (!line) continue;
          for (const [c, cell] of line) if (++looked && c >= r.start.col && c <= r.end.col && typeof cell.value === 'number') (n++, (sum += cell.value));
        }
    this.stat.textContent = n > 1 ? `${n} numbers selected · Sum ${Number(sum.toPrecision(12)).toLocaleString('en-US')}` : '';
  }

  /** One short line in the bar. */
  say(text, bad = false) {
    this.saved.textContent = text;
    this.saved.title = text;
    this.saved.classList.toggle('sheet-bad', bad);
  }

  drawTabs() {
    const sheets = this.session?.workbook.sheets ?? [];
    const seen = sheets.map((x, i) => ({ x, i })).filter(({ x }) => x.state === 'visible');
    this.tabs.hidden = seen.length < 2;
    this.tabs.replaceChildren(...seen.map(({ x, i }) => {
      const b = h('button', { type: 'button', textContent: x.name, onclick: () => this.ed.setActiveSheet(i) });
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(i === this.core.activeSheet));
      return b;
    }));
  }

  /** After any change: the line with the cell's content, the sheets, the sum. */
  refresh() {
    this.drawTabs();
    this.selected();
  }

  fxDirty() {
    if (!this.fxAt) return false;
    const { s, row, col } = this.fxAt;
    return this.fx.value !== cellInputText(this.session.workbook, s, row, col);
  }
  typeFx() {
    if (this.readonly) return void (this.fxAt = null);
    const at = this.fxAt;
    if (!at) return;
    const dirty = this.fxDirty();
    this.fxAt = null;
    if (dirty) this.session.setCellInput(at.s, at.row, at.col, this.fx.value);
    this.selected();
  }

  // ---------------------------------------------------------------- comments on a place (web/pointpage.js)

  /** The headers that are on the screen say which cell is where, frozen rows, zoom and hidden columns included. */
  heads(kind) {
    return [...(this.ed.shadowRoot?.querySelectorAll(`.xg-hbox-${kind}`) ?? [])].flatMap((box) => {
      const c = box.getBoundingClientRect();
      return [...box.querySelectorAll('.xg-hd')].map((e) => {
        const r = e.getBoundingClientRect();
        const [lo, hi, from, to] = kind === 'col' ? [r.left, r.right, c.left, c.right] : [r.top, r.bottom, c.top, c.bottom];
        return { name: e.textContent.trim(), lo, hi, from: Math.max(lo, from), to: Math.min(hi, to) };
      });
    }).filter((x) => x.to - x.from > 1);
  }
  point = {
    at: (x, y, el) => {
      const sheet = this.session?.workbook.sheets[this.core.activeSheet];
      if (!sheet) return null;
      const on = `sheet “${sheet.name}”`;
      if (el?.closest?.('.xg-obj')) return { where: `${on}, a chart or picture on it` };
      const b = this.box.getBoundingClientRect();
      if (y < b.top || y > b.bottom) return { where: on };
      const col = this.heads('col').find((c) => x >= c.from && x < c.to);
      const row = this.heads('row').find((r) => y >= r.from && y < r.to);
      if (!col || !row) return { where: `${on}${col ? `, column ${col.name}` : row ? `, row ${row.name}` : ''}` };
      const cell = `${col.name}${row.name}`;
      const at = { row: Number(row.name) - 1, col: [...col.name].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 };
      const [value, input] = [valueText(this.session.workbook, sheet.rows.get(at.row)?.get(at.col)) || '', cellInputText(this.session.workbook, this.core.activeSheet, at.row, at.col) ?? ''];
      return { where: `${on}, cell ${cell}`, ref: { s: this.core.activeSheet, ...at, cell }, rect: { x: col.lo, y: row.lo, w: col.hi - col.lo, h: row.hi - row.lo }, text: String(input).startsWith('=') ? `${value} (${input})` : String(value) };
    },
    rect: (ref) => {
      if (this.core.activeSheet !== ref.s) return null;
      const [, name, n] = ref.cell.match(/^([A-Z]+)(\d+)$/);
      const [col, row] = [this.heads('col').find((c) => c.name === name), this.heads('row').find((r) => r.name === n)];
      return col && row ? { x: col.lo, y: row.lo, w: col.hi - col.lo, h: row.hi - row.lo } : null;
    },
    seen: (x, y) => this.heads('col').some((c) => x >= c.from && x <= c.to) && this.heads('row').some((r) => y >= r.from && y <= r.to),
    show: async (ref) => {
      if (this.core.activeSheet !== ref.s) this.ed.setActiveSheet(ref.s), await this.painted();
      const m = createGridMetrics(this.session.workbook.sheets[ref.s], { zoom: 100 });
      const zoom = (this.ed.zoom || 100) / 100;
      const box = this.ed.shadowRoot?.querySelector('.xg-scroller');
      if (!this.point.rect(ref)) box?.scrollTo(Math.max(0, m.colLeft(ref.col) * zoom - box.clientWidth / 3), Math.max(0, m.rowTop(ref.row) * zoom - box.clientHeight / 3));
      await this.painted();
    },
    view: (s) => (s === undefined ? this.core.activeSheet : s === this.core.activeSheet || this.ed.setActiveSheet(s)),
  };
  /** To the next sheet or the one before, while the comments lie over the tabs. */
  pointTurn = {
    name: 'sheet',
    by: async (n) => {
      const seen = this.session.workbook.sheets.flatMap((x, i) => (x.state === 'visible' ? [i] : []));
      const to = seen[seen.indexOf(this.core.activeSheet) + n];
      if (to !== undefined) this.ed.setActiveSheet(to), await this.painted();
    },
  };

  /** What is selected, for Kriya's window: { label, text }. */
  held() {
    const { s, range, drawing } = this.selection();
    const sheet = this.session.workbook.sheets[s];
    if (drawing !== undefined) return { label: sheet.drawings[drawing]?.title || 'a chart' };
    const label = size(range) === 1 ? cellName(range.start.row, range.start.col) : rowsOf(range) > 1e5 || colsOf(range) > 1e4 ? rangeName(range) : `${cellName(range.start.row, range.start.col)} to ${cellName(range.end.row, range.end.col)}`;
    const text = [];
    for (let r = range.start.row; r <= Math.min(range.end.row, range.start.row + 9); r++)
      for (let c = range.start.col; c <= Math.min(range.end.col, range.start.col + 9); c++) {
        const v = valueText(this.session.workbook, sheet.rows.get(r)?.get(c));
        if (v) text.push(v);
      }
    return { label, ...(text.length ? { text: text.join(', ').slice(0, 200) } : {}) };
  }
}
