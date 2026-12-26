import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import * as M from '../server/officemake.ts';

// Making Office files (server/officemake.ts and the skill office-files): the examples in the skill run as written and
// pass the check; the check catches the known traps of pptxgenjs, docx and openpyxl; recalc stores results; Sheets'
// commands make a sheet; a file taken apart, edited and put back together still opens; the vendored packages are the
// pinned ones.
const ROOT = path.resolve(import.meta.dirname, '..');
const SKILL = path.join(ROOT, 'templates', 'skills', 'office-files');
const MAKE = path.join(ROOT, 'web', 'vendor', 'ooxml-make');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'officemake-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const node = (script: string, cwd = tmp) => {
  const f = path.join(cwd, `s${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(f, script);
  const r = spawnSync(process.execPath, [f], { cwd, encoding: 'utf8', env: { ...process.env, KRIYA_APP_ROOT: ROOT } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const code = (md: string, lang: string) => [...fs.readFileSync(path.join(SKILL, md), 'utf8').matchAll(new RegExp('```' + lang + '\\n([\\s\\S]*?)```', 'g'))].map((m) => m[1]);
const imports = `const { default: PptxGenJS } = await import(${JSON.stringify(path.join(MAKE, 'pptxgenjs.mjs'))});\nconst D = await import(${JSON.stringify(path.join(MAKE, 'docx.mjs'))});\nconst fs = await import('node:fs');\n`;

test('the vendored packages are the pinned ones, with their checksums and licences', () => {
  const v = JSON.parse(fs.readFileSync(path.join(MAKE, 'VERSIONS.json'), 'utf8'));
  const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'office-make-vendor', 'package.json'), 'utf8')).dependencies;
  for (const name of ['pptxgenjs', 'docx']) assert.equal(v.packages.find((p: { name: string }) => p.name === name)?.version, pin[name]);
  for (const [f, sha] of Object.entries(v.files)) assert.equal(M.sha256(fs.readFileSync(path.join(MAKE, f))), sha, f);
  for (const p of v.packages) assert.match(p.license, /^(MIT|ISC|\(MIT AND Zlib\)|\(MIT OR GPL-3\.0-or-later\))$/, p.name);
  const lic = fs.readFileSync(path.join(MAKE, 'LICENSES.txt'), 'utf8');
  for (const p of v.packages) assert.ok(lic.includes(`==== ${p.name} ${p.version}`), p.name);
  assert.match(lic, /jszip .*Kriya uses JSZip under the MIT licence/);
});

test('the skill: its examples run as written and their files pass the check and open in their apps', async () => {
  const md = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  assert.match(md, /^---\nname: office-files\ndescription: "/);
  assert.ok(md.length < 6000, 'SKILL.md stays short; the details are in reference/');
  for (const f of ['presentation.md', 'document.md', 'sheet.md']) assert.ok(md.includes(`reference/${f.replace('.md', '')}`) || md.includes(f), f);
  // presentation.md and document.md: the first js block of each, run as it is.
  node(code('reference/presentation.md', 'js')[0]);
  node(code('reference/document.md', 'js')[0]);
  const deck = await M.check(path.join(tmp, 'Sales review.pptx'));
  assert.deepEqual([deck.ok, deck.errors, deck.warnings], [true, [], []]);
  assert.ok(deck.facts.includes('opens in Presentation'));
  const doc = await M.check(path.join(tmp, 'Quarterly review.docx'));
  assert.deepEqual([doc.ok, doc.errors, doc.warnings], [true, [], []]);
  assert.ok(doc.facts.includes('page A4') && doc.facts.includes('opens in Document'), doc.facts.join('; '));
  // sheet.md: the commands, through `sheet`.
  const cmds = JSON.parse(code('reference/sheet.md', 'json')[0]);
  const out = path.join(tmp, 'Budget.xlsx');
  const made = await M.makeSheet(cmds, out);
  assert.match(made.check, /D2 = 260/);
  const sheet = await M.check(out);
  assert.deepEqual([sheet.ok, sheet.warnings], [true, []], 'results stored: no recalc needed');
});

test('the check catches the traps of pptxgenjs and docx', async () => {
  node(`${imports}
const deck = () => { const p = new PptxGenJS(); p.layout = 'LAYOUT_16x9'; return p; };
let p = deck(); const shadow = { type: 'outer', blur: 3, offset: 2, angle: 45, color: '000000', opacity: 0.3 };
for (let i = 0; i < 3; i++) p.addSlide().addShape(p.ShapeType.rect, { x: 1, y: 1, w: 3, h: 1, fill: { color: 'FF0000' }, shadow });
fs.writeFileSync('shadow.pptx', await p.write({ outputType: 'nodebuffer' }));
p = deck(); p.addSlide().addChart(p.ChartType.bar, [{ name: 'A', labels: ['x','y'], values: [1,2] }, { name: 'B', labels: ['x','y'], values: [3,4] }], { x: 1, y: 1, w: 6, h: 4, barGrouping: 'stacked', showValue: true, dataLabelPosition: 'outEnd' });
fs.writeFileSync('stacked.pptx', await p.write({ outputType: 'nodebuffer' }));
p = deck(); p.addSlide().addChart([{ type: p.ChartType.bar, data: [{ name: 'A', labels: ['x','y'], values: [1,2] }], options: { barDir: 'col' } }, { type: p.ChartType.line, data: [{ name: 'B', labels: ['x','y'], values: [3,4] }], options: { secondaryValAxis: true, secondaryCatAxis: true } }], { x: 1, y: 1, w: 6, h: 4, valAxes: [{ showValAxisTitle: true }] });
fs.writeFileSync('combo.pptx', await p.write({ outputType: 'nodebuffer' }));
p = deck(); p.addSlide().addText('• typed', { x: 1, y: 1, w: 3, h: 1 });
fs.writeFileSync('typed.pptx', await p.write({ outputType: 'nodebuffer' }));
const doc = (children) => D.Packer.toBuffer(new D.Document({ sections: [{ children }] }));
fs.writeFileSync('table.docx', await doc([new D.Table({ width: { size: 100, type: D.WidthType.PERCENTAGE }, rows: [new D.TableRow({ children: [new D.TableCell({ children: [new D.Paragraph('a')], shading: { type: D.ShadingType.SOLID, color: 'auto', fill: 'D5E8F0' } })] })] })]));
fs.writeFileSync('lists.docx', await doc([new D.Paragraph('• typed bullet'), new D.Paragraph({ text: 'Head', heading: D.HeadingLevel.HEADING_1 })]));
`);
  const of = async (f: string) => M.check(path.join(tmp, f));
  const shadow = await of('shadow.pptx');
  assert.equal(shadow.ok, false);
  assert.match(shadow.errors.join('\n'), /slide2\.xml: a shadow of impossible size .*make a new shadow object/);
  assert.doesNotMatch(shadow.errors.join('\n'), /slide1\.xml/, 'the first use is still right');
  assert.match((await of('stacked.pptx')).errors.join(), /outEnd.*stacked chart/);
  assert.match((await of('combo.pptx')).errors.join(), /catAxes and valAxes/);
  assert.match((await of('typed.pptx')).warnings.join(), /bullet typed as a character/);
  const table = await of('table.docx');
  assert.match(table.errors.join(), /ShadingType\.SOLID/);
  assert.match(table.warnings.join('\n'), /width is not in DXA[\s\S]*1 of 1 cells have no width in DXA/);
  const lists = await of('lists.docx');
  assert.match(lists.warnings.join('\n'), /typed bullet or number[\s\S]*Heading1 has no spacing/);
});

test('the check finds a damaged package: broken XML, a missing part, no content type, not a zip', async () => {
  const good = path.join(tmp, 'Quarterly review.docx');
  if (!fs.existsSync(good)) node(code('reference/document.md', 'js')[0]);
  const dir = path.join(tmp, 'damaged');
  assert.ok(M.unpack(good, dir) > 5);
  const docXml = path.join(dir, 'word', 'document.xml');
  const original = fs.readFileSync(docXml, 'utf8');
  const variant = async (name: string, change: () => void) => {
    fs.rmSync(dir, { recursive: true, force: true });
    M.unpack(good, dir);
    change();
    M.pack(dir, path.join(tmp, name));
    return M.check(path.join(tmp, name));
  };
  assert.match((await variant('a.docx', () => fs.writeFileSync(docXml, original.replace('</w:body>', '')))).errors.join(), /word\/document\.xml: .*(never closed|closes)/);
  assert.match((await variant('b.docx', () => fs.writeFileSync(docXml, original.replace('Quarterly review', 'Sales & more')))).errors.join(), /bare "&"/);
  assert.match((await variant('c.docx', () => fs.rmSync(path.join(dir, 'word', 'styles.xml')))).errors.join(), /links to word\/styles\.xml, which is not in the file/);
  assert.match((await variant('d.docx', () => fs.writeFileSync(path.join(dir, 'word', 'extra.bin'), 'x'))).errors.join(), /word\/extra\.bin has no content type/);
  fs.writeFileSync(path.join(tmp, 'e.docx'), 'not a zip at all, only some words that go on for a while to be long enough');
  assert.match((await M.check(path.join(tmp, 'e.docx'))).errors.join(), /not a zip file/);
  // An edit in the XML that is right: it still opens, and shows the new words.
  const ok = await variant('f.docx', () => fs.writeFileSync(docXml, original.replace('Quarterly review', 'Yearly review ಕನ್ನಡ')));
  assert.equal(ok.ok, true, ok.errors.join());
  const { loadDocx } = await import('../web/vendor/ooxml-office/document-core.js' as string);
  const m = (await loadDocx(fs.readFileSync(path.join(tmp, 'f.docx')))).model;
  assert.equal(m.blocks[0].runs.map((r: { text: string }) => r.text).join(''), 'Yearly review ಕನ್ನಡ');
});

test('xmlProblem: well-formed or not', () => {
  for (const ok of ['<a/>', '<a b="1"><c>t &amp; u</c></a>', '<?xml version="1.0"?>\n<a><!-- <x> --><![CDATA[<y>]]></a>']) assert.equal(M.xmlProblem(ok), null, ok);
  for (const [bad, why] of [['<a><b></a>', /closes <b>/], ['<a>', /never closed/], ['<a/><b/>', /2 root/], ['<a b="1" b="2"/>', /twice/], ['<a>x & y</a>', /bare "&"/], ['<a b=1/>', /broken tag/]] as const) assert.match(M.xmlProblem(bad) ?? '', why, bad);
});

test('recalc stores the results of formulas written without them (as openpyxl writes), and keeps the formulas', async () => {
  const src = path.join(tmp, 'Budget.xlsx');
  if (!fs.existsSync(src)) await M.makeSheet(JSON.parse(code('reference/sheet.md', 'json')[0]), src);
  // Take the results out, as openpyxl leaves them.
  const dir = path.join(tmp, 'noresults');
  M.unpack(src, dir);
  const s1 = path.join(dir, 'xl', 'worksheets', 'sheet1.xml');
  fs.writeFileSync(s1, fs.readFileSync(s1, 'utf8').replace(/(<\/f>)<v>[^<]*<\/v>/g, '$1'));
  const bare = path.join(tmp, 'bare.xlsx');
  M.pack(dir, bare);
  assert.match((await M.check(bare)).warnings.join(), /2 of 2 formulas have no stored result/);
  const r = await M.recalc(bare);
  assert.deepEqual(r, { formulas: 2, lost: [] });
  const again = await M.check(bare);
  assert.deepEqual(again.warnings, []);
  const xml = M.unzip(fs.readFileSync(bare)).get('xl/worksheets/sheet1.xml')!.toString();
  assert.match(xml, /<c r="D2"[^>]*><f>B2\+C2<\/f><v>260<\/v><\/c>/);
});

test('pdf: a presentation\'s pages with the suite; the command line answers in plain words', async () => {
  const deck = path.join(tmp, 'Sales review.pptx');
  if (!fs.existsSync(deck)) node(code('reference/presentation.md', 'js')[0]);
  const r = await M.pdf(deck, path.join(tmp, 'deck.pdf'));
  assert.deepEqual([r.pages, r.by], [1, 'the suite']);
  assert.equal(fs.readFileSync(path.join(tmp, 'deck.pdf')).subarray(0, 5).toString(), '%PDF-');
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'server', 'officemake.ts'), 'check', deck], { encoding: 'utf8' });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /^OK .*Sales review\.pptx \(presentation\)\n· slides 10\.00 x 5\.63 in \(16:9\)/);
  const bad = spawnSync(process.execPath, [path.join(ROOT, 'server', 'officemake.ts'), 'check', path.join(tmp, 'e.docx')], { encoding: 'utf8' });
  if (fs.existsSync(path.join(tmp, 'e.docx'))) assert.equal(bad.status, 1);
  const w = M.where();
  assert.equal(w.pptxgenjs, path.join(MAKE, 'pptxgenjs.mjs'));
});
