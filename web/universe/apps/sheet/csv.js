// .csv in and out so that nothing the person did not touch changes: only plain numbers and yyyy-mm-dd dates become
// values, each shown as it was written; everything else ("007", "1-2", "=x") stays text.
import { createEditSession, createWorkbook, displayText, usedRange } from '../../../vendor/ooxml-sheet/core.js';

const DAY = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);

function decode(bytes) {
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), bom: true };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), bom };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), bom: true }; // written back as UTF-8, marked so Excel sees it
  }
}

export function parse(text, sep) {
  const rows = [];
  let row = [];
  let i = 0;
  while (i < text.length) {
    let v = '';
    if (text[i] === '"') {
      for (i++; i < text.length; i++) {
        if (text[i] !== '"') v += text[i];
        else if (text[i + 1] === '"') (v += '"'), i++;
        else break;
      }
      i++;
    }
    while (i < text.length && text[i] !== sep && text[i] !== '\n' && text[i] !== '\r') v += text[i++];
    row.push(v);
    if (text[i] === sep) {
      if (++i === text.length) row.push('');
      continue;
    }
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
    i++;
    rows.push(row);
    row = [];
  }
  if (row.length) rows.push(row);
  return rows;
}

function separator(text) {
  const head = text.slice(0, 20_000);
  let best = [',', 0];
  for (const sep of [',', ';', '\t', '|']) {
    const rows = parse(head, sep).slice(0, 20);
    const n = rows[0]?.length ?? 1;
    const score = n > 1 ? rows.filter((r) => r.length === n).length / rows.length + n / 1000 : 0;
    if (score > best[1]) best = [sep, score];
  }
  return best[0];
}

/** → { workbook, how }: `how` is what `writeCsv` needs to write it the same way. */
export function readCsv(bytes, name = 'Sheet1') {
  const { text, bom } = decode(bytes);
  const sep = separator(text);
  const rows = parse(text, sep);
  const wide = rows.reduce((n, r) => Math.max(n, r.length), 0);
  if (rows.length > 1_048_576 || wide > 16_384) throw new Error('This file has more rows or columns than a sheet holds');
  const comma = sep === ';' && !rows.some((r) => r.some((f) => /^-?\d+\.\d+$/.test(f))) && rows.some((r) => r.some((f) => /^-?\d+,\d+$/.test(f)));
  const workbook = createWorkbook();
  const sheet = workbook.sheets[0];
  sheet.name = name.replace(/\.csv$/i, '').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).replace(/^'+|'+$/g, '').trim() || 'Sheet1';
  const looks = new Map();
  rows.forEach((fields, r) => {
    const line = new Map();
    fields.forEach((f, c) => {
      if (f === '') return;
      const m = f.match(comma ? /^-?(?:0|[1-9]\d{0,14})(?:,(\d{1,10}))?$/ : /^-?(?:0|[1-9]\d{0,14})(?:\.(\d{1,10}))?$/);
      const d = f.match(/^(\d{4})-(\d\d)-(\d\d)$/);
      let value = f;
      let fmt;
      if (m && f.replace(/\D/g, '').length <= 15 && f !== '-0') {
        value = Number(f.replace(',', '.'));
        if (m[1] && String(value) !== f.replace(',', '.')) fmt = `0.${'0'.repeat(m[1].length)}`;
      } else if (d) {
        const t = Date.UTC(+d[1], d[2] - 1, +d[3]);
        if (+d[1] > 1900 && new Date(t).toISOString().slice(0, 10) === f) (value = (t - EPOCH) / DAY), (fmt = 'yyyy-mm-dd');
      }
      line.set(c, { value });
      if (fmt) (looks.get(fmt) ?? looks.set(fmt, []).get(fmt)).push([r, c]);
    });
    if (line.size) sheet.rows.set(r, line);
  });
  if (looks.size) {
    const session = createEditSession(workbook);
    for (const [fmt, cells] of looks) {
      const runs = []; // cells under each other as one range
      for (const [r, c] of cells.sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
        const last = runs.at(-1);
        if (last && last.end.col === c && last.end.row === r - 1) last.end.row = r;
        else runs.push({ start: { row: r, col: c }, end: { row: r, col: c } });
      }
      session.applyStyle(0, runs, { numFmt: fmt });
    }
  }
  return { workbook, how: { sep, bom, comma, eol: /\r\n/.test(text) ? '\r\n' : '\n', last: text === '' || /[\r\n]$/.test(text), widths: rows.every((r) => r.length === wide) ? null : rows.map((r) => r.length) } };
}

export function writeCsv(workbook, how = {}) {
  const { sep = ',', bom = false, comma = false, eol = '\r\n', last = true, widths } = how;
  const sheet = workbook.sheets[0];
  const used = usedRange(sheet);
  const out = [];
  for (let r = 0; used && r <= used.end.row; r++) {
    const line = [];
    for (let c = 0; c <= used.end.col; c++) {
      const cell = sheet.rows.get(r)?.get(c);
      let v = '';
      if (cell && cell.value !== null && cell.value !== undefined) {
        v = typeof cell.value === 'string' ? cell.value : typeof cell.value === 'number' && !workbook.styles[cell.styleId ?? 0]?.numFmt?.replace(/^General$/i, '') ? String(cell.value) : displayText(workbook, cell);
        if (comma && typeof cell.value === 'number') v = v.replace('.', ',');
      }
      line.push(v.includes(sep) || /["\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
    }
    // Rows that were shorter than the others stay so.
    while (widths && line.length > Math.max(1, widths[r] ?? 0) && line.at(-1) === '') line.pop();
    out.push(line.join(sep));
  }
  return new TextEncoder().encode((bom ? '\uFEFF' : '') + out.join(eol) + (last && out.length ? eol : ''));
}
/** What a .csv cannot hold of this workbook, in words; '' when it holds all. */
export function lostInCsv(workbook) {
  const lost = [];
  if (workbook.sheets.length > 1) lost.push('other sheets');
  if (workbook.sheets.some((s) => s.drawings.length)) lost.push('charts');
  if ([...workbook.sheets[0].rows.values()].some((l) => [...l.values()].some((c) => c.formula !== undefined))) lost.push('formulas');
  return lost.join(', ');
}
