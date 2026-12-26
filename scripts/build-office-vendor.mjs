#!/usr/bin/env node
// Rebuild web/vendor/ooxml-office/: our own fixed copy of the ooxml suite's Word and PowerPoint parts
// (github.com/ChristopherVR/ooxml, Apache-2.0) for the apps Document and Presentation. Same packages, versions and
// checksums as Sheet's copy (scripts/sheet-vendor/package*.json), same guards: nothing MPL, nothing of what was left out
// as doubtful, only the licences listed below.
//   node scripts/build-office-vendor.mjs            needs network for npm the first time
//   node scripts/build-office-vendor.mjs --check    builds and compares with what is in the repository, writes nothing
//   --from <folder>                                  a folder where `npm ci` of scripts/sheet-vendor/ was already done
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(REPO, 'scripts', 'sheet-vendor');
const OUT = path.join(REPO, 'web', 'vendor', 'ooxml-office');
const check = process.argv.includes('--check');
const from = process.argv.includes('--from') ? path.resolve(process.argv[process.argv.indexOf('--from') + 1]) : null;
const KEEP = new Set(['README.md']);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-vendor-')));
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

// Left out: other programs of the suite, macros, working together over a server, add-ins, sharing, languages, 3D and the
// suite's own assistant. Each is loaded on demand in the original; here that load fails with a plain message.
const DROP = [
  /ooxml-core\/dist\/(automation|vba|collab|visio)\//,
  /ooxml-ui\/dist\/(visio|vba|teams|suite)\//,
  /opc\/(sign-package|vba)\.mjs/,
  /ooxml-ui\/dist\/(session|live-session|vba-host|add-ins?-[a-z-]+|help-dialogs|share-dialog-translations|connections-pane|get-data|options-dialog|indexed-db-recovery|webfont-request|conflict-resolution)-[A-Z0-9]{8}\.js/,
  /ooxml-ui\/dist\/docx\/collaboration-loader/,
];
// Left out because it is not clear that they may be shipped under an open licence (as in Sheet's copy). These may not
// come in by any way, the build stops.
const DOUBT = [
  /ooxml-core\/dist\/diagram\/builtin\//, // Microsoft's own SmartArt layout, style and colour definitions
  /chunks\/(theme-gallery|theme-package|theme-effect-presets)-[A-Z0-9]{8}\.mjs/, // the themes of Office
  /node_modules\/emf-converter\//, // draws EMF, WMF, TIFF and CMYK pictures with tables measured from Windows
];
DROP.push(...DOUBT);
// Optional parts the suite asks for only when a file needs them, and which Kriya does not install.
const PEERS = /^(three|ai|react|vue|solid-js|@napi-rs\/canvas|node-forge)(\/|$)/;
// mtx-decompressor (MPL-2.0) reads fonts packed inside Word and PowerPoint files. The suite has it built into some
// of its own files; those are recognised by the comment that names it and left out. Packed fonts are then not drawn;
// the text shows in the nearest font.
const MPL = /node_modules\/\.bun\/mtx-decompressor@|from ['"]mtx-decompressor['"]/;
const dropped = new Set();
const leaveOut = {
  name: 'leave-out',
  setup(b) {
    b.onResolve({ filter: /.*/ }, async (a) => {
      if (a.pluginData === 'again') return undefined;
      // The one place the suite reads mtx-decompressor directly: it gets a stand-in that refuses, and the suite then
      // goes on without that font (it catches the error).
      if (a.path === 'mtx-decompressor') return (dropped.add('mtx-decompressor (a stand-in that refuses)'), { path: 'mtx-decompressor', namespace: 'no-mpl' });
      // Microsoft's SmartArt definitions are also imported directly by the suite's slide code: there an empty stand-in
      // takes their place (no built-in layouts to pick; SmartArt is drawn from what the file itself holds).
      if (a.path === 'ooxml-core/diagram/builtin') return (dropped.add('ooxml-core/diagram/builtin (an empty stand-in)'), { path: a.path, namespace: 'no-doubt' });
      if (a.kind !== 'dynamic-import') return undefined;
      if (PEERS.test(a.path)) return (dropped.add(`${a.path} (not installed)`), { path: a.path, namespace: 'left-out' });
      const r = await b.resolve(a.path, { kind: a.kind, importer: a.importer, resolveDir: a.resolveDir, pluginData: 'again' });
      if (r.errors.length) return r;
      const mpl = /\.m?js$/.test(r.path) && MPL.test(fs.readFileSync(r.path, 'utf8').slice(0, 400));
      if (!mpl && !DROP.some((d) => d.test(r.path))) return r;
      dropped.add(path.relative(path.join(tmp, 'node_modules'), r.path));
      return { path: path.relative(tmp, r.path), namespace: 'left-out' };
    });
    b.onLoad({ filter: /.*/, namespace: 'no-mpl' }, () => ({ contents: 'export function decompressEotFont() { throw new Error("Packed fonts are not part of Kriya\'s Office apps."); }\n', loader: 'js' }));
    b.onLoad({ filter: /.*/, namespace: 'no-doubt' }, () => ({ contents: [
      'export const BUILTIN_SMARTART_LAYOUTS = [], BUILTIN_SMARTART_STYLE_DEFINITIONS = [], BUILTIN_SMARTART_COLORS_ID = "", BUILTIN_SMARTART_COLORS_XML = "", BUILTIN_SMARTART_QUICK_STYLE_ID = "", BUILTIN_SMARTART_QUICK_STYLE_XML = "";',
      'export const listBuiltinSmartArtLayouts = () => [], findBuiltinSmartArtLayout = () => undefined, findBuiltinSmartArtStyleDefinition = () => undefined, builtinLayoutIdForPreset = () => undefined, defaultBuiltinSmartArtLayoutId = () => undefined, builtinSmartArtFormatChange = () => undefined;',
      'export const loadBuiltinSmartArtLayoutXml = async () => undefined, loadBuiltinSmartArtStyleDefinitionXml = async () => undefined;',
    ].join('\n'), loader: 'js' }));
    b.onLoad({ filter: /.*/, namespace: 'left-out' }, () => ({ contents: 'throw new Error("This is not part of Kriya\'s Office apps.");\nexport default {};', loader: 'js' }));
  },
};

// document.js: the Word page (view only in Kriya) and the Word model; presentation.js: the slide renderer and the
// PowerPoint model; the PDF parts load on the first PDF.
fs.writeFileSync(path.join(tmp, 'document.js'), "export { registerDocxEditor } from 'ooxml-ui/docx/editor';\nexport { loadDocx } from 'ooxml-core/docx';\n");
fs.writeFileSync(path.join(tmp, 'presentation.js'), `export { loadPresentation, revokeBlobUrls, renderSlideStage, createDefaultRegistry, disposePptxRenderStage } from 'ooxml-ui/pptx/dom';
export { createTranslator } from 'ooxml-ui/pptx/i18n';
export { PptxHandler } from 'ooxml-core/pptx';
`);
// The *-core.js files need no window: the tests run them in Node.
fs.writeFileSync(path.join(tmp, 'document-core.js'), "export { loadDocx } from 'ooxml-core/docx';\n");
fs.writeFileSync(path.join(tmp, 'presentation-core.js'), "export { PptxHandler } from 'ooxml-core/pptx';\n");
fs.writeFileSync(path.join(tmp, 'presentation-pdf.js'), "export { exportPptxFilePdf } from 'ooxml-core/pptx/pdf-export';\n");

const esbuild = createRequire(pathToFileURL(path.join(tmp, 'package.json')).href)('esbuild');
const built = await esbuild.build({
  absWorkingDir: tmp,
  entryPoints: { document: 'document.js', 'document-core': 'document-core.js', presentation: 'presentation.js', 'presentation-core': 'presentation-core.js', 'presentation-pdf': 'presentation-pdf.js' },
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2023',
  minify: true,
  legalComments: 'none', // LICENSES.txt has them in full
  chunkNames: 'parts/[hash]',
  assetNames: 'parts/[name]-[hash]',
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file', '.wasm': 'file' },
  outdir: 'out',
  metafile: true,
  write: false,
  plugins: [leaveOut],
  logLevel: 'error',
});
const files = new Map(built.outputFiles.map((f) => [path.relative(path.join(tmp, 'out'), f.path), Buffer.from(f.contents)]));

const used = new Set();
for (const o of Object.values(built.metafile.outputs))
  for (const [i, { bytesInOutput }] of Object.entries(o.inputs)) {
    const m = (bytesInOutput || !/\.m?[jt]s$/.test(i)) && !i.startsWith('left-out:') && i.match(/(?:^|:)node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (m) used.add(m[1]);
  }
const inside = new Set();
for (const o of Object.values(built.metafile.outputs))
  for (const [i, { bytesInOutput }] of Object.entries(o.inputs)) {
    const f = path.join(tmp, i);
    if (!bytesInOutput || /^[a-z-]+:/.test(i) || !fs.existsSync(f) || !/\.m?js$/.test(f)) continue; // stand-ins hold none of it
    for (const [, name] of fs.readFileSync(f, 'utf8').matchAll(/^\/\/ .*node_modules\/\.bun\/([^/]+)\//gm)) inside.add(name);
  }
if ([...inside, ...used].some((n) => n.startsWith('mtx-decompressor'))) (console.error('mtx-decompressor (MPL-2.0) is in the files: leave it out, or add its notice and source offer'), process.exit(1));
// What was left out as doubtful: none of its marks may be in any file.
// (The suite's SmartArt engine, which is in, names the layouts by their ids, 'urn:diagrams.loki3.com/…' among them, and
// writes its own simple style and colour parts; those ids are not a mark here. REPORT.md lists them for the owner.)
const marks = ['Ion Boardroom', 'H4sIAAAAAAACCt1ZXXPaOhD9', '<dgm:colorsDef xmlns:dgm'];
for (const o of Object.values(built.metafile.outputs))
  for (const [i, { bytesInOutput }] of Object.entries(o.inputs))
    if (bytesInOutput && !/^[a-z-]+:/.test(i) && DOUBT.some((d) => d.test(i))) (console.error(`${i} is in the files although it is left out`), process.exit(1));
for (const [n, b] of files) for (const m of marks) if (b.includes(m)) (console.error(`${n} has “${m}” in it: a part that was left out came back`), process.exit(1));
const texts = [];
const packages = {};
for (const p of [...used].sort()) {
  const j = JSON.parse(fs.readFileSync(mod(`${p}/package.json`), 'utf8'));
  packages[p] = { version: j.version, license: j.license, integrity: lock[`node_modules/${p}`].integrity };
  const own = fs.readdirSync(mod(p)).filter((f) => /^(licen[cs]e|notice|copying|third[-_]party)/i.test(f)).sort();
  texts.push(`==== ${p} ${j.version} (${j.license})\n\n${p === 'jszip' ? 'Kriya uses JSZip under the MIT licence. The GPL text below is JSZip’s other offer and is not used.\n\n' : p === 'dompurify' ? 'Kriya uses DOMPurify under the Apache License 2.0. The MPL-2.0 is its other offer and is not used.\n\n' : ''}${own.length ? own.map((f) => `---- ${f}\n\n${fs.readFileSync(path.join(mod(p), f), 'utf8').trim()}`).join('\n\n') : `The package has no licence file of its own. Its package.json says: ${j.license}. ${j.repository?.url ?? j.homepage ?? ''}`}`);
}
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
  if (!/^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|\(MIT AND Zlib\)|\(MIT OR GPL-3\.0-or-later\)|\(MPL-2\.0 OR Apache-2\.0\))$/.test(license)) (console.error(`${p}: ${license} has to be looked at first`), process.exit(1));
texts.unshift(`About the suite's own list of other people's work further down: it names everything the whole suite uses. Of that list, only what has its own entry here is in these files. In particular mtx-decompressor (MPL-2.0, https://github.com/ChristopherVR/pptx-viewer) is not in them, in no form; the build stops if it were. Fonts packed inside Word and PowerPoint files are therefore not drawn.`);
files.set('LICENSES.txt', Buffer.from(`Licences and notices of everything in this folder's files. Fonts used by the apps are in ../ooxml-sheet/fonts/ with their own LICENSES.txt.\nBuilt by scripts/build-office-vendor.mjs.\n\n${texts.join('\n\n\n')}\n`));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
files.set('VERSIONS.json', Buffer.from(JSON.stringify({
  packages,
  builtIntoTheSuite: [...inside].sort(),
  esbuild: esbuild.version,
  leftOut: [...dropped].sort(),
  sha256: Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, b]) => [n, sha(b)])),
}, null, 2) + '\n'));

if (check) {
  const bad = [...files].filter(([n, b]) => !fs.existsSync(path.join(OUT, n)) || !fs.readFileSync(path.join(OUT, n)).equals(b)).map(([n]) => n);
  if (bad.length) (console.error(`not the same as in the repository: ${bad.slice(0, 10).join(', ')} (${bad.length})`), process.exit(1));
  console.log(`web/vendor/ooxml-office: the same ${files.size} files again`);
  process.exit(0);
}
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (!KEEP.has(f)) fs.rmSync(path.join(OUT, f), { recursive: true });
for (const [n, b] of files) {
  fs.mkdirSync(path.dirname(path.join(OUT, n)), { recursive: true });
  fs.writeFileSync(path.join(OUT, n), b);
}
console.log(`web/vendor/ooxml-office: ${files.size} files, ${(built.outputFiles.reduce((s, f) => s + f.contents.length, 0) / 1e6).toFixed(1)} MB; ${used.size} packages; ${dropped.size} parts left out`);
