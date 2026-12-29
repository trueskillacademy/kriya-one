// Sheet, an app of the OS view: what the desk loads (API.md). The person types in the grid; Kriya's worker uses
// open, look and do on the same open file.
import { createWorkbook } from '../../../vendor/ooxml-sheet/core.js';
import { lostInCsv, readCsv, writeCsv } from './csv.js';
import { SheetDoc } from './doc.js';
import { guide } from './guide.js';
import { keepScroll } from '../document/office-ui.js';
import { SheetView } from './view.js';
import { loadXlsx, saveXlsx } from './xlsx.js';
import { cellName } from './refs.js';

export async function mount(el, host) {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./sheet.css', import.meta.url).href;
  const styled = new Promise((r) => ((css.onload = r), (css.onerror = r)));
  document.head.append(css);
  await styled;

  let doc = null;
  let file = null; // { path, name, stamp, csv?: how it was written, first: whether a first copy is kept }
  let dirty = 0; // counts changes; saved up to `clean`
  let clean = 0;
  let timer = 0;
  let saving = null;
  let stuck = false; // another program changed the file: nothing is written until the person decides
  let mine = null; // the version left behind when the person went back to the first copy
  const view = new SheetView(el, host, {
    bold() {
      if (host.readonly === true) return;
      const { s, ranges } = view.selection();
      const on = view.boldBtn.getAttribute('aria-pressed') !== 'true';
      view.session.applyStyle(s, ranges, { font: { bold: on } });
      view.selected();
    },
    sum() {
      if (host.readonly === true) return;
      const { s, row, col } = view.at();
      const sheet = view.session.workbook.sheets[s];
      const num = (r) => typeof sheet.rows.get(r)?.get(col)?.value === 'number';
      let top = row;
      while (top > 0 && num(top - 1)) top--;
      if (top < row) view.session.setCellInput(s, row, col, `=SUM(${cellName(top, col)}:${cellName(row - 1, col)})`);
      view.selected();
    },
    pdf: () => tell(async () => {
      view.say('Making the PDF…');
      const { path } = await exportPdf();
      view.say(`PDF made: ${path.split(/[\\/]/).at(-1)}`);
    }),
    first: () => tell(goBack),
    copy: () => tell(saveCopy),
    selected: () => host.emit('selection', view.held()),
    stands: (cell) => host.emit('caret', cell),
  });
  host.on?.('place', () => void view.place());
  host.on?.('theme', (t) => view.theme(typeof t === 'string' ? t : t?.theme ?? host.theme));

  // A failure is told in the bar and never lost in the console.
  const tell = async (f) => {
    try {
      await f();
    } catch (e) {
      view.say(e.message, true);
    }
  };

  const show = (workbook, name) => {
    doc?.destroy();
    view.ed.workbook = workbook;
    view.ed.fileName = name;
    doc = new SheetDoc(view.session, { name, docId: file?.path ?? name, ui: view });
    doc.onPerson((x) => host.emit('personChanged', { where: x.where }));
    view.session.onChange((change) => {
      if (change.viewOnly || change.deferredCalculation || change.settledCalculation) return;
      view.refresh();
      dirty++;
      later();
    });
    dirty = clean = 0;
    stuck = false;
    view.say('');
    view.copyBtn.hidden = true;
    marks();
    view.refresh();
    host.emit('title', { name });
  };
  const marks = () => {
    view.firstBtn.hidden = !file?.first && !mine;
    view.firstBtn.textContent = mine ? 'My version' : 'First copy';
    view.firstBtn.title = mine ? 'Go back to the version you had before' : 'Go back to the file as it was before the first change here';
    view.firstBtn.setAttribute('aria-label', view.firstBtn.title);
  };

  // ---------------------------------------------------------------- files

  const later = (ms = 1200) => {
    clearTimeout(timer);
    if (!stuck) timer = setTimeout(() => tell(() => (doc?.open ? later() : write())), ms);
  };
  const bytesNow = async () => (file?.csv ? writeCsv(view.session.workbook, file.csv) : saveXlsx(view.session.workbook));
  const read = async (got) => {
    const bytes = new Uint8Array(got.bytes);
    if (/\.csv$/i.test(got.name)) {
      const { workbook, how } = readCsv(bytes, got.name);
      return { workbook, csv: how };
    }
    return { workbook: await loadXlsx(bytes) };
  };

  /** Writes what is not written yet; one at a time. */
  async function write() {
    clearTimeout(timer);
    while (saving) await saving.catch(() => {});
    if (!doc || dirty === clean) return;
    if (stuck) throw new Error('Not saved: another program changed this file. “Save a copy” keeps what you see');
    const upTo = dirty;
    const to = file;
    saving = (async () => {
      const bytes = await bytesNow();
      if (!to) {
        const made = await host.files.create({ name: 'New sheet.xlsx', bytes });
        file = { ...made, first: false };
        doc.name = made.name;
        doc.docId = made.path;
        host.emit('title', { name: made.name });
      } else {
        const send = () => host.files.write({ path: to.path, bytes, stamp: to.stamp });
        let r;
        try {
          r = await send();
        } catch (e) {
          if (e.code === 'not_open') {
            await host.files.read(to.path); // the server started again and has to be told which file is open
            r = await send();
          } else throw e;
        }
        to.stamp = r.stamp;
        to.first = true;
      }
      clean = upTo;
    })();
    try {
      await saving;
    } catch (e) {
      if (e.code === 'changed') {
        stuck = true;
        view.copyBtn.hidden = false;
        throw new Error('Not saved: another program changed this file. “Save a copy” keeps what you see');
      }
      later(15_000);
      throw new Error(`Not saved yet: ${e.message}`);
    } finally {
      saving = null;
    }
    const lost = file.csv ? lostInCsv(view.session.workbook) : '';
    view.copyBtn.hidden = !lost;
    view.say(lost ? `Saved, but a .csv cannot keep: ${lost}` : 'Saved');
    marks();
    host.emit('saved', { name: file.name });
  }

  /** What is on the screen as a new .xlsx file, which is then the open one. */
  async function saveCopy() {
    view.commitTyping();
    const { workbook } = view.session;
    const made = await host.files.create({ name: `${(file?.name ?? 'New sheet').replace(/\.\w+$/, '')} copy.xlsx`, bytes: await saveXlsx(workbook) });
    file = { ...made, first: false };
    doc.name = made.name;
    doc.docId = made.path;
    stuck = false;
    mine = null;
    clean = dirty;
    view.copyBtn.hidden = true;
    marks();
    view.say(`Saved as ${made.name}`);
    host.emit('title', { name: made.name });
    host.emit('saved', { name: made.name });
  }

  /** The first copy, or from there the person's own version again. */
  async function goBack() {
    if (doc.open) throw new Error('Kriya is still working. Press Stop first');
    view.commitTyping();
    await write();
    const kept = mine ?? null;
    const now = kept ? null : await bytesNow();
    const { workbook, csv } = await read(kept ? { name: file.name, bytes: kept } : await host.files.first(file.path));
    if (csv) file.csv = csv;
    mine = now;
    const { rev } = doc;
    show(workbook, file.name);
    doc.rev = rev + 1; // a worker that still has the old version in mind is told to look again
    doc.replaced = doc.rev;
    dirty++;
    await write();
    view.say(kept ? 'Your version is back' : 'This is the first copy. “My version” takes you back');
  }

  async function exportPdf() {
    view.commitTyping();
    const { makePdf } = await import('./print.js');
    const name = `${(file?.name ?? 'New sheet').replace(/\.\w+$/, '')}.pdf`;
    const { bytes, report } = await makePdf(view.session.workbook, name);
    const made = await host.files.create({ name, bytes });
    return { path: made.path, pages: report.pages };
  }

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
        if (doc) {
          view.commitTyping();
          await write(); // the file before is safe first; when it is not, it stays open and this says why
        }
        const got = await host.files.read(want.path);
        // The file that is open already, and nobody else changed it: it stays, with every step that can be undone.
        if (doc && file?.path === got.path && file.stamp === got.stamp) return { docId: doc.docId, rev: doc.rev, summary: doc.summary() };
        const { workbook, csv } = await read(got);
        file = { path: got.path, name: got.name, stamp: got.stamp, first: !!got.first, ...(csv ? { csv } : {}) };
        mine = null;
        show(workbook, got.name);
      } else if (!doc) show(blank(), 'New sheet.xlsx');
      return { docId: doc.docId, rev: doc.rev, summary: doc.summary() };
    },
    /** Another program wrote the open file: it is loaded again where the person was, unless something here is not saved. */
    async changed({ path, stamp }) {
      while (saving) await saving.catch(() => {});
      const same = () => doc && file?.path === path && file.stamp !== stamp && dirty === clean && !stuck && !doc.open && !view.typingAt();
      if (!same()) return;
      const got = await host.files.read(path);
      if (!same() || got.stamp === file.stamp) return;
      const { workbook, csv } = await read(got);
      if (!same()) return;
      const { rev } = doc;
      const at = view.at();
      const back = keepScroll(view.el);
      file = { path: got.path, name: got.name, stamp: got.stamp, first: !!got.first, ...(csv ? { csv } : {}) };
      mine = null;
      show(workbook, got.name);
      doc.rev = rev + 1;
      doc.replaced = doc.rev; // Kriya looks again before the next step
      view.goTo(at);
      await back();
      view.say('Another program changed this file. This is the new version');
    },
    look: (q) => doc.look(q),
    do: (x) => doc.do(x),
    undo: (id) => doc.undo(id),
    redo: (id) => doc.redo(id),
    stop: async () => (doc ? doc.stop() : { rolledBack: false }),
    async save() {
      view.commitTyping();
      await write().catch((e) => {
        view.say(e.message, true); // the person sees it here, and whoever asked is told
        throw e;
      });
      return { saved: dirty === clean };
    },
    exportPdf,
    async close() {
      if (doc) {
        view.commitTyping();
        await write();
      }
      clearTimeout(timer);
      doc?.destroy();
      doc = null;
      el.replaceChildren();
      css.remove();
      return {};
    },
    view,
    point: { ...view.point, get turn() { return view.session?.workbook.sheets.filter((x) => x.state === 'visible').length > 1 ? view.pointTurn : null; } }, // comments on a place (web/pointpage.js)
  };
}
