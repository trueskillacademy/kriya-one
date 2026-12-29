// Document, an app of Kriya's OS view: Word files (.docx). The person looks, scrolls, zooms, selects and copies; Kriya
// changes the file with open / look / do (docs/UNIVERSE.md sections 2 to 6) and the change shows at once, marked, with
// Undo. The page is the ooxml suite's Word editor in read-only mode; the file is its Word model.
import { guide } from './guide.js';
import { Steps } from './steps.js';
import { blocksAt, lookText, nameBlocks, runCommands, summaryOf, textOf } from './commands.js';
import { fontCss, fontsFor, guardViewOnly, keepScroll, makeBar, MARK_MS, sheetFonts } from './office-ui.js';

const isZip = (b) => b.length > 100 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

export async function mount(el, host) {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./office.css', import.meta.url).href;
  const styled = new Promise((r) => ((css.onload = r), (css.onerror = r)));
  document.head.append(css);
  const vendor = import('../../../vendor/ooxml-office/document.js');
  await styled;
  const { registerDocxEditor } = await vendor;
  registerDocxEditor();

  const viewOnly = host.readonly !== false; // the OS view: view only unless the desk says otherwise
  el.classList.add('office-app', 'doc-app');
  const bar = makeBar(el, { pdf: () => tell(pdfNow), first: () => tell(goBack), copy: () => tell(saveCopy), zoom: (d) => zoomBy(d) });
  const box = document.createElement('div');
  box.className = 'office-page';
  el.append(box);
  const ed = document.createElement('docx-editor');
  ed.surfaceOnly = true;
  ed.googleFonts = false;
  ed.readOnly = viewOnly;
  ed.fonts = fontsFor(sheetFonts(import.meta.url));
  ed.fileName = '';
  box.append(ed);
  if (viewOnly) guardViewOnly(box);
  const theme = (t) => (ed.theme = t === 'dark' ? 'dark' : 'light');
  theme(host.theme);
  setTimeout(() => bar.zoomText(ed.getStatusProps?.().zoom), 300);
  host.on?.('theme', (t) => theme(typeof t === 'string' ? t : t?.theme ?? host.theme));

  const tell = async (f) => {
    try {
      await f();
    } catch (e) {
      bar.say(e.message, true);
    }
  };

  let model = null; // the Word model as it is now; its blocks carry Kriya's ids (kid)
  let next = 1;
  let file = null; // { path, name, stamp, first }
  let dirty = 0;
  let clean = 0;
  let timer = 0;
  let saving = null;
  let stuck = false;
  let mine = null;
  let marksTimer = 0;
  const steps = new Steps({ parts: () => model.blocks, write: draw });

  /** The editor's paragraph ids for a block: they are the ids the model had when it was shown. */
  const editorIds = (kid) => {
    const b = model.blocks.find((x) => x.kid === kid);
    if (!b) return [];
    if (b.type === 'table') return (b.rows ?? []).flatMap((r) => r.flatMap((c) => (c?.paragraphs ?? []).map((p) => p.id))).filter(Boolean).slice(0, 60);
    return b.id ? [b.id] : [];
  };
  /** A short orange frame over what Kriya just changed, drawn over the page (the suite's own boxes are not drawn in
      this view). Brought into view when none of it is on the screen. */
  const findAll = (root, sel, out = []) => {
    for (const e of root.querySelectorAll('*')) {
      if (e.matches(sel)) out.push(e);
      if (e.shadowRoot) findAll(e.shadowRoot, sel, out);
    }
    return out;
  };
  let changed = []; // what Kriya changed last
  host.on?.('place', () => showMarks(changed));
  function showMarks(kids) {
    if (kids.length) changed = kids;
    clearTimeout(marksTimer);
    for (const m of box.querySelectorAll('.office-mark')) m.remove();
    const ids = new Set(kids.flatMap(editorIds));
    if (!ids.size) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const els = findAll(ed.shadowRoot ?? ed, '[data-id]').filter((e) => ids.has(e.getAttribute('data-id'))).slice(0, 60);
      const at = box.getBoundingClientRect();
      const seen = els.some((e) => {
        const r = e.getBoundingClientRect();
        return r.bottom > at.top && r.top < at.bottom;
      });
      if (!seen && els[0]) els[0].scrollIntoView({ block: 'center' });
      const now = box.getBoundingClientRect();
      for (const e of els) {
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const m = document.createElement('div');
        m.className = 'office-mark';
        Object.assign(m.style, { left: `${r.left - now.left - 4}px`, top: `${r.top - now.top - 2}px`, width: `${r.width + 8}px`, height: `${r.height + 4}px` });
        box.append(m);
      }
      marksTimer = setTimeout(() => {
        for (const m of box.querySelectorAll('.office-mark')) m.remove();
      }, MARK_MS);
    }));
  }
  // A mark stays over its text while the page scrolls under it: it simply goes.
  for (const t of ['scroll', 'wheel', 'touchmove', 'keydown']) box.addEventListener(t, () => box.querySelectorAll('.office-mark').forEach((m) => m.remove()), { capture: true, passive: true });

  /** Makes `blocks` the document's and shows them: only what differs changes on the page, nothing scrolls. */
  async function draw(blocks, info = {}) {
    for (const b of blocks) if (!b.id) b.id = b.kid;
    model = { ...model, blocks };
    ed.applyDocumentModel(structuredClone(model));
    dirty++;
    later();
    showMarks(info.marks ?? info.changed ?? []);
  }

  // ---------------------------------------------------------------- files

  const later = (ms = 1200) => {
    clearTimeout(timer);
    if (!stuck) timer = setTimeout(() => tell(() => (steps.running ? later() : write())), ms);
  };
  const bytesNow = async () => {
    const bytes = await ed.saveBytes();
    if (!isZip(bytes)) throw new Error('The Word file could not be made. Nothing was written');
    return bytes;
  };

  async function show(bytes, name) {
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('This file has a password or is an old .doc. Document cannot open it: save it as .docx without a password first');
    if (!isZip(bytes)) throw new Error('This is not a Word file, or it is damaged');
    await ed.load(bytes, name);
    model = structuredClone(ed.documentModel);
    if (!model?.blocks) throw new Error('This Word file could not be read');
    next = nameBlocks(model.blocks, 1);
    steps.steps.clear();
    dirty = clean = 0;
    stuck = false;
    bar.say('');
    bar.copyBtn.hidden = true;
    marks();
    host.emit('title', { name });
  }
  const marks = () => {
    bar.firstBtn.hidden = !file?.first && !mine;
    bar.firstBtn.textContent = mine ? 'My version' : 'First copy';
    bar.firstBtn.title = mine ? 'Go back to the version you had before' : 'Go back to the file as it was before the first change here';
    bar.firstBtn.setAttribute('aria-label', bar.firstBtn.title);
  };

  async function write() {
    clearTimeout(timer);
    while (saving) await saving.catch(() => {});
    if (!model || dirty === clean) return;
    if (stuck) throw new Error('Not saved: another program changed this file. “Save a copy” keeps what you see');
    const upTo = dirty;
    const to = file;
    saving = (async () => {
      const bytes = await bytesNow();
      if (!to) {
        const made = await host.files.create({ name: 'New document.docx', bytes });
        file = { ...made, first: false };
        host.emit('title', { name: made.name });
      } else {
        const send = () => host.files.write({ path: to.path, bytes, stamp: to.stamp });
        let r;
        try {
          r = await send();
        } catch (e) {
          if (e.code !== 'not_open') throw e;
          await host.files.read(to.path);
          r = await send();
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
        bar.copyBtn.hidden = false;
        throw new Error('Not saved: another program changed this file. “Save a copy” keeps what you see');
      }
      later(15_000);
      throw new Error(`Not saved yet: ${e.message}`);
    } finally {
      saving = null;
    }
    bar.say('Saved');
    marks();
    host.emit('saved', { name: file.name });
  }

  async function saveCopy() {
    const made = await host.files.create({ name: `${(file?.name ?? 'New document').replace(/\.\w+$/, '')} copy.docx`, bytes: await bytesNow() });
    file = { ...made, first: false };
    stuck = false;
    mine = null;
    clean = dirty;
    bar.copyBtn.hidden = true;
    marks();
    bar.say(`Saved as ${made.name}`);
    host.emit('title', { name: made.name });
    host.emit('saved', { name: made.name });
  }

  async function goBack() {
    if (steps.running) throw new Error('Kriya is still working. Press Stop first');
    await write();
    const kept = mine;
    const now = kept ? null : await bytesNow();
    const got = kept ? { bytes: kept } : await host.files.first(file.path);
    const rev = steps.rev;
    await show(new Uint8Array(got.bytes), file.name);
    mine = now;
    steps.rev = rev + 1;
    steps.replaced = steps.rev; // a worker that still has the old version in mind is told to look again
    dirty++;
    await write();
    bar.say(kept ? 'Your version is back' : 'This is the first copy. “My version” takes you back');
  }

  async function pdfNow() {
    bar.say('Making the PDF…');
    const { path } = await exportPdf();
    bar.say(`PDF made: ${path.split(/[\\/]/).at(-1)}`);
  }
  async function exportPdf() {
    const r = await ed.exportPdf();
    const bytes = r.bytes ?? new Uint8Array(await r.blob?.arrayBuffer?.());
    const made = await host.files.create({ name: `${(file?.name ?? 'New document').replace(/\.\w+$/, '')}.pdf`, bytes });
    return { path: made.path, ...(r.pageCount ?? r.pages ? { pages: r.pageCount ?? r.pages } : {}) };
  }

  function zoomBy(d) {
    const s = ed.getStatusProps();
    if (d > 0) s.onZoomIn();
    else s.onZoomOut();
    bar.zoomText(ed.getStatusProps().zoom);
  }

  // ---------------------------------------------------------------- what the person points at

  /** The selected paragraphs as Kriya's ids, and the text. */
  function selection() {
    const r = model && ed.getSelectionRange?.();
    if (!r) return null;
    const top = (id) => String(id).replace(/-r\d+c\d+p\d+$/, '');
    const index = (id) => model.blocks.findIndex((b) => b.id === top(id));
    const [i, j] = [index(r.start.paragraphId), index(r.end.paragraphId)];
    if (i < 0 || j < 0) return null;
    const kids = model.blocks.slice(Math.min(i, j), Math.max(i, j) + 1).map((b) => b.kid);
    return { kids, text: r.text };
  }
  const told = () => {
    const s = selection();
    if (!s) return host.emit('selection', null);
    const label = s.kids.length > 1 ? `${s.kids[0]} to ${s.kids.at(-1)}` : `${s.kids[0]}`;
    const first = model.blocks.find((b) => b.kid === s.kids[0]);
    host.emit('selection', { label: `paragraph ${label}`, text: (s.text || (first?.type === 'paragraph' ? textOf(first) : '')).slice(0, 200) });
  };
  let selTimer = 0;
  document.addEventListener('selectionchange', () => (clearTimeout(selTimer), (selTimer = setTimeout(told, 150))));
  box.addEventListener('pointerup', () => setTimeout(told, 50));
  box.addEventListener('keyup', () => setTimeout(told, 50));

  const blank = async () => {
    const { blankDocx } = await import('./blank.js');
    return blankDocx();
  };

  return {
    guide,
    async open(want) {
      if (want?.path) {
        if (model) await write();
        const got = await host.files.read(want.path);
        if (model && file?.path === got.path && file.stamp === got.stamp) return { docId: file.path, rev: steps.rev, summary: summaryOf(model, model.blocks, file.name) };
        file = { path: got.path, name: got.name, stamp: got.stamp, first: !!got.first };
        mine = null;
        await show(new Uint8Array(got.bytes), got.name);
      } else if (!model) {
        file = null;
        await show(await blank(), 'New document.docx');
      }
      return { docId: file?.path ?? 'New document.docx', rev: steps.rev, summary: summaryOf(model, model.blocks, file?.name ?? 'New document.docx') };
    },
    /** Another program wrote the open file: it is loaded again where the person was, unless something here is not saved. */
    async changed({ path, stamp }) {
      while (saving) await saving.catch(() => {});
      const same = () => model && file?.path === path && file.stamp !== stamp && dirty === clean && !stuck && !steps.running;
      if (!same()) return;
      const got = await host.files.read(path);
      if (!same() || got.stamp === file.stamp) return;
      const { rev } = steps;
      const back = keepScroll(box);
      file = { path: got.path, name: got.name, stamp: got.stamp, first: !!got.first };
      mine = null;
      await show(new Uint8Array(got.bytes), got.name);
      steps.rev = rev + 1;
      steps.replaced = steps.rev; // Kriya looks again before the next step
      await back();
      bar.say('Another program changed this file. This is the new version');
    },
    async look(q = {}) {
      const r = lookText(model, model.blocks, q.what, { selection }, Math.min(12_000, q.max ?? 3200));
      return { rev: steps.rev, ...r };
    },
    async do(x) {
      if (!model) throw new Error('Nothing is open: open a file first');
      const r = await steps.run(x, async (blocks, ctx) => {
        const out = await runCommands(blocks, x.commands, { model, next: () => `b${next++}`, selection, tick: ctx.tick });
        return out;
      });
      return r;
    },
    undo: (id) => steps.undo(id),
    redo: (id) => steps.redo(id),
    stop: async () => steps.stop(),
    async save() {
      await write().catch((e) => {
        bar.say(e.message, true); // the person sees it here, and whoever asked is told
        throw e;
      });
      return { saved: dirty === clean };
    },
    exportPdf,
    async close() {
      if (model) await write();
      clearTimeout(timer);
      el.replaceChildren();
      css.remove();
      return {};
    },
    // comments on a place (web/pointpage.js): the paragraph or table, by Kriya's own name for it
    point: {
      at(x, y, el) {
        let p = el;
        while (p && !p.hasAttribute('data-id')) p = p.parentElement ?? p.getRootNode().host;
        const id = p?.getAttribute('data-id');
        const b = id && model?.blocks.find((q) => editorIds(q.kid).includes(id));
        if (!b) return null;
        const r = p.getBoundingClientRect();
        return { where: `${b.type === 'table' ? 'table' : 'paragraph'} ${b.kid}`, ref: { id }, rect: { x: r.left, y: r.top, w: r.width, h: r.height }, text: p.textContent };
      },
      rect(ref) {
        const r = findAll(ed.shadowRoot ?? ed, `[data-id="${CSS.escape(ref.id)}"]`)[0]?.getBoundingClientRect();
        return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
      },
      seen(x, y) {
        const r = box.getBoundingClientRect();
        return x >= r.left && y >= r.top && x <= r.right && y <= r.bottom;
      },
      show: (ref) => findAll(ed.shadowRoot ?? ed, `[data-id="${CSS.escape(ref.id)}"]`)[0]?.scrollIntoView({ block: 'center' }),
      css: () => fontCss(import.meta.url),
    },
    // for the try page and the tests
    editor: ed,
    blocksAt: (at) => blocksAt(model.blocks, at, { selection }).map((i) => model.blocks[i].kid),
  };
}
