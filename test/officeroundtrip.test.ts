import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import * as M from '../server/officemake.ts';

// Fifteen different presentations and fifteen different documents (test/fixtures/office-variety.mjs): each is opened
// the way its app opens it, one thing is changed with the app's own command, it is saved and read back. Nothing may be
// lost: no part of the file, no text, no picture, link, footnote, table, chart, list, note or formatting; the change
// is there; the file passes the check. OFFICE_ROUNDTRIP_TABLE=<file> writes the table for the report.
const V: any = await import('./fixtures/office-variety.mjs' as string);
const { loadDocx }: any = await import('../web/vendor/ooxml-office/document-core.js' as string);
const { PptxHandler }: any = await import('../web/vendor/ooxml-office/presentation-core.js' as string);
const DC: any = await import('../web/universe/apps/document/commands.js' as string);
const PC: any = await import('../web/universe/apps/presentation/commands.js' as string);
const quiet = async <T>(f: () => Promise<T>) => {
  const w = [console.log, console.info, console.warn];
  console.log = console.info = console.warn = () => {};
  try {
    return await f();
  } finally {
    [console.log, console.info, console.warn] = w;
  }
};

const MARK = ' (checked)';
const TAGS: Record<string, string[]> = {
  pptx: ['p:sp', 'p:pic', 'p:graphicFrame', 'a:tbl', 'c:chart', 'a:hlinkClick', 'a:buChar', 'a:buAutoNum', 'a:outerShdw', 'a:prstDash', 'p:bg', 'a:rtl', 'p:txBody'],
  docx: ['w:p', 'w:tbl', 'w:tc', 'w:drawing', 'w:hyperlink', 'w:footnoteReference', 'w:numPr', 'w:pStyle', 'w:headerReference', 'w:footerReference', 'w:sectPr', 'w:br', 'w:b', 'w:i', 'w:u', 'w:color', 'w:highlight', 'w:bidi', 'w:rtl', 'w:fldChar', 'w:shd', 'w:pgSz'],
};
const xmlParts = (parts: Map<string, Buffer>) => [...parts].filter(([p]) => /\.xml$/.test(p));
const textOf = (parts: Map<string, Buffer>, kind: string) => xmlParts(parts).flatMap(([, b]) => [...b.toString().matchAll(kind === 'pptx' ? /<a:t>([^<]*)<\/a:t>/g : /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1])).join('');
const countOf = (parts: Map<string, Buffer>, kind: string) => Object.fromEntries(TAGS[kind].map((t) => [t, xmlParts(parts).reduce((n, [, b]) => n + (b.toString().match(new RegExp(`<${t}[ />]`, 'g')) ?? []).length, 0)]));

async function editDocx(bytes: Buffer) {
  const loaded: any = await quiet(() => loadDocx(bytes));
  const m = loaded.model;
  let n = DC.nameBlocks(m.blocks, 1);
  const p = m.blocks.find((b: any) => b.type === 'paragraph' && DC.textOf(b).trim());
  await DC.runCommands(m.blocks, [{ op: 'text', at: p.kid, text: DC.textOf(p) + MARK }], { model: m, next: () => `b${n++}` });
  for (const b of m.blocks) delete b.kid;
  return Buffer.from(await loaded.save(m));
}
async function editPptx(bytes: Buffer) {
  const h = new PptxHandler();
  const d: any = await quiet(() => h.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)));
  PC.nameSlides(d.slides);
  const e = d.slides.flatMap((s: any) => s.elements).find((x: any) => (x.type === 'text' || x.type === 'shape') && PC.plainText(x).trim());
  const table = e ? null : d.slides.flatMap((s: any) => s.elements).find((x: any) => x.type === 'table');
  const size = { width: d.width, height: d.height };
  if (e || table) {
    const word = e ? PC.paragraphsOf(e).flatMap((p: any) => p.runs).find((r: any) => r.text?.trim()).text : table.tableData.rows[1].cells[0].textRuns[0].text;
    await PC.runCommands(d.slides, [{ op: 'replace', at: (e ?? table).kid, find: word, with: word + MARK, case: true }], { size });
  } else await PC.runCommands(d.slides, [{ op: 'notes', at: 's1', text: `Charts${MARK}` }], { size }); // only charts: a note
  for (const s of d.slides) {
    delete s.kid;
    delete s.kidNext;
    for (const x of s.elements) delete x.kid;
  }
  return Buffer.from(await quiet(() => h.save(d.slides)));
}

const rows: string[] = [];
for (const [kind, make, edit] of [['docx', V.docs, editDocx], ['pptx', V.decks, editPptx]] as const) {
  test(`${kind}: 15 different files, one change each, saved and read back, nothing lost`, async () => {
    const files = await make();
    assert.equal(files.length, 15);
    for (const f of files) {
      const t0 = performance.now();
      const out = await edit(f.bytes);
      const ms = Math.round(performance.now() - t0);
      const before = M.unzip(f.bytes);
      const after = M.unzip(out);
      const lost = [...before.keys()].filter((p) => !after.has(p));
      assert.deepEqual(lost, [], `${f.name}: parts lost`);
      const t1 = textOf(after, kind);
      assert.ok(t1.includes(MARK), `${f.name}: the change is there`);
      assert.equal(t1.replace(MARK, '').replace(/^Charts/, ''), textOf(before, kind), `${f.name}: all text kept`);
      const c0 = countOf(before, kind);
      const c1 = countOf(after, kind);
      const fewer = Object.keys(c0).filter((k) => c1[k] < c0[k]).map((k) => `${k} ${c0[k]}→${c1[k]}`);
      assert.deepEqual(fewer, [], `${f.name}: nothing of these lost`);
      // More is allowed only by one: the new words are a run of their own with the look of the words before them.
      const more = Object.keys(c0).filter((k) => c1[k] > c0[k] + 1);
      assert.deepEqual(more, [], `${f.name}: nothing doubled`);
      const tmp = `${process.env.TMPDIR ?? '/tmp'}/rt-${process.pid}-${f.name}`;
      fs.writeFileSync(tmp, out);
      const r = await M.check(tmp);
      fs.rmSync(tmp);
      assert.equal(r.ok, true, `${f.name}: ${r.errors.join('; ')}`);
      for (const s of ['इस तिमाही बिक्री 18 प्रतिशत बढ़ी', 'ಈ ತ್ರೈಮಾಸಿಕದಲ್ಲಿ ಮಾರಾಟ 18 ಶೇಕಡಾ ಹೆಚ್ಚಾಗಿದೆ']) if (textOf(before, kind).includes(s)) assert.ok(t1.includes(s), `${f.name}: ${s}`);
      rows.push(`| ${f.name} | ${f.what} | ${before.size} | 0 | ${Object.keys(c0).filter((k) => c0[k]).length} kinds kept | ${ms} ms |`);
    }
  });
}
test('the table for the report', { skip: !process.env.OFFICE_ROUNDTRIP_TABLE }, () => {
  fs.writeFileSync(process.env.OFFICE_ROUNDTRIP_TABLE!, `| File | What it has | Parts | Parts lost | Things counted | Open, change, save |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n`);
});
