// What Document and Presentation share on the page: the short bar, the view-only guard and the fonts.
export const MARK_MS = 1600;

const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};

/** The bar: zoom, the saved note, First copy, Save a copy, PDF. `on`: { zoom(d), first(), copy(), pdf() }. */
export function makeBar(el, on, extra = []) {
  const button = (label, text, f, cls = '') => {
    const b = h('button', { type: 'button', className: cls, title: label, onclick: f });
    b.setAttribute('aria-label', label);
    b.append(text);
    return b;
  };
  const zoom = h('span', { className: 'office-zoom', textContent: '' });
  const saved = h('span', { className: 'office-saved' });
  saved.setAttribute('role', 'status');
  const firstBtn = button('Go back to the file as it was before the first change here', 'First copy', () => on.first(), 'office-word');
  firstBtn.hidden = true;
  const copyBtn = button('Keep what you see as a new file', 'Save a copy', () => on.copy(), 'office-word');
  copyBtn.hidden = true;
  const pdfBtn = button('Make a PDF', 'PDF', () => on.pdf(), 'office-word');
  const bar = h('div', { className: 'office-bar' },
    button('Smaller', '−', () => on.zoom(-1)), zoom, button('Larger', '+', () => on.zoom(1)), ...extra, saved, copyBtn, firstBtn, pdfBtn);
  el.replaceChildren(bar);
  return {
    bar, firstBtn, copyBtn, pdfBtn,
    say(text, bad = false) {
      saved.textContent = text;
      saved.title = text;
      saved.classList.toggle('office-bad', bad);
    },
    zoomText(p) {
      zoom.textContent = p ? `${Math.round(p)}%` : '';
    },
  };
}

/** View only: what still reaches the page and would write is stopped before the page sees it. Moving, selecting,
    copying (Ctrl+C), find and zoom stay. */
export function guardViewOnly(box) {
  const no = (e) => (e.preventDefault(), e.stopImmediatePropagation());
  for (const t of ['paste', 'cut', 'drop', 'beforeinput', 'input', 'compositionstart']) box.addEventListener(t, no, true);
  box.addEventListener('dragstart', no, true);
  box.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl ? /^[xvzybiukdejlr]$/i.test(e.key) || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete' : (e.key.length === 1 && !e.altKey) || /^(Delete|Backspace|Enter|Tab)$/.test(e.key)) no(e);
  }, true);
}

/** The free fonts that stand in for Office's, already shipped with Sheet (web/vendor/ooxml-sheet/fonts/), under the
    names files ask for. They have the same letter widths, so lines break where Word and PowerPoint break them. */
export function sheetFonts(base) {
  const f = (name) => new URL(`../../../vendor/ooxml-sheet/fonts/${name}.ttf`, base).href;
  const four = (family, file) => [
    { family, src: f(`${file}-Regular`), format: 'truetype', weight: 400, style: 'normal' },
    { family, src: f(`${file}-Bold`), format: 'truetype', weight: 700, style: 'normal' },
    { family, src: f(`${file}-Italic`), format: 'truetype', weight: 400, style: 'italic' },
    { family, src: f(`${file}-BoldItalic`), format: 'truetype', weight: 700, style: 'italic' },
  ];
  return [...four('Calibri', 'Carlito'), ...four('Carlito', 'Carlito'), ...four('Cambria', 'Caladea'), ...four('Caladea', 'Caladea'), ...four('Times New Roman', 'Tinos'), ...four('Courier New', 'Cousine')];
}
/** The same as rules: a picture of the page is drawn elsewhere (web/pointpage.js), where document.fonts has none of them. */
export const fontCss = (base) => sheetFonts(base).map((f) => `@font-face{font-family:"${f.family}";src:url("${f.src}") format("truetype");font-weight:${f.weight};font-style:${f.style}}`).join('\n');
export const fontsFor = (list) => list;

/** Where everything in `root` is scrolled to; → a function that puts it back once the page is drawn anew (within a second). */
export function keepScroll(root) {
  const all = (at, out = []) => {
    for (const e of at.querySelectorAll('*')) {
      out.push(e);
      if (e.shadowRoot) all(e.shadowRoot, out);
    }
    return out;
  };
  const key = (e) => `${e.localName}.${e.className}`;
  const was = [root, ...all(root)].filter((e) => e.scrollTop || e.scrollLeft).map((e) => ({ e, key: key(e), top: e.scrollTop, left: e.scrollLeft }));
  return async () => {
    for (const end = Date.now() + 1000; was.length && Date.now() < end; await new Promise((r) => setTimeout(r, 30))) {
      const now = was.every((w) => w.e.isConnected) ? null : all(root);
      let done = true;
      for (const w of was) {
        const e = w.e.isConnected ? w.e : now.find((x) => key(x) === w.key);
        e?.scrollTo(w.left, w.top);
        if (!e || Math.abs(e.scrollTop - w.top) > 1) done = false;
      }
      if (done) return;
    }
  };
}
