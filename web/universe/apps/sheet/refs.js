// Cell addresses as people write them ("Sales!B2:D9"), over the editor's zero-based ranges.
import { columnLabel, formatRange, parseRange, quoteSheetName } from '../../../vendor/ooxml-sheet/core.js';

export const MAX_ROW = 1048575;
export const MAX_COL = 16383;

export class SheetError extends Error {}
export const fail = (text) => {
  throw new SheetError(text);
};

export const cellName = (row, col) => `${columnLabel(col)}${row + 1}`;
export const one = (row, col) => ({ start: { row, col }, end: { row, col } });
export const rowsOf = (r) => r.end.row - r.start.row + 1;
export const colsOf = (r) => r.end.col - r.start.col + 1;
export const size = (r) => rowsOf(r) * colsOf(r);
export const overlaps = (a, b) => a.start.row <= b.end.row && b.start.row <= a.end.row && a.start.col <= b.end.col && b.start.col <= a.end.col;
export const contains = (r, row, col) => row >= r.start.row && row <= r.end.row && col >= r.start.col && col <= r.end.col;
export const union = (a, b) => ({
  start: { row: Math.min(a.start.row, b.start.row), col: Math.min(a.start.col, b.start.col) },
  end: { row: Math.max(a.end.row, b.end.row), col: Math.max(a.end.col, b.end.col) },
});
export const intersect = (a, b) => (overlaps(a, b) ? {
  start: { row: Math.max(a.start.row, b.start.row), col: Math.max(a.start.col, b.start.col) },
  end: { row: Math.min(a.end.row, b.end.row), col: Math.min(a.end.col, b.end.col) },
} : null);

/** "B2:D9", "B:D" for whole columns, "2:9" for whole rows. */
export function rangeName(r) {
  if (r.start.row === 0 && r.end.row >= MAX_ROW) return `${columnLabel(r.start.col)}:${columnLabel(r.end.col)}`;
  if (r.start.col === 0 && r.end.col >= MAX_COL) return `${r.start.row + 1}:${r.end.row + 1}`;
  return formatRange(r);
}
export const fullName = (sheet, r) => `${quoteSheetName(sheet.name)}!${rangeName(r)}`;
/** With $ signs, as charts and names keep it. */
export function absolute(sheet, r) {
  const at = ({ row, col }) => `$${columnLabel(col)}$${row + 1}`;
  return `${quoteSheetName(sheet.name)}!${at(r.start)}${size(r) === 1 ? '' : `:${at(r.end)}`}`;
}

/** The sheet's place by name; a name in another case is fine. */
export function sheetIndex(workbook, name) {
  const exact = workbook.sheets.findIndex((s) => s.name === name);
  if (exact >= 0) return exact;
  const i = workbook.sheets.findIndex((s) => s.name.toLowerCase() === String(name).toLowerCase());
  return i >= 0 ? i : fail(`There is no sheet "${name}". Sheets: ${workbook.sheets.map((s) => s.name).slice(0, 20).join(', ')}`);
}

/** Splits "'My sheet'!A1:B2" into the sheet's name (or null) and the rest. */
export function splitRef(text) {
  const t = String(text ?? '').trim();
  const q = t.match(/^'((?:[^']|'')+)'!(.+)$/);
  if (q) return { sheet: q[1].replaceAll("''", "'"), rest: q[2] };
  const i = t.lastIndexOf('!');
  return i > 0 ? { sheet: t.slice(0, i), rest: t.slice(i + 1) } : { sheet: null, rest: t };
}

/** A reference → { s, range }; `active`: the sheet when none is named; `selection`: () => { s, range }. */
export function resolveRef(workbook, text, { active, selection, what = 'at' }) {
  if (typeof text !== 'string' || !text.trim()) fail(`"${what}" is missing: give cells such as "B2:D9"`);
  if (text.trim().toLowerCase() === 'selection') return selection();
  const { sheet, rest } = splitRef(text);
  const s = sheet === null ? active : sheetIndex(workbook, sheet);
  const range = parseRange(rest.replaceAll('$', ''));
  if (!range) fail(`"${text}" is not a cell or a range`);
  return { s, range };
}
