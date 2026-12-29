// Presentation, an app of Kriya's OS view: PowerPoint files (.pptx). The person looks at the slides, goes through them,
// zooms, selects a thing on a slide and copies its text; Kriya changes the file with open / look / do (docs/UNIVERSE.md
// sections 2 to 6) and the change shows at once, marked, with Undo. Slides are drawn by the ooxml suite's renderer
// from its PowerPoint model, which is also what is saved.
import { guide } from './guide.js';
import { Steps } from '../document/steps.js';
import { lookText, nameSlides, plainText, runCommands, summaryOf, thingAt } from './commands.js';
import { fontCss, guardViewOnly, makeBar, MARK_MS, sheetFonts } from '../document/office-ui.js';

const isZip = (b) => b.length > 100 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};

export async function mount(el, host) {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('../document/office.css', import.meta.url).href;
  const styled = new Promise((r) => ((css.onload = r), (css.onerror = r)));
  document.head.append(css);
  const vendor = import('../../../vendor/ooxml-office/presentation.js');
  await styled;
  const P = await vendor;
  // The free stand-ins for Office's fonts, under the names files ask for.
  const faces = await Promise.all(sheetFonts(import.meta.url).map(async (f) => {
    const face = new FontFace(f.family, `url("${f.src}") format("truetype")`, { weight: String(f.weight), style: f.style });
    document.fonts.add(face);
    return face;
  }));
  const fontsReady = Promise.allSettled(faces.map((f) => f.load()));

  const viewOnly = host.readonly !== false;
  el.classList.add('office-app', 'pres-app');
  const bar = makeBar(el, { pdf: () => tell(pdfNow), first: () => tell(goBack), copy: () => tell(saveCopy), zoom: (d) => zoomBy(d) });
  const list = h('nav', { className: 'pres-list' });
  list.setAttribute('aria-label', 'Slides');
  const stageBox = h('div', { className: 'pres-stage-box' });
  const main = h('div', { className: 'pres-main', tabIndex: 0 }, stageBox);
  main.setAttribute('aria-label', 'Slide');
  const notes = h('div', { className: 'pres-notes' });
  notes.setAttribute('aria-label', 'Notes');
  // Under the slide: where one is, and the way to the one before and after.
  const arrow = (label, d, by) => {
    const b = h('button', { type: 'button', title: label, onclick: () => go(current + by) });
    b.setAttribute('aria-label', label);
    b.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
    return b;
  };
  const [before, after] = [arrow('Previous slide', 'm15 18-6-6 6-6', -1), arrow('Next slide', 'm9 18 6-6-6-6', 1)];
  const count = h('span');
  count.setAttribute('role', 'status');
  const pager = h('div', { className: 'pres-pager' }, before, count, after);
  const body = h('div', { className: 'pres-body office-page' }, list, h('div', { className: 'pres-mid' }, main, pager));
  el.append(body, notes);
  if (viewOnly) guardViewOnly(body);

  const tell = async (f) => {
    try {
      await f();
    } catch (e) {
      bar.say(e.message, true);
    }
  };

  let L = null; // what loadPresentation gave: handler, theme, sizes, pictures
  let slides = []; // the model's slides; each with Kriya's id `kid`, things on it with `kid`
  let counters = { s: 1 };
  let current = 0; // the slide shown
  let picked = null; // kid of the thing the person selected
  let zoom = 0; // 0: fit the width
  let file = null;
  let dirty = 0;
  let clean = 0;
  let timer = 0;
  let saving = null;
  let stuck = false;
  let mine = null;
  let marksTimer = 0;
  const registry = P.createDefaultRegistry();
  const tr = P.createTranslator('en');
  const steps = new Steps({ parts: () => slides, write: draw });

  // ---------------------------------------------------------------- drawing

  const stageOf = (slide, scale) => {
    const st = P.renderSlideStage({
      document, slide, canvasSize: L.canvasSize, mediaDataUrls: L.mediaDataUrls, colorScheme: L.colorScheme, fontScheme: L.fontScheme, formatScheme: L.formatScheme,
      tableStyleMap: L.tableStyleMap, registry, t: tr, scale, reading: true, slides, currentSlideIndex: slides.indexOf(slide), exposeElementIds: true,
    });
    return st;
  };
  const fit = () => {
    const cs = getComputedStyle(main);
    const room = Math.max(120, main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    const roomH = Math.max(90, main.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
    const s = Math.min(room / L.canvasSize.width, roomH / L.canvasSize.height);
    return zoom ? zoom : Math.max(0.1, s);
  };
  let stage = null;
  function drawMain() {
    if (!L) return;
    const slide = slides[current];
    if (stage) P.disposePptxRenderStage(stage);
    const scale = fit();
    stage = stageOf(slide, scale);
    stage.classList.add('pres-stage');
    stageBox.style.width = `${L.canvasSize.width * scale}px`;
    stageBox.style.height = `${L.canvasSize.height * scale}px`;
    stageBox.replaceChildren(stage);
    notes.textContent = slide.notes ?? '';
    bar.zoomText(scale * 100);
    count.textContent = `${current + 1} of ${slides.length}`;
    // Not `disabled`: at the last slide the keyboard would lose its place.
    before.setAttribute('aria-disabled', String(current === 0));
    after.setAttribute('aria-disabled', String(current === slides.length - 1));
    for (const [i, b] of [...list.children].entries()) b.setAttribute('aria-current', String(i === current));
    list.children[current]?.scrollIntoView({ block: 'nearest' });
    drawPick();
  }
  const thumbScale = () => 146 / L.canvasSize.width;
  function thumb(i) {
    const s = slides[i];
    const b = h('button', { type: 'button', title: `Slide ${i + 1}`, onclick: () => go(slides.indexOf(s)) });
    b.dataset.kid = s.kid;
    b.setAttribute('aria-label', `Slide ${i + 1}`);
    const sc = thumbScale();
    const box = h('div', { className: 'pres-thumb' });
    Object.assign(box.style, { width: `${L.canvasSize.width * sc}px`, height: `${L.canvasSize.height * sc}px`, opacity: s.hidden ? '.45' : '' });
    box.append(stageOf(s, sc));
    b.append(h('span', { className: 'pres-n', textContent: String(i + 1) }), box);
    return b;
  }
  function drawList(changed) {
    if (!changed) {
      for (const st of list.querySelectorAll('.pres-thumb > *')) P.disposePptxRenderStage(st);
      list.replaceChildren(...slides.map((_, i) => thumb(i)));
      return;
    }
    // Only the slides that changed are drawn again; the list itself follows the order.
    const old = new Map([...list.children].map((b) => [b.dataset.kid, b]));
    const kids = new Set(changed);
    list.replaceChildren(...slides.map((s, i) => {
      let b = old.get(s.kid);
      if (!b || kids.has(s.kid)) {
        if (b) for (const st of b.querySelectorAll('.pres-thumb > *')) P.disposePptxRenderStage(st);
        b = thumb(i);
      }
      b.dataset.kid = s.kid;
      b.title = `Slide ${i + 1}`;
      b.onclick = () => go(slides.indexOf(s));
      b.querySelector('.pres-n').textContent = String(i + 1);
      return b;
    }));
  }
  function go(i) {
    current = Math.max(0, Math.min(slides.length - 1, i));
    picked = null;
    drawMain();
    told();
  }

  /** Orange frames on what Kriya just changed, on the slide shown (it goes to that slide when nothing changed here). */
  let changed = null; // what Kriya changed last
  host.on?.('place', () => showMarks(changed));
  function showMarks(marks) {
    if (marks?.length) changed = marks;
    clearTimeout(marksTimer);
    for (const m of stageBox.querySelectorAll('.pres-mark')) m.remove();
    if (!marks?.length) return;
    const here = marks.find((m) => m.slide === slides[current]?.kid) ?? marks[0];
    const i = slides.findIndex((s) => s.kid === here.slide);
    if (i >= 0 && i !== current) {
      current = i;
      drawMain();
    }
    const scale = fit();
    const s = slides[current];
    const things = here.things.length ? here.things.map((k) => s.elements.find((e) => e.kid === k)).filter(Boolean) : [{ x: 0, y: 0, width: L.canvasSize.width, height: L.canvasSize.height }];
    for (const e of things) {
      const m = h('div', { className: 'pres-mark' });
      Object.assign(m.style, { left: `${(e.x ?? 0) * scale - 3}px`, top: `${(e.y ?? 0) * scale - 3}px`, width: `${(e.width ?? 0) * scale + 6}px`, height: `${(e.height ?? 0) * scale + 6}px` });
      stageBox.append(m);
    }
    marksTimer = setTimeout(() => stageBox.querySelectorAll('.pres-mark').forEach((m) => m.remove()), MARK_MS);
  }

  /** Makes `list` the slides and draws what changed. */
  async function draw(next, info = {}) {
    const was = slides[current]?.kid;
    slides = next;
    nameSlides(slides, counters);
    const showKid = info.show ?? (slides.some((s) => s.kid === was) ? was : null);
    current = Math.max(0, Math.min(slides.length - 1, showKid ? slides.findIndex((s) => s.kid === showKid) : current));
    drawList(info.changed);
    drawMain();
    dirty++;
    later();
    showMarks(info.marks ?? (info.changed ?? []).map((slide) => ({ slide, things: [] })));
  }

  // ---------------------------------------------------------------- pointing at something

  stageBox.addEventListener('click', (ev) => {
    const hit = ev.composedPath().find((n) => n.getAttribute?.('data-element-id'));
    const id = hit?.getAttribute('data-element-id');
    const e = id ? slides[current].elements.find((x) => x.id === id) : null;
    picked = e?.kid ?? null;
    drawPick();
    told();
  });
  function drawPick() {
    for (const m of stageBox.querySelectorAll('.pres-sel')) m.remove();
    const e = picked && slides[current]?.elements.find((x) => x.kid === picked);
    if (!e) return;
    const scale = fit();
    const m = h('div', { className: 'pres-sel' });
    Object.assign(m.style, { left: `${e.x * scale - 2}px`, top: `${e.y * scale - 2}px`, width: `${e.width * scale + 4}px`, height: `${e.height * scale + 4}px` });
    stageBox.append(m);
  }
  const selection = () => picked;
  const told = () => {
    const s = slides[current];
    if (!s) return;
    const e = picked && s.elements.find((x) => x.kid === picked);
    host.emit('selection', e ? { label: `${e.kid} on slide ${current + 1}`, text: (e.type === 'table' ? e.tableData.rows.map((r) => r.cells.map((c) => c.text).join(' ')).join(' / ') : plainText(e)).slice(0, 200) } : { label: `slide ${current + 1} (${s.kid})` });
  };
  // Copying: the text of what is selected.
  el.addEventListener('copy', (ev) => {
    const e = picked && slides[current]?.elements.find((x) => x.kid === picked);
    if (!e || window.getSelection()?.toString()) return;
    ev.clipboardData.setData('text/plain', e.type === 'table' ? e.tableData.rows.map((r) => r.cells.map((c) => c.text).join('\t')).join('\n') : plainText(e));
    ev.preventDefault();
  });
  main.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight' || ev.key === 'PageDown' || ev.key === 'ArrowDown') go(current + 1);
    else if (ev.key === 'ArrowLeft' || ev.key === 'PageUp' || ev.key === 'ArrowUp') go(current - 1);
    else if (ev.key === 'Home') go(0);
    else if (ev.key === 'End') go(slides.length - 1);
    else return;
    ev.preventDefault();
  });
  new ResizeObserver(() => !zoom && L && drawMain()).observe(main);
  function zoomBy(d) {
    const now = fit();
    zoom = Math.max(0.1, Math.min(4, now * (d > 0 ? 1.2 : 1 / 1.2)));
    drawMain();
  }

  // ---------------------------------------------------------------- files

  const later = (ms = 1200) => {
    clearTimeout(timer);
    if (!stuck) timer = setTimeout(() => tell(() => (steps.running ? later() : write())), ms);
  };
  const bytesNow = async () => {
    const bytes = await L.handler.save(structuredClone(slides).map(strip));
    if (!isZip(bytes)) throw new Error('The PowerPoint file could not be made. Nothing was written');
    return bytes;
  };
  const strip = (s) => {
    delete s.kid;
    delete s.kidNext;
    for (const e of s.elements ?? []) delete e.kid;
    return s;
  };

  async function show(bytes, name) {
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('This file has a password or is an old .ppt. Presentation cannot open it: save it as .pptx without a password first');
    if (!isZip(bytes)) throw new Error('This is not a PowerPoint file, or it is damaged');
    const next = await P.loadPresentation(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    if (L) P.revokeBlobUrls(L.blobUrls ?? []);
    L = next;
    slides = L.slides;
    counters = { s: 1 };
    nameSlides(slides, counters);
    current = 0;
    picked = null;
    zoom = 0;
    steps.steps.clear();
    await fontsReady;
    drawList();
    drawMain();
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
    if (!L || dirty === clean) return;
    if (stuck) throw new Error('Not saved: another program changed this file. “Save a copy” keeps what you see');
    const upTo = dirty;
    const to = file;
    saving = (async () => {
      const bytes = await bytesNow();
      if (!to) {
        const made = await host.files.create({ name: 'New presentation.pptx', bytes });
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
    const made = await host.files.create({ name: `${(file?.name ?? 'New presentation').replace(/\.\w+$/, '')} copy.pptx`, bytes: await bytesNow() });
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
    steps.replaced = steps.rev;
    dirty++;
    await write();
    bar.say(kept ? 'Your version is back' : 'This is the first copy. “My version” takes you back');
  }

  async function pdfNow() {
    bar.say('Making the PDF…');
    const { path, missing } = await exportPdf();
    const name = path.split(/[\\/]/).at(-1);
    bar.say(missing ? `PDF made: ${name}. Some text is not in it (slide ${missing}): there is no font here for its script` : `PDF made: ${name}`, !!missing);
  }
  async function exportPdf() {
    const { exportPptxFilePdf } = await import('../../../vendor/ooxml-office/presentation-pdf.js');
    const fonts = await Promise.all(sheetFonts(import.meta.url).map(async (f) => ({ family: f.family, bold: f.weight === 700, italic: f.style === 'italic', data: new Uint8Array(await (await fetch(f.src)).arrayBuffer()) })));
    let r;
    try {
      r = await exportPptxFilePdf(await bytesNow(), { fonts });
    } catch {
      r = await exportPptxFilePdf(await bytesNow());
    }
    const made = await host.files.create({ name: `${(file?.name ?? 'New presentation').replace(/\.\w+$/, '')}.pdf`, bytes: r.bytes });
    // What the PDF had to leave out (text in a script none of its fonts has, such as Hindi or Kannada).
    const slidesLeft = [...new Set((r.report?.omitted ?? []).flatMap((o) => o.slides ?? []))];
    return { path: made.path, pages: r.report?.pages, ...(slidesLeft.length ? { missing: slidesLeft.join(', ') } : {}) };
  }

  // ---------------------------------------------------------------- comments on a place (web/pointpage.js)

  const slideName = (i) => `slide ${i + 1} (${slides[i].kid})`;
  const placeOf = (s, e) => {
    const at = stageBox.getBoundingClientRect();
    const k = fit();
    return e ? { x: at.left + (e.x ?? 0) * k, y: at.top + (e.y ?? 0) * k, w: (e.width ?? 0) * k, h: (e.height ?? 0) * k } : { x: at.left, y: at.top, w: at.width, h: at.height };
  };
  const point = {
    at(x, y, el) {
      if (!L) return null;
      const row = el?.closest?.('.pres-list [data-kid]');
      if (row) return { where: `${slideName(slides.findIndex((s) => s.kid === row.dataset.kid))}, in the list` };
      const b = stageBox.getBoundingClientRect();
      if (x < b.left || y < b.top || x > b.right || y > b.bottom) return { where: slideName(current) };
      const s = slides[current];
      const id = document.elementsFromPoint(x, y).map((n) => stageBox.contains(n) && n.closest('[data-element-id]')?.getAttribute('data-element-id')).find(Boolean);
      // Nothing is drawn right there (an empty text box, the gap in a frame): the last thing whose place it is.
      const holds = (r) => x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
      const e = (id && s.elements.find((t) => t.id === id)) || s.elements.findLast((t) => holds(placeOf(s, t))) || null;
      return { where: `${slideName(current)}${e ? `, ${e.kid} (${e.type})` : ''}`, ref: { s: s.kid, e: e?.kid ?? null }, rect: placeOf(s, e), ...(e ? { text: e.type === 'table' ? e.tableData.rows.map((r) => r.cells.map((c) => c.text).join(' ')).join(' / ') : plainText(e) } : { text: '' }) };
    },
    rect(ref) {
      const s = slides[current];
      return s?.kid !== ref.s ? null : placeOf(s, ref.e && s.elements.find((e) => e.kid === ref.e));
    },
    seen(x, y) {
      const r = main.getBoundingClientRect();
      return x >= r.left && y >= r.top && x <= r.right && y <= r.bottom;
    },
    show: (ref) => go(slides.findIndex((s) => s.kid === ref.s)),
    get turn() {
      return slides.length > 1 ? { name: 'slide', by: (n) => go(current + n) } : null;
    },
    view: (i) => (i === undefined ? current : i === current || go(i)),
    css: () => fontCss(import.meta.url),
  };

  const blank = async () => (await import('./blank.js')).blankPptx();

  return {
    guide,
    async open(want) {
      if (want?.path) {
        if (L) await write();
        const got = await host.files.read(want.path);
        if (L && file?.path === got.path && file.stamp === got.stamp) return { docId: file.path, rev: steps.rev, summary: summaryOf(slides, L.canvasSize, file.name) };
        file = { path: got.path, name: got.name, stamp: got.stamp, first: !!got.first };
        mine = null;
        await show(new Uint8Array(got.bytes), got.name);
      } else if (!L) {
        file = null;
        await show(await blank(), 'New presentation.pptx');
      }
      return { docId: file?.path ?? 'New presentation.pptx', rev: steps.rev, summary: summaryOf(slides, L.canvasSize, file?.name ?? 'New presentation.pptx') };
    },
    /** Another program wrote the open file: it is loaded again where the person was, unless something here is not saved. */
    async changed({ path, stamp }) {
      while (saving) await saving.catch(() => {});
      const same = () => L && file?.path === path && file.stamp !== stamp && dirty === clean && !stuck && !steps.running;
      if (!same()) return;
      const got = await host.files.read(path);
      if (!same() || got.stamp === file.stamp) return;
      const { rev } = steps;
      const [at, near] = [current, zoom];
      file = { path: got.path, name: got.name, stamp: got.stamp, first: !!got.first };
      mine = null;
      await show(new Uint8Array(got.bytes), got.name);
      zoom = near;
      go(at);
      steps.rev = rev + 1;
      steps.replaced = steps.rev; // Kriya looks again before the next step
      bar.say('Another program changed this file. This is the new version');
    },
    async look(q = {}) {
      return { rev: steps.rev, ...lookText(slides, q.what, { selection, current: () => slides[current]?.kid }, Math.min(12_000, q.max ?? 3200)) };
    },
    async do(x) {
      if (!L) throw new Error('Nothing is open: open a file first');
      let show = null;
      const r = await steps.run(x, async (copy, ctx) => {
        const out = await runCommands(copy, x.commands, {
          size: L.canvasSize, tick: ctx.tick, selection, current: () => slides[current]?.kid,
          clone: (s) => {
            const c = structuredClone(s);
            c.kid = `s${counters.s++}`;
            c.kidNext = 1;
            c.id = `kriya-new-${c.kid}`;
            c.rId = undefined;
            c.slideId = undefined;
            c.name = undefined;
            for (const e of c.elements ?? []) e.kid = `${c.kid}.e${c.kidNext++}`;
            return c;
          },
        });
        show = out.show;
        return out;
      });
      if (r.stepId === null && show) go(slides.findIndex((s) => s.kid === show));
      else if (show && r.stepId) {
        const i = slides.findIndex((s) => s.kid === show);
        if (i >= 0 && i !== current) go(i);
      }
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
      if (L) await write();
      clearTimeout(timer);
      if (stage) P.disposePptxRenderStage(stage);
      if (L) P.revokeBlobUrls(L.blobUrls ?? []);
      el.replaceChildren();
      css.remove();
      for (const f of faces) document.fonts.delete(f);
      return {};
    },
    point,
    // for the try page and the tests
    go,
    pick: (kid) => ((picked = kid), drawPick(), told()),
    current: () => slides[current]?.kid,
    thing: (kid) => thingAt(slides, kid).e,
  };
}
