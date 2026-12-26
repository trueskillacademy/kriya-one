// Presentation: Kriya's commands on the PowerPoint model of ooxml-core (`new PptxHandler().load(bytes)` → slides).
// Pure: runs in Node for the tests. The parts are the slides, each with Kriya's id `kid` ("s1", "s2", …); the things on
// a slide have ids "s2.e1", "s2.e2", … (stable while the file is open; new ones count on).
// A wrong command throws an Error whose message tells the model what to do differently, and nothing changes.

const plain = (s) => String(s ?? '');
const fail = (m) => {
  throw new Error(m);
};
const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Gives every slide and every thing on it a `kid`. `n` = { s, e } counters to go on from. */
export function nameSlides(slides, n = { s: 1 }) {
  for (const s of slides) {
    if (!s.kid) s.kid = `s${n.s++}`;
    s.kidNext ??= 1;
    for (const e of s.elements ?? []) if (!e.kid) e.kid = `${s.kid}.e${s.kidNext++}`;
  }
  return n;
}

// ---------------------------------------------------------------- text of a shape

// The suite gives a bulleted paragraph a segment of its own for the bullet ("• "); every first run also carries the
// paragraph's bullet facts, `{ none: true }` when it has none.
const isBullet = (seg) => {
  const b = seg.bulletInfo;
  if (!b || b.none || typeof seg.text !== 'string') return false;
  if (b.char) return seg.text === `${b.char} ` || seg.text.trim() === b.char;
  return !!b.autoNumType && /^\(?[0-9a-zA-Z]{1,4}[.)]\s?$/.test(seg.text);
};
/** The paragraphs of a shape: [{ bullet: seg | null, runs: [seg] }]. */
export function paragraphsOf(e) {
  const out = [{ bullet: null, runs: [] }];
  for (const seg of e.textSegments ?? []) {
    if (seg.text === '\n' && !isBullet(seg)) out.push({ bullet: null, runs: [], brk: seg });
    else if (isBullet(seg) && !out.at(-1).runs.length && !out.at(-1).bullet) out.at(-1).bullet = seg;
    else out.at(-1).runs.push(seg);
  }
  return out;
}
export const plainText = (e) => paragraphsOf(e).map((p) => p.runs.map((r) => r.text ?? '').join('')).join('\n');
const shownText = (e) => paragraphsOf(e).map((p) => `${p.bullet ? p.bullet.text : ''}${p.runs.map((r) => r.text ?? '').join('')}`).join('\n');

/** Writes `lines` into shape `e`, each a paragraph, with the look of the shape's first run (and first bullet, when
    `bullets` is true, or when the shape had bullets and `bullets` is not false). */
function setLines(e, lines, { bullets } = {}) {
  const paras = paragraphsOf(e);
  const firstRun = paras.flatMap((p) => p.runs).find((r) => typeof r.text === 'string') ?? { text: '', style: e.textStyle ? { fontFamily: e.textStyle.fontFamily, fontSize: e.textStyle.fontSize, color: e.textStyle.color } : {} };
  const firstBullet = paras.find((p) => p.bullet)?.bullet;
  const brk = paras.find((p) => p.brk)?.brk ?? { text: '\n', style: firstRun.style };
  const useBullets = bullets ?? !!firstBullet;
  const bulletSeg = firstBullet ?? { text: '• ', style: firstRun.style, bulletInfo: { char: '•', sizePercent: 100, ownedByParagraph: true }, paragraphProperties: { paragraphMarginLeft: 24, paragraphIndent: -24 } };
  const segs = [];
  lines.forEach((line, i) => {
    if (i) segs.push(structuredClone(brk));
    if (useBullets) segs.push(structuredClone(bulletSeg));
    const { text: _t, bulletInfo, ...rest } = firstRun;
    segs.push({ ...structuredClone(rest), ...(!useBullets && bulletInfo && !isBullet(firstRun) ? { bulletInfo: { none: true, ownedByParagraph: true } } : {}), text: plain(line) });
  });
  e.textSegments = segs;
  e.text = segs.map((s) => s.text).join('');
}

/** Replaces `find` by `put` inside the runs of shape `e` (each run on its own, so the look stays). Count of changes. */
function replaceIn(e, find, put, caseSensitive) {
  let n = 0;
  const f = caseSensitive ? find : find.toLowerCase();
  for (const seg of e.textSegments ?? []) {
    if (isBullet(seg) || typeof seg.text !== 'string' || seg.text === '\n') continue;
    let t = seg.text;
    let from = 0;
    for (;;) {
      const k = (caseSensitive ? t : t.toLowerCase()).indexOf(f, from);
      if (k < 0) break;
      t = t.slice(0, k) + put + t.slice(k + find.length);
      from = k + put.length;
      n++;
    }
    seg.text = t;
  }
  if (n) e.text = (e.textSegments ?? []).map((s) => s.text).join('');
  return n;
}

// ---------------------------------------------------------------- finding

export function slideAt(slides, at, ctx = {}) {
  if (at === 'selection' || at === 'current') {
    const kid = ctx.current?.();
    if (!kid) fail('No slide is shown');
    return slideAt(slides, kid);
  }
  if (at === 'next' || at === 'previous') {
    const i = slideAt(slides, 'current', ctx);
    return Math.max(0, Math.min(slides.length - 1, i + (at === 'next' ? 1 : -1)));
  }
  const k = plain(at).split('.')[0];
  const i = slides.findIndex((s) => s.kid === k);
  return i >= 0 ? i : fail(`${at}: no such slide now. Slides are ${slides.slice(0, 3).map((s) => s.kid).join(', ')}…; look again`);
}
export function thingAt(slides, at, ctx = {}) {
  if (at === 'selection') {
    const sel = ctx.selection?.();
    if (!sel) fail('Nothing is selected on the slide. Name it, like "s2.e1"');
    return thingAt(slides, sel);
  }
  if (!/^s\d+\.e\d+$/.test(plain(at))) fail(`"${at}" is not a thing on a slide: use "s2.e1" (the ids from look) or "selection"`);
  const s = slides[slideAt(slides, at)];
  const e = (s.elements ?? []).find((x) => x.kid === at);
  return e ? { s, e } : fail(`${at}: not on ${s.kid} now. Look at "${s.kid}"`);
}

const kindOf = (e) => {
  if (e.type === 'text' || e.type === 'shape') {
    const ph = e.placeholderType;
    if (ph === 'title' || ph === 'ctrTitle') return 'title';
    if (ph === 'subTitle') return 'subtitle';
    if (e.type === 'shape' && !plainText(e).trim()) return `shape ${e.shapeType ?? ''}`.trim();
    return paragraphsOf(e).some((p) => p.bullet) ? 'text, bullets' : 'text';
  }
  if (e.type === 'table') return `table ${e.tableData?.rows?.length ?? 0}x${e.tableData?.rows?.[0]?.cells?.length ?? 0}`;
  if (e.type === 'chart') return `chart ${e.chartData?.chartType ?? ''}`.trim();
  if (e.type === 'image' || e.type === 'picture') return 'picture';
  return e.type;
};
const hasText = (e) => e.type === 'text' || e.type === 'shape';

/** A slide's title: its title placeholder, else its first text. */
export function titleOf(s) {
  const t = (s.elements ?? []).find((e) => /^(title|ctrTitle)$/.test(e.placeholderType ?? '')) ?? (s.elements ?? []).find((e) => hasText(e) && plainText(e).trim());
  return t ? plainText(t).split('\n')[0] : '';
}

// ---------------------------------------------------------------- making things

const px = (v, name, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= -max && n <= max * 2 ? n : fail(`${name} ${v}: a number of points on the slide (it is ${max} wide)`);
};
const EMU = 9525; // one px of the slide's canvas (96 per inch)

function newTextBox(s, c, size) {
  const kid = `${s.kid}.e${s.kidNext++}`;
  const x = px(c.x ?? size.width * 0.1, 'x', size.width);
  const y = px(c.y ?? size.height * 0.4, 'y', size.width);
  const w = px(c.w ?? size.width * 0.8, 'w', size.width);
  const h = px(c.h ?? 60, 'h', size.width);
  const fontSize = Number(c.size ?? 20);
  const style = { fontFamily: plain(c.font || 'Calibri'), fontSize: fontSize * (4 / 3), color: c.color ? `#${plain(c.color).replace('#', '')}` : '#000000', ...(c.bold ? { bold: true } : {}) };
  const e = {
    id: `kriya-${kid}`, kid, type: 'text', name: `Text ${kid}`, x, y, width: w, height: h, xEmu: Math.round(x * EMU), yEmu: Math.round(y * EMU), widthEmu: Math.round(w * EMU), heightEmu: Math.round(h * EMU),
    shapeType: 'rect', textStyle: { fontFamily: style.fontFamily, fontSize: style.fontSize, color: style.color, align: c.align ?? 'left', vAlign: 'top', textWrap: 'square' },
    textSegments: [], text: '',
  };
  const lines = Array.isArray(c.text) ? c.text : plain(c.text).split('\n');
  e.textSegments = [{ text: '', style }];
  setLines(e, lines, { bullets: !!c.bullets });
  return e;
}

// ---------------------------------------------------------------- the commands

const RUN = (c) => {
  const f = {};
  if (c.bold !== undefined) f.bold = !!c.bold;
  if (c.italic !== undefined) f.italic = !!c.italic;
  if (c.underline !== undefined) f.underline = c.underline ? 'sng' : undefined;
  if (c.color !== undefined) {
    if (!/^#?[0-9a-f]{6}$/i.test(c.color)) fail(`color "${c.color}": write it as "#C00000"`);
    f.color = `#${c.color.replace('#', '').toUpperCase()}`;
  }
  if (c.size !== undefined) {
    const n = Number(c.size);
    if (!(n >= 4 && n <= 400)) fail(`size ${c.size}: a font size in points, 4 to 400`);
    f.fontSize = n * (4 / 3);
  }
  if (c.font !== undefined) f.fontFamily = plain(c.font);
  return f;
};

/**
 * Runs `commands` on `slides` (changed in place). ctx: { size: {width,height}, nextSlide(): kid, current(), selection(), tick(), clone(slide, kid) }.
 * Returns { check, ids, marks: [{ slide, things }] , show? }.
 */
export async function runCommands(slides, commands, ctx) {
  if (!Array.isArray(commands) || !commands.length) fail('commands: a list of commands, like [{"op":"text","at":"s2.e1","text":"…"}]');
  const ids = [];
  const marks = new Map(); // slide kid → Set of thing kids ('' = the whole slide)
  const mark = (s, e) => (marks.has(s.kid) || marks.set(s.kid, new Set()), marks.get(s.kid).add(e?.kid ?? ''));
  const checks = [];
  let show = null;
  for (const c of commands) {
    await ctx.tick?.();
    if (!c || typeof c !== 'object') fail('each command is an object with "op"');
    switch (c.op) {
      case 'text': {
        const { s, e } = thingAt(slides, c.at, ctx);
        if (!hasText(e)) fail(`${c.at} is a ${kindOf(e)}; it has no text of its own${e.type === 'table' ? ': use "cell"' : ''}`);
        const lines = Array.isArray(c.text) ? c.text.map(plain) : plain(c.text).split('\n');
        if (lines.length > 60) fail('text: at most 60 lines in one shape; split it over slides');
        setLines(e, lines, c.bullets === undefined ? {} : { bullets: !!c.bullets });
        mark(s, e);
        checks.push(`${c.at}: ${short(lines.join(' / '), 60)}`);
        break;
      }
      case 'replace': {
        const find = plain(c.find);
        if (!find) fail('replace: "find" is the text to look for');
        const list = c.at ? (/\./.test(c.at) ? [thingAt(slides, c.at, ctx)] : (slides[slideAt(slides, c.at, ctx)].elements ?? []).map((e) => ({ s: slides[slideAt(slides, c.at, ctx)], e }))) : slides.flatMap((s) => (s.elements ?? []).map((e) => ({ s, e })));
        let n = 0;
        for (const { s, e } of list) {
          let k = 0;
          if (hasText(e)) k = replaceIn(e, find, plain(c.with), c.case === true);
          else if (e.type === 'table')
            for (const row of e.tableData?.rows ?? [])
              for (const cell of row.cells ?? []) {
                for (const r of cell.textRuns ?? []) {
                  const before = r.text ?? '';
                  const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), c.case === true ? 'g' : 'gi');
                  r.text = before.replace(re, () => (k++, plain(c.with)));
                }
                cell.text = (cell.textRuns ?? []).map((r) => r.text).join('');
              }
          if (k) (mark(s, e), (n += k));
        }
        if (!n) fail(`replace: "${short(find, 60)}" is not in ${c.at ?? 'the presentation'}. Look for the exact words first (look "find:…")`);
        checks.push(`replaced ${n}×`);
        break;
      }
      case 'format': {
        const { s, e } = thingAt(slides, c.at, ctx);
        const f = RUN(c);
        if (hasText(e)) {
          const find = c.find === undefined ? null : plain(c.find).toLowerCase();
          for (const seg of e.textSegments ?? []) if (seg.text !== '\n' && (!find || (seg.text ?? '').toLowerCase().includes(find))) seg.style = { ...seg.style, ...f };
          if (c.align) {
            if (!['left', 'center', 'right', 'justify'].includes(c.align)) fail(`align "${c.align}": left, center, right or justify`);
            e.textStyle = { ...e.textStyle, align: c.align };
            for (const seg of e.textSegments ?? []) seg.style = { ...seg.style, align: c.align };
          }
        } else if (e.type === 'table') {
          for (const row of e.tableData?.rows ?? []) for (const cell of row.cells ?? []) for (const r of cell.textRuns ?? []) Object.assign(r, f);
        } else fail(`${c.at} is a ${kindOf(e)}: no text to format`);
        if (c.fill !== undefined) {
          if (!/^#?[0-9a-f]{6}$/i.test(c.fill)) fail(`fill "${c.fill}": write it as "#FFF1D6"`);
          e.shapeStyle = { ...e.shapeStyle, fillMode: 'solid', fillColor: `#${c.fill.replace('#', '').toUpperCase()}` };
          delete e.shapeStyle.fillColorXml;
        }
        mark(s, e);
        checks.push(`${c.at}: formatted`);
        break;
      }
      case 'fill': {
        const { s, e } = thingAt(slides, c.at, ctx);
        if (!/^#?[0-9a-f]{6}$/i.test(c.color ?? '')) fail(`fill: "color" as "#E8930C"`);
        e.shapeStyle = { ...e.shapeStyle, fillMode: 'solid', fillColor: `#${c.color.replace('#', '').toUpperCase()}` };
        delete e.shapeStyle.fillColorXml;
        mark(s, e);
        checks.push(`${c.at}: fill ${c.color}`);
        break;
      }
      case 'place': {
        const { s, e } = thingAt(slides, c.at, ctx);
        for (const [k, key, emu] of [['x', 'x', 'xEmu'], ['y', 'y', 'yEmu'], ['w', 'width', 'widthEmu'], ['h', 'height', 'heightEmu']])
          if (c[k] !== undefined) {
            e[key] = px(c[k], k, ctx.size.width);
            e[emu] = Math.round(e[key] * EMU);
          }
        mark(s, e);
        checks.push(`${c.at}: at ${Math.round(e.x)},${Math.round(e.y)} size ${Math.round(e.width)}x${Math.round(e.height)}`);
        break;
      }
      case 'delete': {
        if (/^s\d+$/.test(plain(c.at))) fail('delete takes a thing on a slide ("s2.e3"); a whole slide: "slide.delete"');
        const { s, e } = thingAt(slides, c.at, ctx);
        s.elements = s.elements.filter((x) => x !== e);
        mark(s, null);
        checks.push(`deleted ${c.at}`);
        break;
      }
      case 'textbox': {
        const s = slides[slideAt(slides, c.at, ctx)];
        const e = newTextBox(s, c, ctx.size);
        (s.elements ??= []).push(e);
        ids.push(e.kid);
        mark(s, e);
        checks.push(`${e.kid}: new text`);
        break;
      }
      case 'cell': {
        const { s, e } = thingAt(slides, c.at, ctx);
        if (e.type !== 'table') fail(`${c.at} is not a table`);
        const rows = e.tableData?.rows ?? [];
        const cell = rows[Number(c.row) - 1]?.cells?.[Number(c.col) - 1];
        if (!cell) fail(`${c.at}: no cell at row ${c.row}, column ${c.col}; it has ${rows.length} rows and ${rows[0]?.cells?.length ?? 0} columns (1 is the first)`);
        const first = cell.textRuns?.[0] ?? { fontSize: cell.style?.fontSize, color: cell.style?.color };
        cell.textRuns = [{ ...first, ...RUN(c), text: plain(c.text) }];
        cell.text = plain(c.text);
        mark(s, e);
        checks.push(`${c.at} row ${c.row} col ${c.col}: ${short(plain(c.text), 40)}`);
        break;
      }
      case 'notes': {
        const s = slides[slideAt(slides, c.at, ctx)];
        const style = s.notesSegments?.[0]?.style ?? {};
        s.notes = plain(c.text);
        s.notesSegments = plain(c.text).split('\n').flatMap((t, i) => (i ? [{ text: '\n', style }, { text: t, style }] : [{ text: t, style }]));
        mark(s, null);
        checks.push(`${s.kid} notes: ${short(plain(c.text), 50)}`);
        break;
      }
      case 'slide.add': {
        // A new slide is a copy of a slide of this deck ("like", else the one it goes after), its texts then replaced.
        const after = c.after !== undefined ? slideAt(slides, c.after, ctx) : slides.length - 1;
        const like = slides[c.like !== undefined ? slideAt(slides, c.like, ctx) : Math.max(0, after)];
        if (!like) fail('slide.add: the deck has no slide to copy the look from');
        const s = ctx.clone(like);
        const texts = (s.elements ?? []).filter(hasText);
        const title = texts.find((e) => /^(title|ctrTitle)$/.test(e.placeholderType ?? '')) ?? texts[0];
        let body = texts.find((e) => e !== title && plainText(e).trim()) ?? texts.find((e) => e !== title);
        if (c.title !== undefined) title ? setLines(title, [plain(c.title)]) : fail('slide.add: the slide it copies has no title to fill; use "textbox"');
        if (c.bullets !== undefined || c.text !== undefined) {
          const lines = c.bullets ?? plain(c.text).split('\n');
          if (body) setLines(body, lines.map(plain), { bullets: c.bullets !== undefined });
          else s.elements.push((body = newTextBox(s, { text: lines, bullets: c.bullets !== undefined, y: ctx.size.height * 0.25, h: ctx.size.height * 0.6 }, ctx.size)));
        }
        if (c.keep !== true) {
          // Only the title and the body go over; what else stood on the copied slide was its own content.
          s.elements = s.elements.filter((e) => e === title || e === body);
          if (c.title === undefined && title) setLines(title, ['']);
        }
        s.notes = '';
        s.notesSegments = [];
        slides.splice(after + 1, 0, s);
        ids.push(s.kid);
        mark(s, null);
        show = s.kid;
        checks.push(`${s.kid}: new slide after ${slides[after]?.kid ?? 'the start'}`);
        break;
      }
      case 'slide.delete': {
        const i = slideAt(slides, c.at, ctx);
        if (slides.length < 2) fail('slide.delete: a presentation keeps one slide');
        checks.push(`deleted slide ${slides[i].kid}`);
        slides.splice(i, 1);
        break;
      }
      case 'slide.move': {
        const i = slideAt(slides, c.at, ctx);
        const [s] = slides.splice(i, 1);
        if (c.after === undefined && c.before === undefined) fail('slide.move: say "after" or "before" which slide (or "first")');
        const to = c.before === 'first' || c.after === 'start' ? 0 : c.after !== undefined ? slideAt(slides, c.after, ctx) + 1 : slideAt(slides, c.before, ctx);
        slides.splice(to, 0, s);
        mark(s, null);
        show = s.kid;
        checks.push(`${s.kid} is now slide ${to + 1}`);
        break;
      }
      case 'slide.hide': {
        const s = slides[slideAt(slides, c.at, ctx)];
        s.hidden = c.hidden !== false;
        mark(s, null);
        checks.push(`${s.kid} ${s.hidden ? 'hidden' : 'shown'} in the show`);
        break;
      }
      case 'show': {
        show = slides[slideAt(slides, c.at, ctx)].kid;
        checks.push(`showing ${show}`);
        break;
      }
      default:
        fail(`"${c.op}" is not a command. Commands: text, replace, format, fill, place, delete, textbox, cell, notes, slide.add, slide.delete, slide.move, slide.hide, show`);
    }
  }
  return { ids, marks: [...marks].map(([slide, set]) => ({ slide, things: [...set].filter(Boolean) })), check: checks.join('; '), show };
}

// ---------------------------------------------------------------- what Kriya reads

export function thingLine(e, width = 200) {
  const where = `at ${Math.round(e.x ?? 0)},${Math.round(e.y ?? 0)} ${Math.round(e.width ?? 0)}x${Math.round(e.height ?? 0)}`;
  let body = '';
  if (hasText(e)) body = short(shownText(e).replace(/\n/g, ' / '), width);
  else if (e.type === 'table') body = short((e.tableData?.rows ?? []).slice(0, 8).map((r) => (r.cells ?? []).map((c) => short(c.text ?? '', 24)).join(' | ')).join(' / '), width * 2);
  else if (e.type === 'chart') body = short(`${(e.chartData?.series ?? []).map((s) => `${s.name}: ${(s.values ?? []).slice(0, 12).join(', ')}`).join('; ')} (by ${(e.chartData?.categories ?? []).slice(0, 12).join(', ')})`, width);
  else if (e.altText) body = short(`"${e.altText}"`, width);
  return `${e.kid} [${kindOf(e)}, ${where}] ${body}`.trimEnd();
}

/** look({what}): "" (all slides, titles), "s3" (that slide), "notes", "find:words", "selection". */
export function lookText(slides, what = '', ctx = {}, max = 3200) {
  const w = plain(what).trim();
  let lines;
  if (!w || w === 'all' || w === 'outline') lines = slides.map((s, i) => `${s.kid} (slide ${i + 1}${s.hidden ? ', hidden' : ''}) ${short(titleOf(s), 80)}${(s.elements ?? []).length ? ` · ${(s.elements ?? []).length} things` : ''}`);
  else if (w === 'notes') lines = slides.filter((s) => (s.notes ?? '').trim()).map((s) => `${s.kid} notes: ${short(s.notes.replace(/\n/g, ' / '), 300)}`);
  else if (w.startsWith('find:')) {
    const f = w.slice(5).toLowerCase();
    lines = slides.flatMap((s) => (s.elements ?? []).filter((e) => thingLine(e, 2000).toLowerCase().includes(f)).map((e) => thingLine(e, 200)));
    if (!lines.length) lines = [`"${w.slice(5)}" is not on any slide`];
  } else if (w === 'selection') {
    const sel = ctx.selection?.();
    lines = sel ? [thingLine(thingAt(slides, sel).e, 2000)] : [`Nothing selected; slide ${ctx.current?.() ?? '?'} is shown`];
  } else {
    const s = slides[slideAt(slides, w, ctx)];
    lines = [`${s.kid} (slide ${slides.indexOf(s) + 1}${s.hidden ? ', hidden' : ''})`, ...(s.elements ?? []).map((e) => thingLine(e, 600)), ...((s.notes ?? '').trim() ? [`notes: ${short(s.notes.replace(/\n/g, ' / '), 600)}`] : [])];
  }
  let text = '';
  let shown = 0;
  for (const l of lines) {
    if (text.length + l.length + 1 > max) break;
    text += `${l}\n`;
    shown++;
  }
  return { text: text.trimEnd(), ...(shown < lines.length ? { more: `${lines.length - shown} more lines: look at one slide, like "s${shown + 1}"` } : {}) };
}

export function summaryOf(slides, size, name) {
  const titles = slides.slice(0, 10).map((s) => `${s.kid} ${short(titleOf(s), 36)}`);
  return short(`${name}: ${slides.length} slides, ${Math.round(size.width)}x${Math.round(size.height)}. ${titles.join('; ')}${slides.length > 10 ? '; …' : ''}`, 600);
}
