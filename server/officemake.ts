// Making Office files with Kriya (the skill office-files): the checks a made or changed file passes before it is
// handed over, recalculation of a sheet's formulas, a PDF to look at the pages, and taking a file apart and putting it
// back together for edits of its XML. New presentations and documents are written by Kriya's own scripts with the
// packages in web/vendor/ooxml-make (pptxgenjs, docx: the same as Claude's Office skills); new sheets with Sheet's
// commands (`sheet`), or openpyxl when Python is there. Everything runs on this computer and fetches nothing.
//   node server/officemake.ts where                     the paths a script imports, and what this computer has
//   node server/officemake.ts check <file>              structure, known traps, and whether it opens in its app
//   node server/officemake.ts recalc <file.xlsx> [out]  formulas get their results stored (keeps the formulas)
//   node server/officemake.ts sheet <commands.json> <out.xlsx>   a new sheet from Sheet's commands
//   node server/officemake.ts pdf <file> [out.pdf]      the pages as a PDF (.pptx here; others with LibreOffice)
//   node server/officemake.ts unpack <file> <folder> · pack <folder> <file>
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const vendor = (p: string) => pathToFileURL(path.join(WEB, p)).href;
// The suite writes progress lines while it reads a file; a check's output is only its own lines.
async function quietly<T>(f: () => Promise<T>): Promise<T> {
  const was = [console.log, console.info, console.warn, console.debug];
  console.log = console.info = console.warn = console.debug = () => {};
  try {
    return await f();
  } finally {
    [console.log, console.info, console.warn, console.debug] = was;
  }
}

// ---------------------------------------------------------------- zip

export const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** The files of a zip (a .pptx, .docx or .xlsx): name → bytes. Throws with a plain reason when it is not one. */
export function unzip(buf: Buffer): Map<string, Buffer> {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not a zip file (an Office file is one): it is damaged or something else');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('the zip directory is damaged');
    const method = buf.readUInt16LE(at + 10);
    const packedSize = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extra = buf.readUInt16LE(at + 30);
    const comment = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + packedSize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) throw new Error(`${name}: packed in a way Office files do not use (method ${method})`);
    if (data.length !== size) throw new Error(`${name}: damaged inside the zip`);
    if (!name.endsWith('/')) out.set(name, data);
    at += 46 + nameLen + extra + comment;
  }
  return out;
}

/** A zip of `files`, [Content_Types].xml first (as Office writes it), compressed. */
export function zip(files: Map<string, Buffer>): Buffer {
  const names = [...files.keys()].sort((a, b) => (a === '[Content_Types].xml' ? -1 : b === '[Content_Types].xml' ? 1 : 0));
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const data = files.get(name)!;
    const packed = zlib.deflateRawSync(data);
    const n = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(0x00210000, 10); // 1980-01-01 00:00, so the same files make the same zip
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(0x00210000, 12);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(n.length, 28);
    dir.writeUInt32LE(offset, 42);
    locals.push(head, n, packed);
    central.push(dir, n);
    offset += 30 + n.length + packed.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

// ---------------------------------------------------------------- XML

/** Why `xml` is not well-formed XML, or null when it is (tags closed in order, quoted attributes, known entities). */
export function xmlProblem(xml: string): string | null {
  const body = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!DOCTYPE[^>]*>/i, '');
  const stack: string[] = [];
  const TAG = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  let i = 0;
  let roots = 0;
  for (;;) {
    const lt = body.indexOf('<', i);
    const text = body.slice(i, lt < 0 ? undefined : lt);
    const bad = text.match(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/);
    if (bad) return `a bare "&" in text (write &amp;) near "${text.slice(Math.max(0, bad.index! - 20), bad.index! + 20).trim()}"`;
    if (lt < 0) break;
    TAG.lastIndex = lt;
    const m = TAG.exec(body);
    if (!m) return `a broken tag near "${body.slice(lt, lt + 60)}"`;
    const [, close, name, attrs, self] = m;
    if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(attrs)) return `a bare "&" in an attribute of <${name}>`;
    const seen = new Set<string>();
    for (const a of attrs.matchAll(/([A-Za-z_][\w.:-]*)\s*=/g)) {
      if (seen.has(a[1])) return `<${name}> has the attribute ${a[1]} twice`;
      seen.add(a[1]);
    }
    if (close) {
      const open = stack.pop();
      if (open !== name) return open ? `</${name}> closes <${open}>` : `</${name}> closes nothing`;
    } else if (!self) {
      if (!stack.length) roots++;
      stack.push(name);
    } else if (!stack.length) roots++;
    i = TAG.lastIndex;
  }
  if (stack.length) return `<${stack.at(-1)}> is never closed`;
  return roots === 1 ? null : `${roots} root elements (XML has one)`;
}

// ---------------------------------------------------------------- the check

export type Report = { file: string; kind: string; ok: boolean; errors: string[]; warnings: string[]; facts: string[] };
const KINDS: Record<string, string> = { '.pptx': 'presentation', '.docx': 'document', '.xlsx': 'sheet' };
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

/** Checks a .pptx, .docx or .xlsx before it is handed over: the package (every part well-formed, every link to an
    existing part, a content type for each), the traps of the packages that make them, and that it opens in its app. */
export async function check(file: string): Promise<Report> {
  const kind = KINDS[path.extname(file).toLowerCase()] ?? '';
  const r: Report = { file, kind, ok: false, errors: [], warnings: [], facts: [] };
  if (!kind) {
    r.errors.push('not a .pptx, .docx or .xlsx');
    return r;
  }
  let parts: Map<string, Buffer>;
  try {
    parts = unzip(fs.readFileSync(file));
  } catch (e) {
    r.errors.push((e as Error).message);
    return r;
  }
  const text = (p: string) => parts.get(p)?.toString('utf8') ?? '';
  // The package
  const types = text('[Content_Types].xml');
  if (!types) r.errors.push('[Content_Types].xml is missing');
  for (const [p, b] of parts) {
    if (!/\.(xml|rels|vml)$/i.test(p)) continue;
    const problem = xmlProblem(b.toString('utf8'));
    if (problem) r.errors.push(`${p}: ${problem}`);
  }
  const defaults = new Set([...types.matchAll(/<Default\b[^>]*>/g)].map((m) => attr(m[0], 'Extension')?.toLowerCase()));
  const overrides = new Set([...types.matchAll(/<Override\b[^>]*>/g)].map((m) => attr(m[0], 'PartName')?.replace(/^\//, '')));
  // A content type for a part that is not there is harmless (pptxgenjs writes some; Office opens such files).
  const ext = (p: string) => (p.split('/').at(-1)!.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase();
  for (const p of parts.keys()) if (p !== '[Content_Types].xml' && !overrides.has(p) && !defaults.has(ext(p))) r.errors.push(`${p} has no content type`);
  for (const [p, b] of parts) {
    if (!p.endsWith('.rels')) continue;
    const base = path.posix.dirname(path.posix.dirname(p));
    for (const m of b.toString('utf8').matchAll(/<Relationship\b[^>]*>/g)) {
      if (attr(m[0], 'TargetMode') === 'External') continue;
      const target = attr(m[0], 'Target') ?? '';
      const to = target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join(base === '.' ? '' : base, decodeURI(target)));
      if (!parts.has(to)) r.errors.push(`${p} links to ${to}, which is not in the file`);
    }
  }
  if (r.errors.length) return r;
  // The traps of each kind
  if (kind === 'presentation') await checkPptx(parts, r);
  if (kind === 'document') await checkDocx(parts, r);
  if (kind === 'sheet') await checkXlsx(parts, r);
  r.ok = !r.errors.length;
  return r;
}

async function checkPptx(parts: Map<string, Buffer>, r: Report) {
  const text = (p: string) => parts.get(p)?.toString('utf8') ?? '';
  const pres = text('ppt/presentation.xml');
  const sz = pres.match(/<p:sldSz\b[^>]*>/)?.[0] ?? '';
  const W = Number(attr(sz, 'cx'));
  const H = Number(attr(sz, 'cy'));
  if (!W || !H) r.errors.push('ppt/presentation.xml has no slide size');
  else r.facts.push(`slides ${(W / 914400).toFixed(2)} x ${(H / 914400).toFixed(2)} in (${Math.abs(W / H - 16 / 9) < 0.01 ? '16:9' : Math.abs(W / H - 4 / 3) < 0.01 ? '4:3' : 'own size'})`);
  const slides = [...parts.keys()].filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  for (const p of [...parts.keys()].filter((x) => /^ppt\/(slides|slideLayouts|slideMasters|charts|theme)\/[^/]+\.xml$/.test(x))) {
    const x = text(p);
    for (const m of x.matchAll(/<a:srgbClr\b[^>]*>/g)) {
      const v = attr(m[0], 'val') ?? '';
      if (!/^[0-9A-Fa-f]{6}$/.test(v)) {
        r.errors.push(`${p}: colour "${v}" is not six hex digits (pptxgenjs: write colours without #, like "1C3EBA"); PowerPoint calls the file damaged`);
        break;
      }
    }
  }
  for (const p of slides) {
    const x = text(p);
    for (const m of x.matchAll(/<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)) {
      const [x0, y0, w, h] = m.slice(1).map(Number);
      if (W && (x0 + w > W * 1.02 || y0 + h > H * 1.02 || x0 < -W * 0.02 || y0 < -H * 0.02)) {
        r.warnings.push(`${p}: a shape goes past the edge of the slide (pptxgenjs: a reused option object grows each time; make a new one per shape)`);
        break;
      }
    }
    for (const m of x.matchAll(/<a:(?:outer|inner|prst)Shdw\b[^>]*>/g)) {
      const dir = Number(attr(m[0], 'dir') ?? 0);
      const far = Math.max(Number(attr(m[0], 'blurRad') ?? 0), Number(attr(m[0], 'dist') ?? 0));
      if (dir > 21_600_000 || far > 2_000_000) {
        r.errors.push(`${p}: a shadow of impossible size (pptxgenjs: an option object used twice grows each time; make a new shadow object for every shape)`);
        break;
      }
    }
    if (/<a:t>\s*[•◦▪●■\-–*]\s/.test(x)) r.warnings.push(`${p}: a bullet typed as a character; use real bullets (pptxgenjs: bullet: true)`);
  }
  for (const p of [...parts.keys()].filter((x) => /^ppt\/charts\/chart\d+\.xml$/.test(x))) {
    const x = text(p);
    if (/<c:grouping val="(stacked|percentStacked)"\/>/.test(x) && /<c:dLblPos val="outEnd"\/>/.test(x)) r.errors.push(`${p}: labels outside the end ("outEnd") on a stacked chart: PowerPoint repairs the file (pptxgenjs: leave dataLabelPosition out)`);
    const axes = new Set([...x.matchAll(/<c:(?:catAx|valAx|dateAx|serAx)>\s*<c:axId val="(\d+)"\/>/g)].map((m) => m[1]));
    // The first two axes of each chart group must be there (a third, for 3-D series, may be left out).
    const used = new Set([...x.matchAll(/<c:(?:bar|line|area|scatter|radar|bubble)Chart>[\s\S]*?<\/c:\w+Chart>/g)].flatMap((m) => [...m[0].matchAll(/<c:axId val="(\d+)"\/>/g)].slice(0, 2).map((a) => a[1])));
    for (const a of used) if (!axes.has(a)) r.errors.push(`${p}: a chart uses axis ${a}, which is not there (pptxgenjs, combined chart: give both catAxes and valAxes lists)`);
  }
  const notes = [...parts.keys()].filter((p) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(p)).length;
  r.facts.push(`${slides.length} slides${notes ? `, ${notes} with notes` : ''}`);
  try {
    const { PptxHandler } = await import(vendor('vendor/ooxml-office/presentation-core.js'));
    const bytes = Buffer.from(zip(parts));
    const data: any = await quietly(() => new PptxHandler().load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)));
    if (data.slides.length !== slides.length) r.errors.push(`Presentation sees ${data.slides.length} slides, the file has ${slides.length}`);
    else r.facts.push('opens in Presentation');
  } catch (e) {
    r.errors.push(`Presentation cannot open it: ${(e as Error).message}`);
  }
}

async function checkDocx(parts: Map<string, Buffer>, r: Report) {
  const doc = parts.get('word/document.xml')?.toString('utf8') ?? '';
  if (!doc) {
    r.errors.push('word/document.xml is missing');
    return;
  }
  const styles = parts.get('word/styles.xml')?.toString('utf8') ?? '';
  const sz = doc.match(/<w:pgSz\b[^>]*>/)?.[0];
  if (!sz) r.warnings.push('no page size: Word then uses its own default (Letter in the US). docx: set page size, A4 is width 11906, height 16838');
  else {
    const w = Number(attr(sz, 'w:w'));
    const h = Number(attr(sz, 'w:h'));
    const name = (a: number, b: number) => (Math.abs(a - 11906) < 30 && Math.abs(b - 16838) < 30 ? 'A4' : Math.abs(a - 12240) < 30 && Math.abs(b - 15840) < 30 ? 'Letter' : `${(a / 1440).toFixed(2)} x ${(b / 1440).toFixed(2)} in`);
    r.facts.push(`page ${w <= h ? name(w, h) : `${name(h, w)} landscape`}`);
  }
  const tables = [...doc.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)].map((m) => m[0]);
  tables.forEach((t, i) => {
    const tw = t.match(/<w:tblW\b[^>]*>/)?.[0];
    if (!tw || attr(tw, 'w:type') !== 'dxa') r.warnings.push(`table ${i + 1}: its width is not in DXA (docx: width { size, type: WidthType.DXA } on the table; percent widths break in Google Docs)`);
    const cells = (t.match(/<w:tc>/g) ?? []).length;
    const sized = [...t.matchAll(/<w:tcW\b[^>]*>/g)].filter((m) => attr(m[0], 'w:type') === 'dxa').length;
    if (sized < cells) r.warnings.push(`table ${i + 1}: ${cells - sized} of ${cells} cells have no width in DXA (docx: the same widths on every cell)`);
  });
  if (/<w:shd\b[^>]*w:val="solid"/.test(doc)) r.errors.push('shading with ShadingType.SOLID: the cell comes out black. docx: type ShadingType.CLEAR with fill');
  if (/<w:t(?:\s[^>]*)?>[^<]*\n[^<]*<\/w:t>/.test(doc)) r.warnings.push('a line break inside text (\\n): Word shows it as a space. docx: a new Paragraph, or break: 1 on a TextRun');
  const typed = [...doc.matchAll(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g)].filter((m) => !/<w:numPr>/.test(m[0]) && /^(<[^>]*>|\s)*?<w:t(?:\s[^>]*)?>\s*([•◦▪●■]|[-–*]\s|\d+[.)]\s)/.test(m[0].replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, ''))).length;
  if (typed) r.warnings.push(`${typed} paragraph${typed > 1 ? 's start' : ' starts'} with a typed bullet or number: use list numbering (docx: numbering config + numbering: { reference, level })`);
  for (const id of new Set([...doc.matchAll(/<w:pStyle w:val="(Heading\d|Title)"\/>/g)].map((m) => m[1]))) {
    const def = styles.match(new RegExp(`<w:style\\b[^>]*w:styleId="${id}"[\\s\\S]*?</w:style>`))?.[0];
    if (!def) r.errors.push(`the style ${id} is used but not in word/styles.xml`);
    else if (!/<w:sz\b/.test(def) || !/<w:spacing\b/.test(def)) r.warnings.push(`the style ${id} has no ${!/<w:sz\b/.test(def) ? 'font size' : 'spacing'} of its own (docx: give every heading level font, size and spacing in paragraphStyles)`);
  }
  try {
    const { loadDocx } = await import(vendor('vendor/ooxml-office/document-core.js'));
    const loaded: any = await quietly(() => loadDocx(zip(parts)));
    const blocks = loaded.model.blocks;
    r.facts.push(`${blocks.filter((b: { type: string }) => b.type === 'paragraph').length} paragraphs, ${blocks.filter((b: { type: string }) => b.type === 'table').length} tables`);
    r.facts.push('opens in Document');
  } catch (e) {
    r.errors.push(`Document cannot open it: ${(e as Error).message}`);
  }
}

async function checkXlsx(parts: Map<string, Buffer>, r: Report) {
  const sheets = [...parts.keys()].filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p));
  let formulas = 0;
  let empty = 0;
  const errs = new Map<string, string>();
  for (const p of sheets) {
    const x = parts.get(p)!.toString('utf8');
    for (const m of x.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      if (!/<f\b/.test(m[2])) continue;
      formulas++;
      if (!/<v>[^<]*<\/v>/.test(m[2])) empty++;
      else if (/\st="e"/.test(m[1])) errs.set(attr(m[0], 'r') ?? '?', m[2].match(/<v>([^<]*)<\/v>/)![1]);
    }
  }
  if (empty) r.warnings.push(`${empty} of ${formulas} formulas have no stored result (openpyxl writes none): run "recalc" before anyone else reads the file`);
  if (errs.size) r.errors.push(`formulas that give errors: ${[...errs].slice(0, 8).map(([c, v]) => `${c} ${v}`).join(', ')}${errs.size > 8 ? ' …' : ''}`);
  const extras = [['xl/drawings/', 'drawings or charts'], ['xl/slicers/', 'slicers'], ['xl/pivotTables/', 'pivot tables'], ['xl/vbaProject.bin', 'macros']].filter(([p]) => [...parts.keys()].some((k) => k.startsWith(p)));
  if (extras.length) r.facts.push(`has ${extras.map((e) => e[1]).join(', ')}: openpyxl loses shapes and slicers when it saves; change such a file in its XML, or in Sheets`);
  r.facts.push(`${sheets.length} sheets, ${formulas} formulas`);
  try {
    const { loadWorkbook } = await import(vendor('vendor/ooxml-sheet/core.js'));
    const wb: any = await quietly(() => loadWorkbook(zip(parts)));
    r.facts.push(`opens in Sheets (${wb.sheets.map((s: { name: string }) => s.name).join(', ')})`);
  } catch (e) {
    r.errors.push(`Sheets cannot open it: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------- sheets

/** Stores the result of every formula of an .xlsx (the formulas stay), with the suite Sheets uses. Refuses a file whose
    drawings, slicers, pivot tables or macros its saving would lose. */
export async function recalc(file: string, out = file): Promise<{ formulas: number; lost: string[] }> {
  const before = unzip(fs.readFileSync(file));
  const { loadWorkbook, saveWorkbook, createEditSession } = await import(vendor('vendor/ooxml-sheet/core.js'));
  const wb: any = await quietly(() => loadWorkbook(new Uint8Array(fs.readFileSync(file))));
  const session = createEditSession(wb);
  session.calc.recalculateAll();
  const bytes = Buffer.from(await saveWorkbook(session.workbook, 'xlsx'));
  const after = unzip(bytes);
  const lost = [...before.keys()].filter((p) => /^xl\/(drawings|charts|slicers|slicerCaches|pivotTables|pivotCache|vbaProject|media)/.test(p) && !after.has(p));
  if (lost.length) throw new Error(`recalc would lose ${lost.slice(0, 5).join(', ')}: open the file in Sheets instead (it calculates when it opens), or leave the results to Excel`);
  fs.writeFileSync(out, bytes);
  let formulas = 0;
  for (const [p, b] of after) if (/^xl\/worksheets\//.test(p)) formulas += (b.toString('utf8').match(/<f\b/g) ?? []).length;
  return { formulas, lost };
}

/** A new .xlsx from Sheet's commands ({"commands":[…]} or a list; the same language as the Sheets app). */
export async function makeSheet(spec: unknown, out: string): Promise<{ check: string }> {
  const list = Array.isArray(spec) ? spec : (spec as { commands?: unknown[] })?.commands;
  if (!Array.isArray(list) || !list.length) throw new Error('a list of Sheet commands, like [{"op":"set","at":"A1","rows":[["Region","Sales"]]}]');
  const core = await import(vendor('vendor/ooxml-sheet/core.js'));
  const { SheetDoc } = await import(vendor('universe/apps/sheet/doc.js'));
  const session = core.createEditSession(core.createWorkbook());
  const doc = new SheetDoc(session, { name: path.basename(out), ui: {} });
  // Batches as Kriya would send them: an object with "commands" may also be a list of batches.
  const batches = Array.isArray(list[0]) ? (list as unknown[][]) : [list];
  const checks: string[] = [];
  for (const commands of batches) {
    const r = await doc.do({ rev: doc.rev, label: 'Make', commands });
    if (r.error) throw new Error(r.error);
    if (r.check) checks.push(r.check);
  }
  fs.writeFileSync(out, Buffer.from(await core.saveWorkbook(session.workbook, 'xlsx')));
  return { check: checks.join('; ') };
}

// ---------------------------------------------------------------- pages

/** Font files for a PDF: Office's fonts' free stand-ins that Kriya ships, and, for Indian scripts, fonts of this
    computer when it has them (Kriya ships none: see the report). */
function pdfFonts() {
  const dir = path.join(WEB, 'vendor', 'ooxml-sheet', 'fonts');
  const fonts: { family: string; bold?: boolean; italic?: boolean; data: Uint8Array }[] = [];
  const as: Record<string, string[]> = { Carlito: ['Calibri', 'Carlito'], Caladea: ['Cambria', 'Caladea'], Tinos: ['Times New Roman', 'Tinos', 'Arial'], Cousine: ['Courier New', 'Cousine'] };
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const m = f.match(/^(\w+)-(Regular|Bold|Italic|BoldItalic)\.ttf$/);
    if (!m) continue;
    const data = new Uint8Array(fs.readFileSync(path.join(dir, f)));
    for (const family of as[m[1]] ?? []) fonts.push({ family, bold: m[2].startsWith('Bold'), italic: m[2].endsWith('Italic'), data });
  }
  const system = [
    '/usr/share/fonts/truetype/lohit-devanagari/Lohit-Devanagari.ttf', '/usr/share/fonts/truetype/lohit-kannada/Lohit-Kannada.ttf',
    '/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf', '/usr/share/fonts/truetype/noto/NotoSansKannada-Regular.ttf',
    'C:\\Windows\\Fonts\\Nirmala.ttf', '/System/Library/Fonts/Supplemental/Devanagari Sangam MN.ttc', '/System/Library/Fonts/Supplemental/Kannada Sangam MN.ttc',
  ];
  for (const f of system) if (fs.existsSync(f)) fonts.push({ family: path.basename(f).replace(/\.tt[fc]$/, ''), data: new Uint8Array(fs.readFileSync(f)) });
  return fonts;
}

/** LibreOffice on this computer, when there is one (Kriya does not ship it). */
export function libreOffice(): string | null {
  const list = process.platform === 'win32' ? ['C:\\Program Files\\LibreOffice\\program\\soffice.exe'] : process.platform === 'darwin' ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice'] : ['/usr/bin/soffice', '/usr/bin/libreoffice', '/usr/local/bin/soffice', '/snap/bin/libreoffice'];
  return list.find((p) => fs.existsSync(p)) ?? null;
}

/** The pages of a file as a PDF, to look at before handing over. A .pptx with the suite; a .docx or .xlsx with
    LibreOffice when this computer has it (else: open it in its app and press PDF). */
export async function pdf(file: string, out = file.replace(/\.\w+$/, '.pdf')): Promise<{ out: string; pages: number; by: string; omitted: string[] }> {
  if (/\.pptx$/i.test(file)) {
    const { exportPptxFilePdf } = await import(vendor('vendor/ooxml-office/presentation-pdf.js'));
    const r: any = await quietly(() => exportPptxFilePdf(new Uint8Array(fs.readFileSync(file)), { fonts: pdfFonts() }));
    fs.writeFileSync(out, r.bytes);
    return { out, pages: r.report.pages, by: 'the suite', omitted: (r.report.omitted ?? []).map((o: { kind: string; reason: string }) => `${o.kind}: ${o.reason}`) };
  }
  const lo = libreOffice();
  if (!lo) throw new Error('this computer has no LibreOffice for .docx and .xlsx pages: open the file in its app and press PDF');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'officemake-'));
  try {
    const run = spawnSync(lo, [`-env:UserInstallation=${pathToFileURL(path.join(tmp, 'profile')).href}`, '--headless', '--convert-to', 'pdf', '--outdir', tmp, file], { timeout: 120_000, encoding: 'utf8' });
    const made = path.join(tmp, `${path.basename(file).replace(/\.\w+$/, '')}.pdf`);
    if (!fs.existsSync(made)) throw new Error(`LibreOffice made no PDF: ${(run.stderr || run.stdout || '').trim().slice(0, 200)}`);
    fs.copyFileSync(made, out);
    const pages = (fs.readFileSync(made, 'latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    return { out, pages, by: 'LibreOffice', omitted: [] };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- taking apart

export function unpack(file: string, dir: string): number {
  const parts = unzip(fs.readFileSync(file));
  const root = path.resolve(dir);
  for (const [p, b] of parts) {
    const to = path.resolve(root, p);
    if (!to.startsWith(root + path.sep)) throw new Error(`${p}: a name that leaves the folder`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, b);
  }
  return parts.size;
}
export function pack(dir: string, file: string): number {
  const root = path.resolve(dir);
  const parts = new Map<string, Buffer>();
  for (const f of fs.readdirSync(root, { recursive: true }) as string[]) {
    const full = path.join(root, f);
    if (fs.statSync(full).isFile()) parts.set(f.split(path.sep).join('/'), fs.readFileSync(full));
  }
  if (!parts.has('[Content_Types].xml')) throw new Error(`${dir} has no [Content_Types].xml: not an unpacked Office file`);
  fs.writeFileSync(file, zip(parts));
  return parts.size;
}

export function where() {
  const py = ['python3', 'python'].map((p) => spawnSync(p, ['-c', 'import sys; print(sys.version.split()[0])'], { encoding: 'utf8' })).find((r) => r.status === 0)?.stdout.trim() ?? null;
  const uv = spawnSync('uv', ['--version'], { encoding: 'utf8' }).status === 0;
  return {
    pptxgenjs: path.join(WEB, 'vendor', 'ooxml-make', 'pptxgenjs.mjs'),
    docx: path.join(WEB, 'vendor', 'ooxml-make', 'docx.mjs'),
    node: process.execPath,
    python: py,
    uv,
    openpyxl: uv ? 'uv run --with openpyxl==3.1.5 python make.py' : py ? 'python3 -m pip install openpyxl==3.1.5 (once)' : 'no Python here: make new sheets with "sheet" (Sheet commands)',
    libreoffice: libreOffice(),
  };
}

// ---------------------------------------------------------------- the command line

async function main(argv: string[]) {
  const [cmd, a, b] = argv;
  const say = (x: unknown) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 1));
  switch (cmd) {
    case 'where':
      return say(where());
    case 'check': {
      const r = await check(a);
      say([`${r.ok ? 'OK' : 'NOT OK'} ${r.file} (${r.kind || '?'})`, ...r.errors.map((e) => `error: ${e}`), ...r.warnings.map((w) => `warning: ${w}`), ...r.facts.map((f) => `· ${f}`)].join('\n'));
      return r.ok ? 0 : 1;
    }
    case 'recalc':
      return say(await recalc(a, b));
    case 'sheet':
      return say(await makeSheet(JSON.parse(fs.readFileSync(a, 'utf8')), b));
    case 'pdf':
      return say(await pdf(a, b));
    case 'unpack':
      return say(`${unpack(a, b)} parts in ${b}`);
    case 'pack':
      return say(`${pack(a, b)} parts in ${b}`);
    default:
      say('node server/officemake.ts where | check <file> | recalc <file.xlsx> [out] | sheet <commands.json> <out.xlsx> | pdf <file> [out.pdf] | unpack <file> <folder> | pack <folder> <file>');
      return 2;
  }
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};

if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(typeof code === 'number' ? code : 0),
    (e) => {
      console.error(`error: ${e.message}`);
      process.exit(1);
    },
  );
}
