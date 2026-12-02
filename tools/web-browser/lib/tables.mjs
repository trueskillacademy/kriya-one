// browser_extract_table: a table on the page (an HTML <table> or an ARIA grid) to CSV or XLSX, following the page's
// "Next" button through the pages. The rows go to a file, never into the result: the caller gets the path and the count.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { sleep } from './browser.mjs';

// In the page: every visible table as rows of cell texts, with what names it (caption, aria-label, heading before it).
const JS_TABLES = `(() => {
  const n = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  const heading = (e) => { for (let x = e; x && x !== document.body; x = x.parentElement) for (let p = x.previousElementSibling; p; p = p.previousElementSibling) { if (/^H[1-6]$/.test(p.tagName) || p.getAttribute('role') === 'heading') return n(p.innerText); const h = p.querySelector?.('h1,h2,h3,h4,h5,h6'); if (h) return n(h.innerText); } return ''; };
  const out = [];
  for (const t of document.querySelectorAll('table,[role=grid],[role=table],[role=treegrid]')) {
    if (!vis(t) || (t.tagName !== 'TABLE' && t.closest('table'))) continue;
    if (t.tagName === 'TABLE' && t.parentElement?.closest('table') && t.rows.length < 2) continue;
    let rows = [], head = 0;
    if (t.tagName === 'TABLE') {
      for (const r of t.rows) {
        if (r.closest('table') !== t) continue;
        const cells = [];
        for (const c of r.cells) { const v = n(c.innerText); for (let i = 0; i < Math.min(c.colSpan || 1, 20); i++) cells.push(i ? '' : v); }
        if (cells.some(Boolean)) { rows.push(cells); if (r.parentElement.tagName === 'THEAD' || [...r.cells].every((c) => c.tagName === 'TH')) head = rows.length; }
      }
    } else {
      for (const r of t.querySelectorAll('[role=row]')) {
        const cs = [...r.querySelectorAll('[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]')];
        if (!cs.length) continue;
        rows.push(cs.map((c) => n(c.innerText)));
        if (cs.every((c) => c.getAttribute('role') === 'columnheader')) head = rows.length;
      }
    }
    if (rows.length < 1 || rows.every((r) => r.length < 2)) continue;
    out.push({ rows, head: Math.min(head, 3), name: n(t.querySelector('caption')?.innerText || t.getAttribute('aria-label') || t.title || heading(t) || t.id).slice(0, 200), top: t.getBoundingClientRect().top + scrollY });
  }
  return out;
})()`;

// In the page: the "Next page" control nearest below the table (not disabled), as a point to click (scrolled into view).
const JS_NEXT = `((top) => {
  const n = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const off = (e) => e.disabled || e.getAttribute('aria-disabled') === 'true' || /(^|\\s|-)disabled(\\s|$)/i.test(e.className + ' ' + (e.parentElement?.className || ''));
  const cands = [...document.querySelectorAll('a,button,[role=button],[role=link],li>span')].filter((e) => {
    const t = n(e.innerText), a = n(e.getAttribute('aria-label') + ' ' + e.title + ' ' + e.getAttribute('rel'));
    return vis(e) && (/^(next|next page|next ›|next »|next >|›|»|>|→|>>|next →)$/.test(t) || /\\bnext\\b/.test(a)) && !/last/.test(t);
  });
  const ok = cands.filter((e) => !off(e));
  if (!ok.length) return null;
  ok.sort((a, b) => Math.abs(a.getBoundingClientRect().top + scrollY - top) - Math.abs(b.getBoundingClientRect().top + scrollY - top));
  ok[0].scrollIntoView({ block: 'center', behavior: 'instant' });
  const r = ok[0].getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})`;

const words = (s) => String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !['the', 'table', 'of', 'a', 'an'].includes(w));

/** The table `which` names: a number (1 = the first on the page), words from its caption/heading/headers, or nothing
 *  (the biggest). */
export function pick(tables, which) {
  if (!tables.length) return -1;
  if (which != null && /^\d+$/.test(String(which).trim())) { const i = Number(which) - 1; return i >= 0 && i < tables.length ? i : -1; }
  if (which) {
    const w = words(which);
    let best = -1, bs = 0;
    tables.forEach((t, i) => {
      const hay = new Set(words(`${t.name} ${t.rows.slice(0, Math.max(1, t.head)).flat().join(' ')}`));
      const s = w.filter((x) => hay.has(x)).length / (w.length || 1);
      if (s > bs) { bs = s; best = i; }
    });
    return best;
  }
  let best = 0;
  tables.forEach((t, i) => { if (t.rows.length * t.rows[0].length > tables[best].rows.length * tables[best].rows[0].length) best = i; });
  return best;
}

/** Extract the table, following Next up to maxPages. Returns {header, rows, pages, more}. */
export async function extract(tab, { which, allPages = false, maxPages = 20 } = {}) {
  const tables = await tab.js(JS_TABLES);
  let i = pick(tables, which);
  if (i < 0) throw new Error(tables.length ? `no table matches "${which}" (there are ${tables.length}: ${tables.map((t, k) => `${k + 1}. ${t.name || t.rows[0].slice(0, 3).join(' | ')}`).join('; ').slice(0, 300)})` : 'no table on this page');
  let t = tables[i];
  const header = t.rows.slice(0, t.head).at(-1) ?? null;
  const rows = t.rows.slice(t.head);
  const sig = (tt) => JSON.stringify(tt.rows.slice(tt.head, tt.head + 3));
  const seen = new Set([sig(t)]);
  let pages = 1, more = false;
  while (allPages) {
    const next = await tab.js(JS_NEXT, t.top);
    if (!next) break;
    if (pages >= maxPages) { more = true; break; }
    await tab.mouse(next.x, next.y);
    let nt = null;
    for (let k = 0; k < 40; k++) {
      await sleep(200);
      const all = await tab.js(JS_TABLES).catch(() => []);
      const j = pick(all, which ?? (all.length === tables.length ? String(i + 1) : undefined));
      if (j >= 0 && !seen.has(sig(all[j]))) { nt = all[j]; i = j; break; }
    }
    if (!nt) break; // the page did not change: the last page
    seen.add(sig(nt));
    pages++;
    t = nt;
    for (const r of nt.rows.slice(nt.head)) rows.push(r);
  }
  return { header, rows, pages, more };
}

// ---------------------------------------------------------------- CSV and XLSX

const csvCell = (v) => (/[",\n\r]/.test(v) || /^[=+\-@]/.test(v) ? `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"` : v);
export const toCsv = (rows) => '﻿' + rows.map((r) => r.map((c) => csvCell(String(c ?? ''))).join(',')).join('\r\n') + '\r\n';

const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const colName = (i) => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
// A number as a number (1,234.50 and 1,23,456 too); IDs with leading zeros and long digit strings stay text.
const asNumber = (v) => (/^-?(\d{1,3}(,\d{2,3})*|\d+)(\.\d+)?$/.test(v) && !/^-?0\d/.test(v) && v.replace(/\D/g, '').length <= 15 ? Number(v.replace(/,/g, '')) : null);

/** A minimal XLSX workbook (one sheet, the header in bold) as a Buffer, built with node:zlib. */
export function toXlsx(rows, { header = true, sheet = 'Table' } = {}) {
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, y) => `<row r="${y + 1}">${r.map((c, x) => {
    const v = String(c ?? ''), ref = `${colName(x)}${y + 1}`, s = header && y === 0 ? ' s="1"' : '';
    const num = y > 0 || !header ? asNumber(v) : null;
    return num != null ? `<c r="${ref}"${s}><v>${num}</v></c>` : v ? `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${xml(v)}</t></is></c>` : '';
  }).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xml(sheet.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Table')}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': sheetXml,
  };
  return zip(files);
}

/** A ZIP archive (deflate) of {name: text}. */
export function zip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data);
    const n = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(0, 10); head.writeUInt32LE(crc, 14); head.writeUInt32LE(comp.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26); head.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(0, 12); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(n.length, 28); cen.writeUInt32LE(offset, 42);
    local.push(head, n, comp);
    central.push(cen, n);
    offset += head.length + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

/** Write rows to a .csv or .xlsx file. */
export function writeTable(file, header, rows, sheet) {
  const all = header ? [header, ...rows] : rows;
  if (/\.xlsx$/i.test(file)) fs.writeFileSync(file, toXlsx(all, { header: !!header, sheet }));
  else fs.writeFileSync(file, toCsv(all));
}
