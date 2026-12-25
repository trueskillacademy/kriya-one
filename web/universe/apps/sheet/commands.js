// The commands of Sheet's `do`. Each is read and checked first (`plan`), which changes nothing and says where it will
// write; only when all of them are fine does any run.
import { FUNCTION_CATALOG, columnIndex, columnLabel, formulaPolicyIssue, isCellError, styleAt, usedRange, validateSheetName } from '../../../vendor/ooxml-sheet/core.js';
import { MAX_COL, MAX_ROW, SheetError, absolute, cellName, colsOf, fail, intersect, one, rangeName, resolveRef, rowsOf, sheetIndex, size, splitRef } from './refs.js';

export const MAX_CELLS = 10_000;
export const MAX_COMMANDS = 200;
const TEXT_MOST = 32_767;
const EMU = 9525;
export const CHART_COLORS = ['1C3EBA', 'E8930C', '2E7D6B', '8A4FBF', 'C4314B', '4A6FA5', '7A8B2A', '5B6472'];
export const CHART_SIZE = [420, 260];

const KNOWN = new Set(FUNCTION_CATALOG.map((f) => String(f.name ?? f).toUpperCase()));

/** The formula without "=", or a plain message about what is wrong with it. */
function formula(text, where) {
  const f = text.slice(1).trim();
  const issue = formulaPolicyIssue(f);
  if (issue) fail(`${where}: this formula is not allowed, ${issue.reason}`);
  for (const [, name] of f.replace(/"(?:[^"]|"")*"/g, '""').matchAll(/([A-Za-z_][\w.]*)\s*\(/g))
    if (KNOWN.size && !KNOWN.has(name.toUpperCase()) && !/^_xl/i.test(name)) fail(`${where}: Sheet has no function ${name}`);
  return f;
}

const colorOf = (v, what) => {
  const m = typeof v === 'string' && v.trim().match(/^#?([0-9a-f]{6})$/i);
  return m ? { rgb: `FF${m[1].toUpperCase()}` } : fail(`"${what}" is a colour such as "#FFF1D6"`);
};
const number = (v, what, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : fail(`"${what}" is a number from ${lo} to ${hi}`));
const words = (v, what, list) => (list.includes(v) ? v : fail(`"${what}" is one of ${list.join(', ')}`));
const text = (v, what, most = 255) => (typeof v === 'string' && v.trim() && v.length <= most ? v : fail(`"${what}" is text of 1 to ${most} characters`));

function band(ctx, c, name) {
  const { sheet, rest } = splitRef(c[name]);
  const s = c.sheet !== undefined ? sheetIndex(ctx.workbook, c.sheet) : sheet === null ? ctx.active : sheetIndex(ctx.workbook, sheet);
  const isRow = name === 'rows';
  const m = String(rest).trim().match(isRow ? /^(\d+)(?::(\d+))?$/ : /^([A-Za-z]{1,3})(?::([A-Za-z]{1,3}))?$/);
  if (!m) fail(isRow ? '"rows" is "5" or "5:7"' : '"cols" is "C" or "C:E"');
  const [a, b] = [m[1], m[2] ?? m[1]].map((x) => (isRow ? Number(x) - 1 : columnIndex(x))).sort((x, y) => x - y);
  if (a < 0 || b > (isRow ? MAX_ROW : MAX_COL)) fail(`"${name}" is outside the sheet`);
  return { s, axis: isRow ? 'row' : 'col', at: a, count: b - a + 1, range: isRow ? { start: { row: a, col: 0 }, end: { row: b, col: MAX_COL } } : { start: { row: 0, col: a }, end: { row: MAX_ROW, col: b } } };
}

/** One value for one cell, as a person would type it. */
function typed(session, s, row, col, v) {
  if (v === null || v === undefined) return;
  if (typeof v === 'string') session.setCellInput(s, row, col, v);
  else session.setCellValue(s, row, col, v);
}

const OPS = {
  set(ctx, c) {
    const { s, range } = ctx.ref(c.at);
    const rows = Array.isArray(c.rows) ? c.rows : c.value !== undefined ? [[c.value]] : fail('"rows" is a list of rows, each a list of values');
    if (!rows.length || !rows.every(Array.isArray)) fail('"rows" is a list of rows, each a list of values');
    const wide = Math.max(...rows.map((r) => r.length));
    if (!wide) fail('"rows" is empty');
    const { row, col } = range.start;
    const area = { start: { row, col }, end: { row: row + rows.length - 1, col: col + wide - 1 } };
    if (area.end.row > MAX_ROW || area.end.col > MAX_COL) fail('This goes over the edge of the sheet');
    if (size(range) > 1 && (rowsOf(range) < rows.length || colsOf(range) < wide)) fail(`"at" is ${rangeName(range)}, but the rows need ${rangeName(area)}. Give only the first cell`);
    ctx.cells(size(area));
    const seen = [];
    rows.forEach((line, i) => line.forEach((v, j) => {
      const where = cellName(row + i, col + j);
      if (typeof v === 'string') {
        if (v.length > TEXT_MOST) fail(`${where}: a cell holds at most ${TEXT_MOST} characters`);
        if (v.startsWith('=') && v.length > 1) (formula(v, where), seen.push([row + i, col + j]));
      } else if (v !== null && typeof v !== 'boolean' && !(typeof v === 'number' && Number.isFinite(v))) fail(`${where}: a value is text, a number, true, false or null`);
    }));
    return {
      s, writes: [area], shows: seen,
      run: (session) => {
        if (rows.every((r) => r.length === wide && r.every((v) => typeof v === 'number'))) return session.setRangeValues(s, range.start, rows);
        rows.forEach((line, i) => line.forEach((v, j) => typed(session, s, row + i, col + j, v)));
      },
    };
  },

  fill(ctx, c) {
    const { s, range } = ctx.ref(c.at);
    if (typeof c.formula !== 'string' || !c.formula.startsWith('=')) fail('"formula" starts with "="');
    ctx.cells(size(range));
    formula(c.formula, cellName(range.start.row, range.start.col));
    return {
      s, writes: [range], shows: [[range.start.row, range.start.col], [range.end.row, range.end.col]],
      run: (session) => {
        session.setCellInput(s, range.start.row, range.start.col, c.formula);
        if (size(range) === 1) return;
        const { workbook } = session;
        // Only the formula follows along: every cell keeps its own look.
        const looks = [];
        for (let r = range.start.row; r <= range.end.row; r++) for (let k = range.start.col; k <= range.end.col; k++) looks.push(styleAt(workbook, workbook.sheets[s].rows.get(r)?.get(k)?.styleId));
        session.fill(s, one(range.start.row, range.start.col), range, 'copy');
        restoreLooks(session, s, range, looks);
      },
    };
  },

  format(ctx, c) {
    const { s, range } = ctx.ref(c.at);
    const p = {};
    const font = {};
    for (const k of ['bold', 'italic']) if (c[k] !== undefined) font[k] = !!c[k];
    if (c.underline !== undefined) font.underline = c.underline ? 'single' : undefined;
    if (c.size !== undefined) font.size = number(c.size, 'size', 1, 409);
    if (c.color !== undefined) font.color = c.color === null ? undefined : colorOf(c.color, 'color');
    if (Object.keys(font).length) p.font = font;
    if (c.fill !== undefined) p.fill = c.fill === null || c.fill === 'none' ? { type: 'pattern', pattern: 'none' } : { type: 'pattern', pattern: 'solid', fgColor: colorOf(c.fill, 'fill') };
    if (c.num !== undefined) p.numFmt = text(c.num, 'num');
    const al = {};
    if (c.align !== undefined) al.horizontal = words(c.align, 'align', ['left', 'center', 'right', 'general']);
    if (c.wrap !== undefined) al.wrapText = !!c.wrap;
    if (Object.keys(al).length) p.alignment = al;
    const border = c.border === undefined ? null : words(c.border, 'border', ['all', 'outside', 'top', 'bottom', 'none']);
    if (!Object.keys(p).length && !border) fail('format: say what to change, for example "bold":true');
    return {
      s, writes: [range], look: true,
      run: (session) => {
        if (Object.keys(p).length) session.applyStyle(s, [range], p);
        if (border) session.setBorders(s, range, border);
      },
    };
  },

  clear(ctx, c) {
    const { s, range } = ctx.ref(c.at);
    const what = words(c.what ?? 'contents', 'what', ['contents', 'formats', 'all']);
    return { s, writes: [range], run: (session) => session.clearRange(s, range, what) };
  },

  insert: (ctx, c) => bands(ctx, c, true),
  delete: (ctx, c) => bands(ctx, c, false),

  sort(ctx, c) {
    const { s, range: asked } = ctx.ref(c.at);
    const used = usedRange(ctx.workbook.sheets[s]);
    const range = (used && intersect(asked, used)) ?? fail('sort: these cells are empty');
    const col = columnIndex(text(c.by, 'by', 3));
    if (col < range.start.col || col > range.end.col) fail(`sort: column ${c.by} is not in ${rangeName(range)}`);
    ctx.cells(size(range), 200_000);
    return { s, writes: [range], whole: true, run: (session) => session.sort(s, range, [{ col, descending: !!c.desc }], c.header !== false) };
  },

  filter(ctx, c) {
    if (c.at === null) return { s: ctx.active, part: 'filter', run: (session) => session.setAutoFilter(ctx.active, undefined) };
    const { s, range } = ctx.ref(c.at);
    let col;
    if (c.col !== undefined) {
      col = columnIndex(text(c.col, 'col', 3));
      if (col < range.start.col || col > range.end.col) fail(`filter: column ${c.col} is not in ${rangeName(range)}`);
      if (!Array.isArray(c.only) || !c.only.length || c.only.length > 1000) fail('"only" is the list of values to keep');
    }
    return {
      s, part: 'filter',
      run: (session) => {
        session.setAutoFilter(s, range);
        if (col !== undefined) session.filterColumn(s, col, c.only.map(String));
      },
    };
  },

  width(ctx, c) {
    const b = band(ctx, c, 'cols');
    if (b.count > 500) fail('width: at most 500 columns');
    const cols = Array.from({ length: b.count }, (_, i) => b.at + i);
    // The editor counts in characters of the normal font: 7 pixels each and 5 around them.
    const w = c.px === undefined ? 'auto' : Math.max(0, (number(c.px, 'px', 5, 1800) - 5) / 7);
    return { s: b.s, part: 'widths', run: (session) => session.setColumnWidth(b.s, cols, w, ctx.measure) };
  },

  freeze(ctx, c) {
    const s = c.sheet === undefined ? ctx.active : sheetIndex(ctx.workbook, c.sheet);
    const rows = number(c.rows ?? 0, 'rows', 0, 100);
    const cols = number(c.cols ?? 0, 'cols', 0, 50);
    return { s, part: 'freeze', run: (session) => session.setFreeze(s, rows || cols ? { rows, cols } : undefined) };
  },

  merge(ctx, c) {
    const { s, range } = ctx.ref(c.at);
    if (size(range) < 2) fail('merge: give more than one cell');
    ctx.cells(size(range));
    const sheet = ctx.workbook.sheets[s];
    for (let r = range.start.row; r <= range.end.row; r++)
      for (let k = range.start.col; k <= range.end.col; k++) {
        const v = sheet.rows.get(r)?.get(k);
        if ((r !== range.start.row || k !== range.start.col) && v && v.value !== null && !ctx.willWrite(s, r, k)) fail(`merge: ${cellName(r, k)} has something in it that would be lost. Clear it first`);
      }
    return { s, writes: [range], run: (session) => session.merge(s, range, 'merge') };
  },
  unmerge(ctx, c) {
    const { s, range } = ctx.ref(c.at);
    return { s, writes: [range], run: (session) => session.unmerge(s, range) };
  },

  rule(ctx, c) {
    const { s, range } = ctx.ref(c.at);
    const kind = words(c.kind, 'kind', ['scale', 'bars', 'top', 'above', 'below', 'none']);
    const color = c.color === undefined ? { rgb: `FF${CHART_COLORS[0]}` } : colorOf(c.color, 'color');
    const mark = { fill: { type: 'pattern', pattern: 'solid', bgColor: c.color === undefined ? { rgb: 'FFFFE3B0' } : color } };
    const rule = {
      scale: () => ({ type: 'colorScale', thresholds: [{ type: 'min' }, { type: 'max' }], colors: [{ rgb: 'FFFFFFFF' }, color] }),
      bars: () => ({ type: 'dataBar', min: { type: 'min' }, max: { type: 'max' }, color }),
      top: () => ({ type: 'top10', rank: number(c.value ?? 10, 'value', 1, 1000), style: mark }),
      above: () => ({ type: 'cellIs', operator: 'greaterThan', formulas: [String(number(c.value, 'value', -1e300, 1e300))], style: mark }),
      below: () => ({ type: 'cellIs', operator: 'lessThan', formulas: [String(number(c.value, 'value', -1e300, 1e300))], style: mark }),
    }[kind]?.();
    return { s, writes: [range], look: true, run: (session) => (rule ? session.addConditionalFormat(s, { ranges: [range], rules: [{ ...rule, priority: 1 }] }) : session.clearConditionalFormats(s, range)) };
  },

  choices(ctx, c) {
    const { s, range } = ctx.ref(c.at);
    if (!Array.isArray(c.list) || !c.list.length || !c.list.every((x) => (typeof x === 'string' || typeof x === 'number') && !String(x).includes(',') && !String(x).includes('"'))) fail('"list" is a list of values without commas or quotes');
    const f = `"${c.list.join(',')}"`;
    if (f.length > 255) fail('choices: the list is too long (255 characters in all)');
    return { s, writes: [range], look: true, run: (session) => session.setDataValidation(s, { ranges: [range], type: 'list', formula1: f, allowBlank: true, showDropDown: true, showErrorMessage: true }, range) };
  },

  chart(ctx, c) {
    if (c.id !== undefined) return changeChart(ctx, c);
    const series = seriesOf(ctx, c);
    const { s } = series;
    const type = words(c.kind ?? 'column', 'kind', ['column', 'bar', 'line', 'area', 'pie', 'scatter']);
    const [w, h] = c.size === undefined ? CHART_SIZE : [number(c.size?.[0], 'size', 80, 3000), number(c.size?.[1], 'size', 60, 3000)];
    const at = c.at === undefined ? null : ctx.ref(c.at);
    const id = ctx.newId('Chart');
    return {
      s: at?.s ?? s, id, shows: [],
      run: (session) => {
        const on = at?.s ?? s;
        const start = at ? { x: null, cell: at.range.start } : ctx.placeChart(on, w, h, series.area);
        session.addChart(on, {
          chartType: type, name: id, ...(c.title === undefined ? {} : { title: text(c.title, 'title') }), series: series.make(type),
          showLegend: series.count > 1 || type === 'pie', legendPosition: 'b', ...(type === 'column' || type === 'bar' ? { grouping: 'clustered', barGapWidth: 75 } : {}),
          anchor: { from: { ...start.cell, colOffset: Math.round((start.dx ?? 0) * EMU), rowOffset: Math.round((start.dy ?? 0) * EMU) }, ext: { cx: w * EMU, cy: h * EMU } },
        });
        dress(session, on, type, series, c.title !== undefined);
        return `${id} at ${cellName(start.cell.row, start.cell.col)}`;
      },
    };
  },

  remove(ctx, c) {
    const { s, index } = ctx.drawing(c.id);
    return { s, drawing: c.id, run: (session) => session.deleteDrawing(s, index()) };
  },

  'sheet.add'(ctx, c) {
    const name = text(c.name, 'name', 31);
    const bad = validateSheetName(ctx.workbook, name);
    if (bad || ctx.names.has(name.toLowerCase())) fail(`sheet.add: ${bad ?? 'this name is taken'}`);
    ctx.names.set(name.toLowerCase(), name);
    return { s: null, sheets: true, first: true, run: (session) => void session.addSheet(name) };
  },
  'sheet.rename'(ctx, c) {
    const s = sheetIndex(ctx.workbook, c.sheet ?? fail('"sheet" is the name it has now'));
    const name = text(c.name, 'name', 31);
    const bad = validateSheetName(ctx.workbook, name, s);
    if (bad) fail(`sheet.rename: ${bad}`);
    return { s, sheets: true, run: (session) => session.renameSheet(s, name) };
  },
};

function bands(ctx, c, isNew) {
  if ((c.rows === undefined) === (c.cols === undefined)) fail('Give "rows":"5:6" or "cols":"C"');
  const b = band(ctx, c, c.rows !== undefined ? 'rows' : 'cols');
  if (isNew && b.count > 1000) fail('insert: at most 1000 at once');
  const go = `${isNew ? 'insert' : 'delete'}${b.axis === 'row' ? 'Rows' : 'Columns'}`;
  return { s: b.s, writes: isNew ? [] : [b.range], shift: true, run: (session) => session[go](b.s, b.at, b.count) };
}

function restoreLooks(session, s, range, looks) {
  let i = 0;
  const sheet = session.workbook.sheets[s];
  const back = new Map();
  for (let r = range.start.row; r <= range.end.row; r++)
    for (let k = range.start.col; k <= range.end.col; k++) {
      const want = looks[i++];
      const now = styleAt(session.workbook, sheet.rows.get(r)?.get(k)?.styleId);
      if (now !== want) (back.get(want) ?? back.set(want, []).get(want)).push(one(r, k));
    }
  for (const [want, ranges] of back) session.applyStyle(s, ranges, { font: want.font, fill: want.fill, border: want.border, numFmt: want.numFmt, alignment: want.alignment });
}

// ---------------------------------------------------------------- charts

/** x and y as cells → the editor's series. A block of several columns in y is one series per column. */
function seriesOf(ctx, c) {
  const list = Array.isArray(c.y) ? c.y : typeof c.y === 'string' ? c.y.split(/[,;]\s*(?=[^,;]+$|[^,;]+[,;])/) : fail('"y" is a list of ranges with the numbers, such as ["E1:E8"]');
  if (!list.length || list.length > 40) fail('"y": 1 to 40 ranges');
  const lines = [];
  let s;
  let area;
  for (const ref of list) {
    const got = ctx.ref(ref, 'y');
    s ??= got.s;
    const { range } = got;
    if (size(range) > 100_000) fail('chart: too many cells');
    area = area ? { start: { row: Math.min(area.start.row, range.start.row), col: Math.min(area.start.col, range.start.col) }, end: { row: Math.max(area.end.row, range.end.row), col: Math.max(area.end.col, range.end.col) } } : structuredClone(range);
    const along = rowsOf(range) === 1 && colsOf(range) > 1;
    const n = along ? 1 : colsOf(range);
    for (let i = 0; i < n; i++) {
      const line = along ? range : { start: { row: range.start.row, col: range.start.col + i }, end: { row: range.end.row, col: range.start.col + i } };
      lines.push({ s: got.s, line, along });
    }
  }
  if (lines.length > 40) fail('"y": at most 40 series');
  const x = c.x === undefined ? null : ctx.ref(c.x, 'x');
  return {
    s, area, count: lines.length, points: Math.max(...lines.map(({ line }) => size(line))),
    make: (type) => lines.map(({ s: on, line, along }, i) => {
      const sheet = ctx.workbook.sheets[on];
      const v = sheet.rows.get(line.start.row)?.get(line.start.col);
      const xs = x && structuredClone(x.range);
      const named = size(line) > 1 && ((typeof v?.value === 'string' && v.formula === undefined) || (xs && size(xs) === size(line) - 1));
      const vals = named ? { start: along ? { row: line.start.row, col: line.start.col + 1 } : { row: line.start.row + 1, col: line.start.col }, end: line.end } : line;
      if (named && xs && size(xs) === size(line)) (rowsOf(xs) === 1 && colsOf(xs) > 1 ? xs.start.col++ : xs.start.row++);
      if (xs && size(xs) !== size(vals)) fail(`chart: x has ${size(xs)} cells and y ${rangeName(line)} has ${size(vals)} numbers`);
      const color = { kind: 'srgb', transforms: [], value: CHART_COLORS[i % CHART_COLORS.length] };
      return {
        ...(named ? { nameRef: absolute(sheet, one(line.start.row, line.start.col)), name: String(v?.value ?? '') } : {}),
        ...(xs ? { categoriesRef: absolute(ctx.workbook.sheets[x.s], xs) } : {}),
        valuesRef: absolute(sheet, vals), categories: [], values: [],
        ...(type === 'pie' ? { pointColors: Object.fromEntries(Array.from({ length: Math.min(size(vals), 64) }, (_, k) => [k, { kind: 'srgb', transforms: [], value: CHART_COLORS[k % CHART_COLORS.length] }])) } : { drawingColor: color }),
      };
    }),
  };
}

/** The mockup's look: a small bold title; with one short row of bars the numbers stand on them, with no lines behind. */
function dress(session, s, type, { count, points }, titled) {
  const { drawings } = session.workbook.sheets[s];
  const i = drawings.length - 1;
  const edit = (intent) => session.editChart(s, i, intent);
  if (titled) edit({ op: 'text', target: { kind: 'title' }, edit: { sizePt: 11, bold: true } });
  if (count === 1 && points <= 13 && (type === 'column' || type === 'bar')) {
    edit({ op: 'dataLabels', edit: { show: true, showValue: true, position: 'outEnd' } });
    const axis = drawings[i].chartSpace?.plotArea?.axes?.findIndex((a) => a.kind === 'val' || a.kind === 'value');
    if (axis >= 0) edit({ op: 'axis', axisIndex: axis, edit: { visible: false, majorGridlines: false } });
  }
  if (type === 'pie') edit({ op: 'dataLabels', edit: { show: true, showValue: false, showPercent: true } });
}

function changeChart(ctx, c) {
  const { s, index, object } = ctx.drawing(c.id);
  if (object.kind !== 'chart') fail(`${c.id} is not a chart`);
  const patch = {};
  if (c.title !== undefined) patch.title = c.title === '' ? undefined : text(c.title, 'title');
  if (c.kind !== undefined) patch.chartType = words(c.kind, 'kind', ['column', 'bar', 'line', 'area', 'pie', 'scatter']);
  const series = c.y === undefined ? null : seriesOf(ctx, c);
  const at = c.at === undefined ? null : ctx.ref(c.at);
  if (at && at.s !== s) fail('chart: a chart stays on its sheet');
  const box = c.size === undefined ? null : [number(c.size?.[0], 'size', 80, 3000), number(c.size?.[1], 'size', 60, 3000)];
  return {
    s, id: c.id, drawing: c.id,
    run: (session) => {
      const i = index();
      if (series) patch.series = series.make(patch.chartType ?? object.chartType);
      if (Object.keys(patch).length) session.updateChart(s, i, patch);
      if (at || box) {
        const { from, ext } = ctx.workbook.sheets[s].drawings[i].anchor;
        const old = ext ?? { cx: CHART_SIZE[0] * EMU, cy: CHART_SIZE[1] * EMU };
        session.setDrawingAnchor(s, i, { from: at ? { ...at.range.start, colOffset: 0, rowOffset: 0 } : from, ext: box ? { cx: box[0] * EMU, cy: box[1] * EMU } : old });
      }
    },
  };
}

// ---------------------------------------------------------------- all of them

/** Reads every command; throws with the first thing that is wrong. Changes nothing. */
export function planAll(ctx, commands) {
  if (!Array.isArray(commands) || !commands.length) fail('"commands" is a list with at least one command');
  if (commands.length > MAX_COMMANDS) fail(`At most ${MAX_COMMANDS} commands in one do; use one "set" with many rows`);
  const plans = [];
  ctx.names = new Map();
  ctx.willWrite = (s, r, k) => plans.some((p) => p.s === s && p.writes?.some((w) => r >= w.start.row && r <= w.end.row && k >= w.start.col && k <= w.end.col));
  commands.forEach((c, i) => {
    const op = OPS[c?.op];
    try {
      if (!op || !Object.hasOwn(OPS, c.op)) fail(`There is no command "${c?.op}". Commands: ${Object.keys(OPS).join(', ')}`);
      const p = op(ctx, c);
      if (p.s !== null && p.s !== undefined) {
        const sheet = ctx.workbook.sheets[p.s];
        if (sheet.carriedSheet) fail(`"${sheet.name}" is not a sheet with cells`);
        if (sheet.protection) fail(`"${sheet.name}" is protected. The person can take that off, you cannot`);
      }
      plans.push({ ...p, op: c.op });
    } catch (e) {
      throw e instanceof SheetError && commands.length > 1 ? new SheetError(`Command ${i + 1} (${c?.op}): ${e.message}`) : e;
    }
  });
  return plans;
}

/** What went wrong in the cells just written, and the last results: the `check` line. */
export function checkLine(workbook, plans, extra, valueText) {
  const out = [];
  const bad = [];
  const seen = new Set();
  const formulas = [];
  for (const p of plans)
    for (const [r, k] of p.shows ?? []) {
      const cell = workbook.sheets[p.s]?.rows.get(r)?.get(k);
      const key = `${p.s},${r},${k}`;
      if (!cell || seen.has(key)) continue;
      seen.add(key);
      if (isCellError(cell.value)) bad.push(`${cellName(r, k)} ${cell.value.error}`);
      else formulas.push(`${cellName(r, k)} = ${valueText(workbook, cell).slice(0, 40)}`);
    }
  if (bad.length) out.push(`ERRORS: ${bad.slice(0, 8).join(', ')}${bad.length > 8 ? ` and ${bad.length - 8} more` : ''}`);
  const some = formulas.length > 6 ? [...formulas.slice(0, 2), '…', ...formulas.slice(-3)] : formulas;
  if (some.length) out.push(some.join(', '));
  out.push(...extra.filter(Boolean));
  return out.join('; ') || 'done';
}
export { columnLabel };
