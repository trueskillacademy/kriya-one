#!/usr/bin/env node
// Rebuild web/vendor/ooxml-sheet/: our own fixed copy of the ooxml suite's spreadsheet (github.com/ChristopherVR/ooxml,
// Apache-2.0), only the parts Sheet uses, with our few patches (scripts/sheet-vendor/patches.mjs).
//   node scripts/build-sheet-vendor.mjs            needs network for npm the first time
//   node scripts/build-sheet-vendor.mjs --check    builds and compares with what is in the repository, writes nothing
//   --from <folder>                                 a folder where `npm ci` of scripts/sheet-vendor/ was already done
// The versions are exact and package-lock.json holds npm's checksums, so the same input gives the same files.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PATCHES } from './sheet-vendor/patches.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(REPO, 'scripts', 'sheet-vendor');
const OUT = path.join(REPO, 'web', 'vendor', 'ooxml-sheet');
const check = process.argv.includes('--check');
const from = process.argv.includes('--from') ? path.resolve(process.argv[process.argv.indexOf('--from') + 1]) : null;
const KEEP = new Set(['README.md', 'fonts']); // written by hand, or by another script

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sheet-vendor-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
if (from) fs.cpSync(path.join(from, 'node_modules'), path.join(tmp, 'node_modules'), { recursive: true });
for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(SRC, f), path.join(tmp, f));
// --ignore-scripts: nothing that was downloaded runs, except esbuild when it is called below.
if (!from) execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: tmp, stdio: 'inherit' });
const mod = (p) => path.join(tmp, 'node_modules', p);
const lock = JSON.parse(fs.readFileSync(path.join(tmp, 'package-lock.json'), 'utf8')).packages;
for (const [p, v] of Object.entries(JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).dependencies)) {
  const got = JSON.parse(fs.readFileSync(mod(`${p}/package.json`), 'utf8')).version;
  if (got !== v) throw new Error(`${p}: ${got} is installed, ${v} is wanted`);
}

for (const { id, file, find, put } of PATCHES) {
  const f = mod(file);
  const s = fs.readFileSync(f, 'utf8');
  const n = s.split(find).length - 1;
  if (n !== 1) throw new Error(`patch ${id}: its place is there ${n} times in ${file}, not once`);
  fs.writeFileSync(f, s.replace(find, () => put));
}

// Left out: other programs of the suite, macros, working together over a server, add-ins, languages, older formats and
// dialogs of the suite's ribbon. Each is loaded on demand in the original; here that load fails with a plain message.
const DROP = [
  /ooxml-core\/dist\/(automation|vba|collab|visio|docx|pptx)\//,
  /xlsx\/(collab|ods|xlsb)\//,
  /xlsx\/ui\/locales\//,
  /opc\/(sign-package|vba)\.mjs/,
  /ooxml-ui\/dist\/(docx|pptx|visio|vba|teams|suite)\//,
  /ooxml-ui\/dist\/(session|live-session|vba-host|add-ins?-[a-z-]+|help-dialogs|share-dialog-translations|connections-pane|edit-links|refresh-all|get-data|options-dialog|local-model-object|equation|proofing-tools|spelling|indexed-db-recovery|webfont-request|conflict-resolution|word-art-picker|chart-format-locales)-[A-Z0-9]{8}\.js/,
  /ooxml-core\/dist\/xlsx\/chunks\/vba-[A-Z0-9]{8}\.mjs/, // runs macros; Sheet opens no files with macros
  // Left out because it is not clear that they may be shipped under an open licence:
  /ooxml-core\/dist\/diagram\/builtin\//, // Microsoft's own SmartArt layout, style and colour definitions
  /(drawingml|xlsx)\/chunks\/(theme-gallery|theme-package|theme-effect-presets)-[A-Z0-9]{8}\.mjs/, // the themes of Office
  /node_modules\/emf-converter\//, // draws EMF, WMF, TIFF and CMYK pictures with tables measured from Windows
];
const dropped = new Set();
const leaveOut = {
  name: 'leave-out',
  setup(b) {
    b.onResolve({ filter: /.*/ }, async (a) => {
      if (a.pluginData === 'again' || a.kind !== 'dynamic-import') return undefined;
      const r = await b.resolve(a.path, { kind: a.kind, importer: a.importer, resolveDir: a.resolveDir, pluginData: 'again' });
      if (r.errors.length || !DROP.some((d) => d.test(r.path))) return r;
      dropped.add(path.relative(path.join(tmp, 'node_modules'), r.path));
      return { path: path.relative(tmp, r.path), namespace: 'left-out' };
    });
    b.onLoad({ filter: /.*/, namespace: 'left-out' }, () => ({ contents: 'throw new Error("This is not part of Kriya\'s Sheet.");\nexport default {};', loader: 'js' }));
  },
};

// core.js needs no window (the adapter's tests run it in Node); grid.js is what is drawn; pdf.js loads on the first PDF.
fs.writeFileSync(path.join(tmp, 'grid.js'), "export { defineXlsxEditor } from 'ooxml-ui/xlsx';\n");
fs.writeFileSync(path.join(tmp, 'core.js'), `export {
  createEditSession, createWorkbook, displayText, parseRange, formatRange, columnLabel, columnIndex, quoteSheetName, usedRange, styleAt,
  parseFormula, formulaPolicyIssue, cellInputText, isCellError, formatValue, FUNCTION_CATALOG, validateSheetName, validateDefinedName, prepareXlsxChartEngine,
  shiftFormula, isDateFormat, createGridMetrics,
} from 'ooxml-core/xlsx';
export { loadWorkbook, saveWorkbook, csvToWorkbook, sheetToCsv, detectWorkbookFormat } from 'ooxml-core/xlsx/load';
`);
fs.writeFileSync(path.join(tmp, 'pdf.js'), "export { exportXlsxPdf } from 'ooxml-core/xlsx/pdf-export';\n");

const esbuild = createRequire(pathToFileURL(path.join(tmp, 'package.json')).href)('esbuild');
const built = await esbuild.build({
  absWorkingDir: tmp,
  entryPoints: { core: 'core.js', grid: 'grid.js', pdf: 'pdf.js' },
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2023',
  minify: true,
  legalComments: 'none', // LICENSES.txt has them in full
  chunkNames: 'parts/[hash]',
  outdir: 'out',
  metafile: true,
  write: false,
  plugins: [leaveOut],
  logLevel: 'error',
});
const files = new Map(built.outputFiles.map((f) => [path.relative(path.join(tmp, 'out'), f.path), Buffer.from(f.contents)]));

// Every package that ended up in the files, with its licence text.
const used = new Set();
for (const o of Object.values(built.metafile.outputs))
  for (const [i, { bytesInOutput }] of Object.entries(o.inputs)) {
    const m = bytesInOutput && !i.startsWith('left-out:') && i.match(/(?:^|:)node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (m) used.add(m[1]);
  }
// The suite has other people's code built into some of its own files; each such piece starts with a comment naming it.
// One of them, mtx-decompressor (fonts inside PowerPoint and Word files), is MPL-2.0 and not needed for Sheet.
const inside = new Set();
for (const o of Object.values(built.metafile.outputs))
  for (const [i, { bytesInOutput }] of Object.entries(o.inputs)) {
    const f = path.join(tmp, i.replace(/^[a-z-]+:/, ''));
    if (!bytesInOutput || !fs.existsSync(f)) continue;
    for (const [, name] of fs.readFileSync(f, 'utf8').matchAll(/^\/\/ .*node_modules\/\.bun\/([^/]+)\//gm)) inside.add(name);
  }
if ([...inside, ...used].some((n) => n.startsWith('mtx-decompressor'))) (console.error('mtx-decompressor (MPL-2.0) is in the files: leave it out, or add its notice and source offer'), process.exit(1));
// The same for what was left out as doubtful: none of its marks may be in any file.
const marks = ['Ion Boardroom', 'urn:diagrams.loki3.com', 'officeart/2005/8/layout/architecture', 'H4sIAAAAAAACCt1ZXXPaOhD9', '<dgm:colorsDef xmlns:dgm'];
for (const [n, b] of files) for (const m of marks) if (b.includes(m)) (console.error(`${n} has “${m}” in it: a part that was left out came back`), process.exit(1));
const texts = [];
const packages = {};
for (const p of [...used].sort()) {
  const j = JSON.parse(fs.readFileSync(mod(`${p}/package.json`), 'utf8'));
  packages[p] = { version: j.version, license: j.license, integrity: lock[`node_modules/${p}`].integrity };
  const own = fs.readdirSync(mod(p)).filter((f) => /^(licen[cs]e|notice|copying|third[-_]party)/i.test(f)).sort();
  texts.push(`==== ${p} ${j.version} (${j.license})\n\n${p === 'jszip' ? 'Kriya uses JSZip under the MIT licence. The GPL text below is JSZip’s other offer and is not used.\n\n' : ''}${own.length ? own.map((f) => `---- ${f}\n\n${fs.readFileSync(path.join(mod(p), f), 'utf8').trim()}`).join('\n\n') : `The package has no licence file of its own. Its package.json says: ${j.license}. ${j.repository?.url ?? j.homepage ?? ''}`}`);
}
// JSZip comes as one finished file with these inside.
const inJszip = ['pako', 'lie', 'immediate', 'setimmediate'];
if (used.has('jszip'))
  for (const p of inJszip) {
    const j = JSON.parse(fs.readFileSync(mod(`${p}/package.json`), 'utf8'));
    const own = fs.readdirSync(mod(p)).filter((f) => /^licen[cs]e/i.test(f));
    if (!own.length) throw new Error(`${p} has no licence file`);
    packages[p] = { version: j.version, license: j.license, integrity: lock[`node_modules/${p}`].integrity, inside: 'jszip' };
    texts.push(`==== ${p} ${j.version} (${j.license}), inside JSZip's own file\n\n${own.map((f) => fs.readFileSync(path.join(mod(p), f), 'utf8').trim()).join('\n\n')}`);
  }
for (const [p, { license }] of Object.entries(packages))
  if (!/^(MIT|ISC|Apache-2\.0|BSD-3-Clause|\(MIT AND Zlib\)|\(MIT OR GPL-3\.0-or-later\))$/.test(license)) (console.error(`${p}: ${license} has to be looked at first`), process.exit(1));
texts.unshift(`About the suite's own list of other people's work further down: it names everything the whole suite uses. Of that list, only what has its own entry here is in these files. In particular mtx-decompressor (MPL-2.0, https://github.com/ChristopherVR/pptx-viewer) is not in them, in no form; the build stops if it were.`);
files.set('LICENSES.txt', Buffer.from(`Licences and notices of everything in this folder's .js files (fonts/ has its own).\nBuilt by scripts/build-sheet-vendor.mjs.\n\n${texts.join('\n\n\n')}\n`));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
files.set('VERSIONS.json', Buffer.from(JSON.stringify({
  packages,
  builtIntoTheSuite: [...inside].sort(),
  esbuild: esbuild.version,
  patches: PATCHES.map(({ id, file }) => ({ id, file })),
  leftOut: [...dropped].sort(),
  sha256: Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, b]) => [n, sha(b)])),
}, null, 2) + '\n'));

if (check) {
  const bad = [...files].filter(([n, b]) => !fs.existsSync(path.join(OUT, n)) || !fs.readFileSync(path.join(OUT, n)).equals(b)).map(([n]) => n);
  if (bad.length) (console.error(`not the same as in the repository: ${bad.slice(0, 10).join(', ')} (${bad.length})`), process.exit(1));
  console.log(`web/vendor/ooxml-sheet: the same ${files.size} files again`);
  process.exit(0);
}
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (!KEEP.has(f)) fs.rmSync(path.join(OUT, f), { recursive: true });
for (const [n, b] of files) {
  fs.mkdirSync(path.dirname(path.join(OUT, n)), { recursive: true });
  fs.writeFileSync(path.join(OUT, n), b);
}
console.log(`web/vendor/ooxml-sheet: ${files.size} files, ${(built.outputFiles.reduce((s, f) => s + f.contents.length, 0) / 1e6).toFixed(1)} MB; ${used.size} packages; ${dropped.size} parts left out`);
