// Answers to `look`, always limited: a table as lines of text with row numbers, and how to read on.
import { displayText, isDateFormat, styleAt, usedRange } from '../../../vendor/ooxml-sheet/core.js';
import { cellName, colsOf, fail, fullName, intersect, one, rangeName, resolveRef, rowsOf, size } from './refs.js';

export const LOOK_CHARS = 3000;
export const LOOK_MOST = 11500;
export const SUMMARY_CHARS = 590;
const CELL_CHARS = 160;

export const clip = (t, n) => (t.length <= n ? t : `${t.slice(0, Math.max(0, n - 1))}…`);
const flat = (t) => t.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/\t/g, '\\t');

/** A value as Kriya should read it: plain numbers in full, dates and the rest as shown. */
export function valueText(workbook, cell) {
  if (!cell || cell.value === null || cell.value === undefined) return '';
  const v = cell.value;
  if (typeof v === 'number') return isDateFormat(styleAt(workbook, cell.styleId).numFmt) ? displayText(workbook, cell) : String(+v.toPrecision(12));
  if (typeof v === 'string') return v;
  return displayText(workbook, cell);
}
const at = (sheet, row, col) => sheet.rows.get(row)?.get(col);

function table(doc, s, range, { formulas, limit }) {
  const { workbook } = doc;
  const sheet = workbook.sheets[s];
  const used = usedRange(sheet);
  const r = used && intersect(range, used);
  const head = fullName(sheet, range);
  if (!r) return { text: `${head}: empty` };
  const cols = [];
  for (let c = r.start.col; c <= r.end.col; c++) if (!hiddenCol(sheet, c)) cols.push(c);
  const lines = [`${head}${size(r) < size(range) ? ` (used: ${rangeName(r)})` : ''}`, `\t${cols.map((c) => cellName(0, c).slice(0, -1)).join('\t')}`];
  let used2 = lines.join('\n').length;
  let hidden = 0;
  for (let row = r.start.row; row <= r.end.row; row++) {
    const info = sheet.rowInfo.get(row);
    if (info?.hidden) {
      hidden++;
      continue;
    }
    const line = `${row + 1}\t${cols.map((c) => {
      const cell = at(sheet, row, c);
      if (formulas && cell?.formula !== undefined) return clip(flat(`=${cell.formula}`), CELL_CHARS);
      return clip(flat(valueText(workbook, cell)), CELL_CHARS);
    }).join('\t')}`.replace(/\t+$/, '');
    if (used2 + line.length + 1 > limit && lines.length > 2) {
      const rest = { start: { row, col: r.start.col }, end: r.end };
      return { text: lines.join('\n'), more: `${rowsOf(rest)} more rows: look "${fullName(sheet, rest)}${formulas ? ' formulas' : ''}"` };
    }
    lines.push(line);
    used2 += line.length + 1;
  }
  if (hidden) lines.push(`(${hidden} hidden rows left out)`);
  const text = lines.join('\n');
  return text.length <= limit ? { text } : { text: clip(text, limit), more: 'very wide: look at fewer columns' };
}
const hiddenCol = (sheet, c) => sheet.columns.some((x) => x.hidden && c >= x.min && c <= x.max);

export function charts(doc, s) {
  const { workbook } = doc;
  const out = [];
  workbook.sheets.forEach((sheet, i) => {
    if (s !== undefined && s !== i) return;
    sheet.drawings.forEach((d, n) => {
      const where = d.anchor?.from ? cellName(d.anchor.from.row, d.anchor.from.col) : '?';
      if (d.kind === 'chart') out.push(`${doc.drawingId(i, n)} on ${sheet.name} at ${where}: ${d.chartType}${d.title ? `, "${clip(flat(d.title), 60)}"` : ''}, ${(d.series ?? []).map((x) => x.valuesRef ?? '?').slice(0, 6).join('; ')}`);
      else out.push(`${doc.drawingId(i, n)} on ${sheet.name} at ${where}: ${d.kind}`);
    });
  });
  return out;
}

export function look(doc, { what, max } = {}) {
  const limit = Math.min(Math.max(Number(max) || LOOK_CHARS, 200), LOOK_MOST);
  const { workbook } = doc;
  const text = String(what ?? '').trim();
  if (!text) return { text: summary(doc, 1500) };
  if (/^charts?$/i.test(text)) return cut(charts(doc).join('\n') || 'No charts or pictures', limit);
  const find = text.match(/^find:\s*(.+)$/is);
  if (find) return search(doc, find[1], limit);
  const m = text.match(/^(.*?)(\s+formulas|!f)?$/is);
  const { s, range } = resolveRef(workbook, m[1], { active: doc.activeSheet(), selection: () => doc.selection(), what: 'what' });
  return table(doc, s, range, { formulas: !!m[2], limit });
}

const cut = (text, limit) => (text.length <= limit ? { text } : { text: clip(text, limit), more: `cut: ask with "max" up to ${LOOK_MOST}` });

function search(doc, words, limit) {
  const needle = words.trim().toLowerCase();
  if (!needle) fail('find: what?');
  const hits = [];
  let n = 0;
  for (const sheet of doc.workbook.sheets)
    for (const [row, line] of [...sheet.rows].sort((a, b) => a[0] - b[0]))
      for (const [col, cell] of [...line].sort((a, b) => a[0] - b[0])) {
        const v = valueText(doc.workbook, cell);
        if (!v || !(v.toLowerCase().includes(needle) || cell.formula?.toLowerCase().includes(needle))) continue;
        if (++n <= 200) hits.push(`${fullName(sheet, one(row, col))}\t${clip(flat(v), CELL_CHARS)}`);
      }
  const r = cut(`${n} found\n${hits.join('\n')}`.trim(), limit);
  if (n > 200 && !r.more) r.more = 'only the first 200 are listed: look for something more exact';
  return r;
}

/** The first row with text in most of its cells: the names of the columns. */
function headers(doc, sheet, used) {
  for (let row = used.start.row; row <= Math.min(used.start.row + 4, used.end.row); row++) {
    const names = [];
    for (let c = used.start.col; c <= used.end.col; c++) {
      const v = at(sheet, row, c)?.value;
      if (typeof v === 'string' && v.trim()) names.push([c, v.trim()]);
    }
    if (names.length >= 2 || (names.length && colsOf(used) === 1)) return { row, names };
  }
  return null;
}

/** At most `limit` characters: enough to plan the usual jobs without a look. */
export function summary(doc, limit = SUMMARY_CHARS) {
  const { workbook } = doc;
  const act = doc.activeSheet();
  const sheet = workbook.sheets[act];
  const used = usedRange(sheet);
  const out = [`${clip(doc.name, 80)} · rev ${doc.rev}`];
  if (!used) out.push(`${sheet.name}: empty`);
  else {
    const h = headers(doc, sheet, used);
    let line = `${clip(sheet.name, 40)} ${rangeName(used)}`;
    if (h) line += `, row ${h.row + 1}: ${clip(h.names.map(([c, v]) => `${cellName(0, c).slice(0, -1)} ${clip(flat(v), 24)}`).join(', '), 260)}`;
    const first = h && h.names[0][0] === used.start.col && h.row < used.end.row ? [at(sheet, h.row + 1, used.start.col), at(sheet, used.end.row, used.start.col)].map((c) => clip(flat(valueText(workbook, c)), 24)) : null;
    if (first && (first[0] || first[1])) line += `; ${cellName(h.row + 1, used.start.col)} ${first[0] || 'empty'} … ${cellName(used.end.row, used.start.col)} ${first[1] || 'empty'}`;
    out.push(line);
  }
  const ch = charts(doc, act).length;
  if (ch) out.push(`${ch} chart${ch === 1 ? '' : 's'} or pictures`);
  const others = workbook.sheets.filter((_, i) => i !== act);
  if (others.length) out.push(`other sheets: ${clip(others.map((x) => `${x.name}${x.state === 'visible' ? '' : ' (hidden)'} ${usedRange(x) ? rangeName(usedRange(x)) : 'empty'}`).join(', '), 120)}`);
  const sel = doc.selection();
  out.push(`selected ${sel.s === act ? '' : `${workbook.sheets[sel.s].name}!`}${rangeName(sel.range)}`);
  return clip(out.join(' · '), limit);
}
