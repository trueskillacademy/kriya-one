// Document: Kriya's commands on the Word model of ooxml-core (`loadDocx(bytes).model`, or the editor's
// `documentModel`). Pure: runs in Node for the tests. The parts are the model's top-level blocks (paragraphs, tables
// and the rest), each with Kriya's id `kid` ("b1", "b2", …; new ones count on).
// A wrong command throws an Error whose message tells the model what to do differently, and nothing changes.

export const textOf = (p) => (p.runs ?? []).map((r) => r.text ?? '').join('');
const plain = (s) => String(s ?? '');
const fail = (m) => {
  throw new Error(m);
};

/** Gives every block a `kid`; `next` is the counter to go on from. */
export function nameBlocks(blocks, next = 1) {
  for (const b of blocks) if (!b.kid) b.kid = `b${next++}`;
  return next;
}

// ---------------------------------------------------------------- styles and lists

export function styleId(model, want) {
  const styles = model.paragraphStyles?.styles ?? {};
  const w = plain(want).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!w || w === 'normal' || w === 'body') return styles.Normal ? 'Normal' : undefined;
  for (const [id, s] of Object.entries(styles)) if (id.toLowerCase() === w.replace(/ /g, '') || (s.name ?? '').toLowerCase() === w) return id;
  const h = w.match(/^(?:heading|h) ?([1-9])$/);
  if (h && styles[`Heading${h[1]}`]) return `Heading${h[1]}`;
  if (w === 'title' && styles.Title) return 'Title';
  const names = Object.entries(styles).filter(([, s]) => s.quickFormat).map(([id, s]) => s.name ?? id).slice(0, 14);
  return fail(`No paragraph style "${want}" in this document. It has: ${names.join(', ')}. Or use "format" for size and bold`);
}
const styleName = (model, id) => model.paragraphStyles?.styles?.[id]?.name ?? id;

/** A list of the kind ('bullet' | 'number'): one the document already has, else a new one added to its numbering. */
export function listNum(model, kind) {
  const cat = (model.numberingCatalog ??= { abstractNums: {}, nums: {}, warnings: [] });
  cat.abstractNums ??= {};
  cat.nums ??= {};
  const fmt = kind === 'bullet' ? 'bullet' : 'decimal';
  for (const [id, n] of Object.entries(cat.nums)) if (cat.abstractNums[n.abstractNumId]?.levels?.[0]?.numFmt === fmt) return Number(id);
  const ids = [...Object.keys(cat.abstractNums), ...Object.keys(cat.nums)].map(Number).filter(Number.isFinite);
  const a = String(Math.max(0, ...ids) + 1);
  const n = String(Number(a) + 1);
  const BULLETS = ['•', '◦', '▪'];
  cat.abstractNums[a] = { id: a, levels: Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => [i, { level: i, start: 1, numFmt: fmt, lvlText: fmt === 'bullet' ? BULLETS[i % 3] : `%${i + 1}.`, lvlJc: 'left', indentLeftTwips: 720 * (i + 1), hangingTwips: 360, suffix: 'tab' }])) };
  cat.nums[n] = { id: n, abstractNumId: a };
  return Number(n);
}
const listKind = (model, p) => {
  if (!p.numbering) return '';
  const n = model.numberingCatalog?.nums?.[p.numbering.numId];
  const f = model.numberingCatalog?.abstractNums?.[n?.abstractNumId]?.levels?.[p.numbering.level ?? 0]?.numFmt;
  return f === 'bullet' ? 'bullet' : f ? 'number' : 'list';
};

// ---------------------------------------------------------------- finding

/** `at`: "b3", "b3:b7", "selection"; → the indexes of the blocks, in order. */
export function blocksAt(blocks, at, ctx = {}) {
  if (at === 'selection') {
    const s = ctx.selection?.();
    if (!s?.kids?.length) fail('Nothing is selected in the document. Name the paragraph, like "b3"');
    return blocksAt(blocks, s.kids.length > 1 ? `${s.kids[0]}:${s.kids.at(-1)}` : s.kids[0]);
  }
  const m = plain(at).trim().match(/^(b\d+)(?:\s*:\s*(b\d+))?$/);
  if (!m) fail(`"${at}" is not a place: use "b3", "b3:b7" or "selection" (the ids from look)`);
  const i = blocks.findIndex((b) => b.kid === m[1]);
  if (i < 0) fail(`${m[1]}: no such paragraph now. Look again`);
  if (!m[2]) return [i];
  const j = blocks.findIndex((b) => b.kid === m[2]);
  if (j < 0) fail(`${m[2]}: no such paragraph now. Look again`);
  return Array.from({ length: Math.abs(j - i) + 1 }, (_, k) => Math.min(i, j) + k);
}
const para = (blocks, i, what) => (blocks[i].type === 'paragraph' ? blocks[i] : fail(`${blocks[i].kid} is a ${blocks[i].type}, not a paragraph: ${what}`));
const table = (blocks, at) => {
  const [i] = blocksAt(blocks, at);
  return blocks[i].type === 'table' ? blocks[i] : fail(`${blocks[i].kid} is not a table`);
};

/** Every paragraph of the body, those inside table cells too. */
function* allParagraphs(blocks) {
  for (const b of blocks) {
    if (b.type === 'paragraph') yield b;
    else if (b.type === 'table') for (const row of b.rows ?? []) for (const cell of row ?? []) for (const p of cell?.paragraphs ?? []) if (p.type === 'paragraph') yield p;
  }
}

// ---------------------------------------------------------------- text inside runs

/** Replaces text[from..to) of a paragraph by `put`, keeping each run's formatting; the new text takes the format of
    the run where it starts. `style` (optional) is applied to the new text only. */
function spliceText(p, from, to, put, style = {}) {
  const fmtOf = ({ text: _t, ...rest }) => rest;
  const out = [];
  let pos = 0;
  let placed = false;
  let last = null;
  for (const r of p.runs ?? []) {
    if (typeof r.text !== 'string') {
      out.push(r);
      continue;
    }
    const a = pos;
    const b = pos + r.text.length;
    pos = b;
    if (!r.text.length) {
      // An empty run holds a footnote mark, a picture or a field: it stays unless it is inside what is replaced.
      if (a <= from || a >= to) out.push(r);
      continue;
    }
    last = r;
    if (a < from) out.push({ ...r, text: r.text.slice(0, Math.min(r.text.length, from - a)) });
    if (!placed && from >= a && from < b) {
      if (put) out.push({ ...fmtOf(r), ...style, text: put });
      placed = true;
    }
    if (b > to && b > from) out.push({ ...r, text: r.text.slice(Math.max(0, to - a)) });
  }
  if (!placed && put) out.push({ ...(last ? fmtOf(last) : {}), ...style, text: put });
  const kept = new Set(p.runs ?? []);
  p.runs = out.filter((r) => typeof r.text !== 'string' || r.text.length || r.break || (kept.has(r) && !r.text));
}

/** Puts `fmt` on text[from..to) of a paragraph, splitting runs where needed. */
function formatText(p, from, to, fmt) {
  const out = [];
  let pos = 0;
  for (const r of p.runs ?? []) {
    if (typeof r.text !== 'string') {
      out.push(r);
      continue;
    }
    const a = pos;
    const b = pos + r.text.length;
    pos = b;
    if (b <= from || a >= to) {
      out.push(r);
      continue;
    }
    const i = Math.max(0, from - a);
    const j = Math.min(r.text.length, to - a);
    if (i) out.push({ ...r, text: r.text.slice(0, i) });
    out.push({ ...r, ...fmt, text: r.text.slice(i, j) });
    if (j < r.text.length) out.push({ ...r, text: r.text.slice(j) });
  }
  p.runs = out;
}

const RUN_FMT = { bold: 'bold', italic: 'italic', underline: 'underline', strike: 'strike', color: 'color', size: 'fontSize', font: 'fontFamily', highlight: 'highlight' };
function runFormat(c) {
  const f = {};
  for (const [k, to] of Object.entries(RUN_FMT))
    if (c[k] !== undefined) {
      if (k === 'color') {
        if (!/^#?[0-9a-f]{6}$/i.test(c.color)) fail(`color "${c.color}": write it as "#C00000"`);
        f.color = `#${c.color.replace('#', '').toUpperCase()}`;
      } else if (k === 'size') {
        const n = Number(c.size);
        if (!(n >= 4 && n <= 200)) fail(`size ${c.size}: a font size in points, 4 to 200`);
        f.fontSize = n;
        f.fontSizeComplexScript = n;
      } else if (k === 'bold' || k === 'italic') {
        f[to] = !!c[k];
        f[`${to}ComplexScript`] = !!c[k];
      } else if (k === 'highlight') f.highlight = c.highlight === false || c.highlight === 'none' ? undefined : plain(c.highlight);
      else f[to] = k === 'font' ? plain(c[k]) : !!c[k];
    }
  return f;
}

// ---------------------------------------------------------------- making blocks

export function makeParagraph(model, x, kid) {
  const item = typeof x === 'string' ? { text: x } : x ?? {};
  const text = plain(item.text);
  if (text.includes('\n')) fail('A paragraph has no line breaks: give each line as its own item in "paragraphs"');
  const p = { type: 'paragraph', id: kid, kid, runs: text ? [{ text, ...runFormat(item) }] : [] };
  const st = plain(item.style).toLowerCase();
  if (st === 'bullet' || st === 'number') {
    p.style = model.paragraphStyles?.styles?.ListParagraph ? 'ListParagraph' : undefined;
    p.numbering = { numId: listNum(model, st), level: Math.max(0, Math.min(8, Number(item.level ?? 0) | 0)) };
  } else if (st) p.style = styleId(model, item.style);
  if (item.align) p.align = alignOf(item.align);
  return p;
}
const alignOf = (a) => (['left', 'center', 'right', 'justify'].includes(a) ? a : fail(`align "${a}": left, center, right or justify`));

export function makeTable(model, x, kid) {
  const rows = x.rows;
  if (!Array.isArray(rows) || !rows.length || !rows.every(Array.isArray)) fail('table: "rows" is a list of rows, each a list of cell texts');
  const cols = Math.max(...rows.map((r) => r.length));
  if (cols > 30 || rows.length > 500) fail('table: at most 30 columns and 500 rows in one command');
  // Width of the text area in twips (A4 or the document's page), shared out evenly, the same on the table and on every cell.
  const sec = model.sections?.[0];
  const width = Math.max(2000, (sec?.pageWidthTwips ?? 11906) - (sec?.marginLeftTwips ?? 1440) - (sec?.marginRightTwips ?? 1440));
  const w = Math.floor(width / cols);
  const line = { style: 'single', sizeEighthPoints: 4 };
  return {
    type: 'table', id: kid, kid, structureEditable: true, grid: Array(cols).fill(w), widthTwips: w * cols, layout: 'fixed',
    borders: { top: line, bottom: line, left: line, right: line, insideH: line, insideV: line },
    rows: rows.map((r, ri) => Array.from({ length: cols }, (_, ci) => ({
      widthTwips: w,
      ...(ri === 0 && x.header !== false && x.fill !== null ? { shadingFill: `#${plain(x.fill ?? 'F2F2F2').replace('#', '')}` } : {}),
      paragraphs: [{ type: 'paragraph', id: `${kid}-r${ri}c${ci}p0`, runs: [{ text: plain(r[ci]), ...(ri === 0 && x.header !== false ? { bold: true, boldComplexScript: true } : {}) }] }],
    }))),
  };
}

// ---------------------------------------------------------------- the commands

/**
 * Runs `commands` on `blocks` (changed in place). ctx: { model, next(): new kid, selection(), tick() }.
 * Returns { check, ids, marks } — marks: kids to mark on the page.
 */
export async function runCommands(blocks, commands, ctx) {
  if (!Array.isArray(commands) || !commands.length) fail('commands: a list of commands, like [{"op":"text","at":"b3","text":"…"}]');
  const { model } = ctx;
  const ids = [];
  const marks = new Set();
  const checks = [];
  for (const c of commands) {
    await ctx.tick?.();
    if (!c || typeof c !== 'object') fail('each command is an object with "op"');
    const where = (i) => blocks[i].kid;
    switch (c.op) {
      case 'text': {
        const [i] = blocksAt(blocks, c.at, ctx);
        const p = para(blocks, i, 'use "cell" for a table');
        if (plain(c.text).includes('\n')) fail('"text" is one paragraph: for more, use "insert" with "paragraphs"');
        // Only the part that differs is replaced: the look, links and footnote marks of the rest stay.
        const was = textOf(p);
        const now = plain(c.text);
        let a = 0;
        while (a < was.length && a < now.length && was[a] === now[a]) a++;
        let z = 0;
        while (z < was.length - a && z < now.length - a && was[was.length - 1 - z] === now[now.length - 1 - z]) z++;
        if (was !== now) spliceText(p, a, was.length - z, now.slice(a, now.length - z));
        marks.add(p.kid);
        checks.push(`${p.kid}: ${plain(c.text).slice(0, 60)}`);
        break;
      }
      case 'replace': {
        const find = plain(c.find);
        if (!find) fail('replace: "find" is the text to look for');
        const scope = c.at ? blocksAt(blocks, c.at, ctx).map((i) => blocks[i]) : blocks;
        let n = 0;
        for (const b of scope)
          for (const p of allParagraphs([b])) {
            let t = textOf(p);
            let from = 0;
            for (;;) {
              const k = c.case === true ? t.indexOf(find, from) : t.toLowerCase().indexOf(find.toLowerCase(), from);
              if (k < 0) break;
              spliceText(p, k, k + find.length, plain(c.with));
              n++;
              marks.add(b.kid);
              t = textOf(p);
              from = k + plain(c.with).length;
              if (c.all === false) break;
            }
            if (n && c.all === false) break;
          }
        if (!n) fail(`replace: "${find.slice(0, 60)}" is not in ${c.at ?? 'the document'}. Look for the exact words first (look "find:…")`);
        checks.push(`replaced ${n}×`);
        break;
      }
      case 'insert': {
        const anchor = c.after ?? c.before;
        let at = blocks.length;
        if (anchor !== undefined) {
          const idx = blocksAt(blocks, anchor, ctx);
          at = c.after !== undefined ? idx.at(-1) + 1 : idx[0];
        }
        const made = [];
        if (c.table) made.push(makeTable(model, c.table, ctx.next()));
        for (const x of c.paragraphs ?? (c.text !== undefined ? [{ text: c.text, style: c.style }] : [])) made.push(makeParagraph(model, x, ctx.next()));
        if (!made.length) fail('insert: give "paragraphs": [{"text":"…","style":"Heading 2"}] or "table": {"rows":[[…]]}');
        if (made.length > 400) fail('insert: at most 400 paragraphs in one command; send more in the next do');
        blocks.splice(at, 0, ...made);
        for (const b of made) (ids.push(b.kid), marks.add(b.kid));
        checks.push(`${made.length} new after ${at ? blocks[at - 1].kid : 'the start'}`);
        break;
      }
      case 'delete': {
        const idx = blocksAt(blocks, c.at, ctx);
        if (idx.length >= blocks.length) fail('delete: a document keeps at least one paragraph');
        const gone = idx.map(where);
        blocks.splice(idx[0], idx.length);
        checks.push(`deleted ${gone.join(', ')}`);
        break;
      }
      case 'move': {
        const idx = blocksAt(blocks, c.at, ctx);
        const moving = blocks.splice(idx[0], idx.length);
        const anchor = c.after ?? c.before;
        if (anchor === undefined) fail('move: say "after" or "before" which paragraph');
        let target;
        try {
          target = blocksAt(blocks, anchor, ctx);
        } catch (e) {
          blocks.splice(idx[0], 0, ...moving);
          throw new Error(`move: ${e.message} (it cannot go inside what moves)`);
        }
        const at = c.after !== undefined ? target.at(-1) + 1 : target[0];
        blocks.splice(at, 0, ...moving);
        for (const b of moving) marks.add(b.kid);
        checks.push(`moved ${moving.map((b) => b.kid).join(', ')}`);
        break;
      }
      case 'style': {
        const st = plain(c.style).toLowerCase();
        for (const i of blocksAt(blocks, c.at, ctx)) {
          const p = para(blocks, i, 'styles are for paragraphs');
          if (st === 'bullet' || st === 'number') {
            p.numbering = { numId: listNum(model, st), level: Math.max(0, Math.min(8, Number(c.level ?? 0) | 0)) };
            if (model.paragraphStyles?.styles?.ListParagraph) p.style = 'ListParagraph';
          } else {
            delete p.numbering;
            p.style = styleId(model, c.style);
          }
          marks.add(p.kid);
        }
        checks.push(`${c.at}: ${c.style}`);
        break;
      }
      case 'format': {
        const fmt = runFormat(c);
        for (const i of blocksAt(blocks, c.at, ctx)) {
          const b = blocks[i];
          for (const p of allParagraphs([b])) {
            if (c.align !== undefined) p.align = alignOf(c.align);
            if (!Object.keys(fmt).length) continue;
            const t = textOf(p);
            if (c.find !== undefined) {
              const k = t.toLowerCase().indexOf(plain(c.find).toLowerCase());
              if (k >= 0) formatText(p, k, k + plain(c.find).length, fmt);
              else continue;
            } else formatText(p, 0, t.length, fmt);
          }
          marks.add(b.kid);
        }
        checks.push(`${c.at}: formatted`);
        break;
      }
      case 'cell': {
        const t = table(blocks, c.at);
        const r = Number(c.row) - 1;
        const k = Number(c.col) - 1;
        const cell = t.rows?.[r]?.[k];
        if (!cell) fail(`${t.kid}: no cell at row ${c.row}, column ${c.col}; it has ${t.rows.length} rows and ${Math.max(...t.rows.map((x) => x.length))} columns (1 is the first)`);
        const p = cell.paragraphs?.find((x) => x.type === 'paragraph') ?? (cell.paragraphs = [{ type: 'paragraph', id: `${t.kid}-r${r}c${k}p0`, runs: [] }])[0];
        spliceText(p, 0, textOf(p).length, plain(c.text), runFormat(c));
        cell.paragraphs = [p, ...cell.paragraphs.filter((x) => x !== p && x.type !== 'paragraph')];
        marks.add(t.kid);
        checks.push(`${t.kid} row ${c.row} col ${c.col}: ${plain(c.text).slice(0, 40)}`);
        break;
      }
      case 'row': {
        const t = table(blocks, c.at);
        if (c.delete !== undefined) {
          const r = Number(c.delete) - 1;
          if (!t.rows[r]) fail(`${t.kid}: no row ${c.delete}`);
          if (t.rows.length < 2) fail(`${t.kid}: a table keeps one row; delete the table instead`);
          t.rows.splice(r, 1);
        } else {
          const after = c.after === undefined ? t.rows.length : Number(c.after);
          const model0 = t.rows[Math.max(0, Math.min(t.rows.length - 1, after - 1))] ?? t.rows[0];
          const cells = c.cells ?? [];
          const row = model0.map((cell, ci) => {
            const p0 = cell.paragraphs?.find((x) => x.type === 'paragraph');
            const run0 = p0?.runs?.find((x) => typeof x.text === 'string') ?? {};
            const { text: _t, ...fmt } = run0;
            const { paragraphs: _p, ...cellProps } = cell;
            return { ...cellProps, paragraphs: [{ type: 'paragraph', ...(p0?.style ? { style: p0.style } : {}), ...(p0?.align ? { align: p0.align } : {}), id: `${t.kid}-n${ci}`, runs: [{ ...fmt, text: plain(cells[ci]) }] }] };
          });
          t.rows.splice(Math.max(0, Math.min(t.rows.length, after)), 0, row);
        }
        marks.add(t.kid);
        checks.push(`${t.kid}: ${t.rows.length} rows`);
        break;
      }
      case 'pagebreak': {
        const [i] = blocksAt(blocks, c.after, ctx);
        const p = { type: 'paragraph', id: ctx.next(), runs: [{ text: '', break: 'page' }] };
        p.kid = p.id;
        blocks.splice(i + 1, 0, p);
        ids.push(p.kid);
        checks.push(`page break after ${blocks[i].kid}`);
        break;
      }
      default:
        fail(`"${c.op}" is not a command. Commands: text, replace, insert, delete, move, style, format, cell, row, pagebreak`);
    }
  }
  return { ids, marks: [...marks], check: checks.join('; ') };
}

// ---------------------------------------------------------------- what Kriya reads

const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export function blockLine(model, b, width = 300) {
  if (b.type === 'paragraph') {
    const t = textOf(b);
    const kind = listKind(model, b);
    const st = b.style && b.style !== 'Normal' ? styleName(model, b.style) : '';
    const brk = (b.runs ?? []).some((r) => r.break === 'page') ? 'page break' : '';
    const tag = [st && !(kind && /list/i.test(st)) ? st : '', kind, brk, b.align && b.align !== 'left' ? b.align : ''].filter(Boolean).join(', ');
    return `${b.kid}${tag ? ` [${tag}]` : ''} ${short(t, width)}`;
  }
  if (b.type === 'table') {
    const rows = b.rows ?? [];
    const cols = Math.max(0, ...rows.map((r) => r.length));
    const cell = (c) => (c?.paragraphs ?? []).filter((p) => p.type === 'paragraph').map(textOf).join(' ');
    const body = rows.slice(0, 12).map((r) => r.map((c) => short(cell(c), 30)).join(' | ')).join(' / ');
    return `${b.kid} [table ${rows.length}x${cols}] ${short(body, width * 2)}${rows.length > 12 ? ` / … ${rows.length - 12} more rows` : ''}`;
  }
  return `${b.kid} [${b.type}]`;
}

/** look({what}): "outline", "b1:b40", "find:words", "selection", "" (the start). */
export function lookText(model, blocks, what = '', ctx = {}, max = 3200) {
  const w = plain(what).trim();
  let lines;
  if (!w || w === 'all') lines = blocks.map((b) => blockLine(model, b, 200));
  else if (w === 'outline') lines = blocks.filter((b) => b.type === 'table' || /^(Heading\d|Title)$/.test(b.style ?? '')).map((b) => blockLine(model, b, 100));
  else if (w.startsWith('find:')) {
    const f = w.slice(5).toLowerCase();
    lines = blocks.filter((b) => [...allParagraphs([b])].some((p) => textOf(p).toLowerCase().includes(f))).map((b) => blockLine(model, b, 300));
    if (!lines.length) lines = [`"${w.slice(5)}" is not in the document`];
  } else lines = blocksAt(blocks, w, ctx).map((i) => blockLine(model, blocks[i], 2000));
  let text = '';
  let shown = 0;
  for (const l of lines) {
    if (text.length + l.length + 1 > max) break;
    text += `${l}\n`;
    shown++;
  }
  const more = shown < lines.length ? `${lines.length - shown} more: look "${blocks.find((b) => lines[shown].startsWith(`${b.kid} `))?.kid ?? ''}:${blocks.at(-1).kid}"` : undefined;
  return { text: text.trimEnd(), ...(more ? { more } : {}) };
}

export function summaryOf(model, blocks, name) {
  const paras = blocks.filter((b) => b.type === 'paragraph');
  const words = paras.reduce((n, p) => n + (textOf(p).match(/\S+/g)?.length ?? 0), 0);
  const heads = blocks.filter((b) => /^(Heading[12]|Title)$/.test(b.style ?? '')).slice(0, 8).map((b) => `${b.kid} ${short(textOf(b), 40)}`);
  return short(`${name}: ${blocks.length} parts (${paras.length} paragraphs, ${blocks.length - paras.length} tables or other), about ${words} words, ids b1 to ${blocks.at(-1)?.kid}.${heads.length ? ` Headings: ${heads.join('; ')}.` : ''}`, 600);
}
