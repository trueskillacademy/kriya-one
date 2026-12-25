// Sheet, an app of Kriya Universe: what the desk loads (API.md). The person types in the grid; Kriya's worker uses
// open, look and do on the same open file.
import { createWorkbook, csvToWorkbook, loadWorkbook, saveWorkbook, sheetToCsv } from '../../../vendor/ooxml-sheet/core.js';
import { SheetDoc } from './doc.js';
import { guide } from './guide.js';
import { SheetView } from './view.js';
import { cellName } from './refs.js';

export async function mount(el, host) {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./sheet.css', import.meta.url).href;
  const styled = new Promise((r) => ((css.onload = r), (css.onerror = r)));
  document.head.append(css);
  await styled;

  let doc = null;
  let file = null; // { path, name, stamp }
  const view = new SheetView(el, host, {
    bold() {
      const { s, ranges } = view.selection();
      const on = view.boldBtn.getAttribute('aria-pressed') !== 'true';
      view.session.applyStyle(s, ranges, { font: { bold: on } });
      view.selected();
    },
    sum() {
      const { s, row, col } = view.at();
      const sheet = view.session.workbook.sheets[s];
      const num = (r) => typeof sheet.rows.get(r)?.get(col)?.value === 'number';
      let top = row;
      while (top > 0 && num(top - 1)) top--;
      if (top < row) view.session.setCellInput(s, row, col, `=SUM(${cellName(top, col)}:${cellName(row - 1, col)})`);
      view.selected();
    },
    pdf: () => {},
    first: () => {},
    selected: () => host.emit('selection', view.held()),
  });
  host.on?.('theme', (t) => view.theme(typeof t === 'string' ? t : t?.theme ?? host.theme));

  const show = (workbook, name) => {
    doc?.destroy();
    view.ed.workbook = workbook;
    view.ed.fileName = name;
    doc = new SheetDoc(view.session, { name, docId: file?.path ?? name, ui: view });
    doc.onPerson((x) => host.emit('personChanged', { where: x.where }));
    view.session.onChange(() => view.refresh());
    view.refresh();
    host.emit('title', { name });
  };
  const blank = () => {
    const w = createWorkbook();
    w.sheets[0].defaultRowHeight = 21;
    w.sheets[0].format = { ...w.sheets[0].format, customHeight: true };
    return w;
  };

  return {
    guide,
    async open(want) {
      if (want?.path) {
        const got = await host.files.read(want.path);
        const bytes = new Uint8Array(got.bytes);
        const isCsv = /\.csv$/i.test(got.name);
        const w = isCsv ? csvToWorkbook(new TextDecoder().decode(bytes)) : await loadWorkbook(bytes);
        file = { path: got.path, name: got.name, stamp: got.stamp };
        show(w, got.name);
      } else if (!doc) show(blank(), 'New sheet.xlsx');
      return { docId: doc.docId, rev: doc.rev, summary: doc.summary() };
    },
    look: (q) => doc.look(q),
    do: (x) => doc.do(x),
    undo: (id) => doc.undo(id),
    redo: (id) => doc.redo(id),
    stop: async () => doc?.stop() ?? { rolledBack: false },
    async save() {
      const w = view.session.workbook;
      const bytes = /\.csv$/i.test(file?.name ?? '') ? new TextEncoder().encode(sheetToCsv(w, w.sheets[0])) : await saveWorkbook(w);
      if (!file) return { saved: false };
      file.stamp = (await host.files.write({ path: file.path, bytes, stamp: file.stamp })).stamp;
      host.emit('saved', { name: file.name });
      return { saved: true };
    },
    async close() {
      doc?.destroy();
      doc = null;
      el.replaceChildren();
      return {};
    },
    view,
  };
}
