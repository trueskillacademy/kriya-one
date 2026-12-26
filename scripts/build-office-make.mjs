#!/usr/bin/env node
// Rebuild web/vendor/ooxml-make/: the packages Kriya uses to make NEW PowerPoint and Word files, the same ones as
// Claude's Office skills: pptxgenjs (MIT) and docx (MIT), each bundled with what it needs into one ES module for Node
// (Kriya's scripts import them from there; nothing is installed on the person's computer). Pinned in
// scripts/office-make-vendor/package*.json. Only the licences listed below may come in.
//   node scripts/build-office-make.mjs            needs network for npm the first time
//   node scripts/build-office-make.mjs --check    builds and compares with what is in the repository, writes nothing
//   --from <folder>                                a folder where `npm ci` of scripts/office-make-vendor/ was already done
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(REPO, 'scripts', 'office-make-vendor');
const OUT = path.join(REPO, 'web', 'vendor', 'ooxml-make');
const check = process.argv.includes('--check');
const from = process.argv.includes('--from') ? path.resolve(process.argv[process.argv.indexOf('--from') + 1]) : null;
const KEEP = new Set(['README.md']);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-make-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
if (from) fs.cpSync(path.join(from, 'node_modules'), path.join(tmp, 'node_modules'), { recursive: true });
for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(SRC, f), path.join(tmp, f));
if (!from) execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: tmp, stdio: 'inherit' });
const mod = (p) => path.join(tmp, 'node_modules', p);
for (const [p, v] of Object.entries(JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).dependencies)) {
  const got = JSON.parse(fs.readFileSync(mod(`${p}/package.json`), 'utf8')).version;
  if (got !== v) throw new Error(`${p}: ${got} is installed, ${v} is wanted`);
}

const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', '(MIT AND Zlib)', '(MIT OR GPL-3.0-or-later)']);
const CHOSEN = { jszip: 'Kriya uses JSZip under the MIT licence' };
const ENTRIES = { 'pptxgenjs.mjs': 'export { default } from "pptxgenjs";', 'docx.mjs': 'export * from "docx";' };

const esbuild = createRequire(path.join(tmp, 'package.json'))('esbuild');
const build = path.join(tmp, 'out');
const used = new Map(); // package folder → { name, version, license }
for (const [file, code] of Object.entries(ENTRIES)) {
  const r = await esbuild.build({
    stdin: { contents: code, resolveDir: tmp, loader: 'js' }, absWorkingDir: tmp,
    bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: path.join(build, file), metafile: true, legalComments: 'none', minify: false,
    banner: { js: `// ${file}: built by scripts/build-office-make.mjs; licences in LICENSES.txt\nimport { createRequire as __kriyaRequire } from 'node:module';\nconst require = __kriyaRequire(import.meta.url);` },
    logLevel: 'error',
  });
  for (const input of Object.keys(r.metafile.inputs)) {
    const m = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (!m) continue;
    const dir = path.join(tmp, m[1].replace(/^.*?node_modules/, 'node_modules'));
    if (used.has(dir)) continue;
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    used.set(dir, { name: pj.name, version: pj.version, license: typeof pj.license === 'string' ? pj.license : JSON.stringify(pj.license) });
  }
}
// docx's own file already has these inside it (its build bundles them): they count as used.
const INSIDE = { docx: ['fflate', 'nanoid'] };
for (const [, p] of [...used]) for (const n of INSIDE[p.name] ?? []) {
  const dir = mod(n);
  const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  used.set(dir, { name: pj.name, version: pj.version, license: pj.license, inside: p.name });
}
const pkgs = [...used.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
let licences = 'Packages inside the files of this folder, with their licence texts.\n';
for (const [dir, p] of pkgs) {
  if (!ALLOWED.has(p.license)) throw new Error(`${p.name} ${p.version}: licence ${p.license} is not on the list`);
  const lic = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  const text = lic ? fs.readFileSync(path.join(dir, lic), 'utf8').trim() : `${p.license} (the package has no licence file; its package.json names this licence)`;
  licences += `\n==== ${p.name} ${p.version} (${p.license})${p.inside ? ` · inside ${p.inside}'s own file` : ''}${CHOSEN[p.name] ? ` · ${CHOSEN[p.name]}` : ''}\n${text}\n`;
}
fs.writeFileSync(path.join(build, 'LICENSES.txt'), licences);
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(build, f))).digest('hex');
fs.writeFileSync(path.join(build, 'VERSIONS.json'), `${JSON.stringify({
  built: 'scripts/build-office-make.mjs from scripts/office-make-vendor/package-lock.json',
  packages: pkgs.map(([, p]) => p),
  files: Object.fromEntries(Object.keys(ENTRIES).concat('LICENSES.txt').map((f) => [f, sha(f)])),
}, null, 1)}\n`);

const listOf = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => !KEEP.has(f)).sort() : []);
if (check) {
  const want = listOf(build);
  const have = listOf(OUT);
  const differ = want.filter((f) => !have.includes(f) || !fs.readFileSync(path.join(build, f)).equals(fs.readFileSync(path.join(OUT, f)))).concat(have.filter((f) => !want.includes(f)));
  if (differ.length) {
    console.error(`web/vendor/ooxml-make differs from a fresh build: ${differ.join(', ')}`);
    process.exit(1);
  }
  console.log(`web/vendor/ooxml-make: the same ${want.length} files again`);
} else {
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of listOf(OUT)) fs.rmSync(path.join(OUT, f));
  for (const f of listOf(build)) fs.copyFileSync(path.join(build, f), path.join(OUT, f));
  console.log(`web/vendor/ooxml-make: ${listOf(OUT).join(', ')}; ${pkgs.map(([, p]) => `${p.name} ${p.version}`).join(', ')}`);
}
