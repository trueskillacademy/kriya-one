#!/usr/bin/env node
// NAT-SEC2 / NAT-TEST1 · release-no-test-hooks: a release artefact carries no Kriya One Lab files, no lab flavour
// markers, no test hook outside the known, env-gated list, and its Electron fuses are in the release state
// (REPORT nat-sim-vs-real-gaps §6.1, C8, C10). The mirror check (--expect lab) fails a lab artefact that lacks its
// lab-flavor.json or the lab fuses, so the release check is never run on the wrong file by mistake.
//
//   node scripts/release-no-test-hooks.mjs <artefact>...               release artefacts (the default)
//   node scripts/release-no-test-hooks.mjs --expect lab <artefact>...  lab artefacts
//   node scripts/release-no-test-hooks.mjs --source                    the repo's shipped folders (npm run lint)
//   options: --allow-no-electron (a --no-electron test build), --json
//
// An artefact is a folder (Kriya One.app, a Windows stage or install folder, a Linux app root), a .tar.gz/.tgz,
// a .zip, a Linux .deb or .AppImage (NAT-LNX2), a .dmg (macOS: hdiutil attach -readonly -nobrowse) or a setup .exe (innounp when it is on PATH; else the
// receipt <exe>.no-test-hooks.json the Windows packager writes after checking its stage, matched by SHA-256).
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLAVOR_FUSES, fuseProblems, inspect as inspectFuses, readWires, SENTINEL, writeWires } from './electron-fuses.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_BUNDLE_ID = 'in.getkriya.one';
const LAB_BUNDLE_ID = 'in.getkriya.one.lab';

/** Strings that mark lab or test code. A shipped Kriya file may hold one only when ALLOW lists that file for it. */
export const MARKERS = [
  { id: 'lab-env', re: /KRIYA_LAB_[A-Z0-9_]*/, what: 'a Kriya One Lab env var' },
  { id: 'lab-path', re: /\blab[/\\](?:sidecar|hooks\.mjs|control)\b/, what: 'a path into the lab folder' },
  { id: 'lab-id', re: /in\.getkriya\.one\.lab\b|Kriya One Lab|KriyaOneLab/, what: 'the Kriya One Lab name or app id' },
  { id: 'cdp', re: /remote-debugging-port/, what: 'the Chromium DevTools switch' },
  { id: 'qa-hook', re: /\b(?:KRIYA_QA_[A-Z_]+|UPA_STUB_[A-Z_]+)/, what: 'an env-gated QA hook' },
];

/**
 * The known places (paths as in the repo; the shell's files are desktop/<f>) and the markers each may hold. The
 * QA hooks are env-gated and documented (C10); listing them means a new one can't slip in unnoticed.
 */
export const ALLOW = {
  'desktop/flavor.mjs': ['lab-id', 'cdp'], // the release refuses the switch; the lab profile's defaults
  'desktop/main.mjs': ['qa-hook'], // osSpy (NAT-QA2)
  'desktop/lib.mjs': ['qa-hook'], // osSpy* (NAT-QA2)
  'server/osspy.ts': ['qa-hook'],
  'server/one.ts': ['qa-hook'],
  'server/main.ts': ['qa-hook'], // UPA_STUB_MASTER
  'server/stubmaster.ts': ['qa-hook'],
  'scripts/native-e2e-harness.mjs': ['qa-hook'],
  'scripts/help-screenshots.mjs': ['qa-hook'],
  'scripts/qa-walkthrough/run.mjs': ['qa-hook'],
  'scripts/qa-walkthrough/README.md': ['qa-hook'],
  'scripts/arch-map/content.mjs': ['qa-hook', 'lab-id', 'cdp'], // describes the files above
  // the build tooling itself (the Windows setup ships scripts\ and deploy\one\ whole)
  'scripts/electron-fuses.mjs': ['lab-id', 'cdp'],
  'scripts/release-no-test-hooks.mjs': ['lab-env', 'lab-path', 'lab-id', 'cdp', 'qa-hook'],
  'scripts/package-macos-native.sh': ['lab-env', 'lab-path', 'lab-id', 'cdp'],
  'scripts/package-windows-native.ps1': ['lab-env', 'lab-path', 'lab-id'],
  'scripts/windows-lab-iss.mjs': ['lab-id'],
  'deploy/one/windows/kriya-one-native.iss': ['lab-id'],
};

/** Folders and files that are lab-only: never in a release. */
const LAB_FILE = 'lab-flavor.json';
const TEXT_EXT = new Set(['.ts', '.mjs', '.js', '.cjs', '.json', '.sh', '.ps1', '.psm1', '.cmd', '.bat', '.vbs', '.html', '.plist', '.md', '.iss', '.txt', '']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.cache']);

const posix = (p) => p.split(path.sep).join('/');
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Every file under `dir` (no node_modules), as [absolute, relative posix]. */
function walk(dir, rel = '', out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(abs, r, out);
    } else if (e.isFile() || e.isSymbolicLink()) out.push([abs, r]);
  }
  return out;
}

/**
 * The Kriya parts of an unpacked artefact: [{ kind, root, shellDir, appRoot, plist, owned: [[dir, repoPrefix]], extra }]
 * kind: 'mac-app' | 'win' | 'app-root'. Folders that hold a bundle (an extracted tar, a dmg) are searched 3 deep.
 */
export function findBundles(root, depth = 0) {
  const mac = path.join(root, 'Contents', 'Info.plist');
  if (isFile(mac)) {
    const res = path.join(root, 'Contents', 'Resources');
    return [{ kind: 'mac-app', root, shellDir: path.join(res, 'app'), appRoot: path.join(res, 'kriya'), plist: mac, launcher: path.join(res, 'kriya-launcher') }];
  }
  if (isFile(path.join(root, 'resources', 'kriya', 'server', 'main.ts'))) {
    // a Linux Electron layout (test/real-env/lib/build-linux.mjs): the electron executable + resources/app (shell) + resources/kriya (app)
    return [{ kind: 'linux', root, shellDir: path.join(root, 'resources', 'app'), appRoot: path.join(root, 'resources', 'kriya'), shellExeDir: root }];
  }
  if (isFile(path.join(root, 'app', 'server', 'main.ts')) && isDir(path.join(root, 'shell'))) {
    return [{ kind: 'win', root, shellDir: path.join(root, 'shell', 'resources', 'app'), appRoot: path.join(root, 'app'), shellExeDir: path.join(root, 'shell') }];
  }
  if (isFile(path.join(root, 'server', 'main.ts'))) {
    return [{ kind: 'app-root', root, shellDir: isDir(path.join(root, 'desktop')) ? path.join(root, 'desktop') : '', appRoot: root }];
  }
  if (depth >= 3 || !isDir(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name))
    .flatMap((e) => findBundles(path.join(root, e.name), depth + 1));
}

/** Marker hits in one text file's content that ALLOW does not cover for `repoPath`. */
export function markerHits(text, repoPath) {
  const allowed = ALLOW[repoPath] || [];
  return MARKERS.filter((m) => !allowed.includes(m.id) && m.re.test(text)).map((m) => ({ marker: m.id, what: m.what, match: text.match(m.re)[0] }));
}

function scanText(files, problems) {
  for (const [abs, repoPath] of files) {
    if (!TEXT_EXT.has(path.extname(abs).toLowerCase())) continue;
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
    const text = fs.readFileSync(abs, 'utf8');
    for (const h of markerHits(text, repoPath)) problems.push(`${repoPath}: ${h.what} ("${h.match}") in a file not on the allowlist (scripts/release-no-test-hooks.mjs ALLOW)`);
  }
}

const plistString = (xml, key) => (xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`)) ?? [])[1] ?? null;

/** Checks one bundle for `expect` ('release' | 'lab'): { problems, notes, fuses }. */
export function checkBundle(b, { expect = 'release', allowNoElectron = false } = {}) {
  const problems = [];
  const notes = [];
  // 1. lab files
  const shellFiles = b.shellDir ? walk(b.shellDir).map(([abs, rel]) => [abs, `desktop/${rel}`]) : [];
  const appFiles = b.kind === 'app-root' ? walk(b.appRoot).filter(([, rel]) => !rel.startsWith('desktop/')) : walk(b.appRoot);
  const labFlavor = b.shellDir ? path.join(b.shellDir, LAB_FILE) : '';
  const all = [...shellFiles, ...appFiles];
  const labOnly = all.filter(([, rel]) => /(^|\/)lab-flavor\.json$/.test(rel) || /^lab\//.test(rel) || /^desktop\/lab\//.test(rel) || /^test\//.test(rel) || /(^|\/)real-env\//.test(rel));
  if (expect === 'release') {
    for (const [, rel] of labOnly) problems.push(`${rel}: a lab / test file in a release artefact`);
    // 2. markers in Kriya's own files (the shell, the app minus node_modules, the launcher, Info.plist)
    const own = [...shellFiles, ...appFiles];
    if (b.launcher && isFile(b.launcher)) own.push([b.launcher, 'scripts/package-macos-native.sh#kriya-launcher']);
    if (b.plist) own.push([b.plist, 'Contents/Info.plist']);
    scanText(own, problems);
  } else {
    if (!isFile(labFlavor)) problems.push(`${LAB_FILE} is missing next to the shell: not a Kriya One Lab build`);
    else {
      const j = JSON.parse(fs.readFileSync(labFlavor, 'utf8'));
      if (j.flavor !== 'lab') problems.push(`${LAB_FILE}: flavor is ${JSON.stringify(j.flavor)}, not "lab"`);
      if (j.instance === 'assistant' || j.port === 8810 || j.dataDirName === 'Kriya') problems.push(`${LAB_FILE}: the lab must not share the release instance, port or data folder`);
      notes.push(`lab profile: ${JSON.stringify({ instance: j.instance, dataDirName: j.dataDirName, port: j.port, commit: j.commit })}`);
    }
    if (!isFile(path.join(b.appRoot, 'lab', 'sidecar', 'server.mjs'))) problems.push('lab/sidecar/server.mjs is missing from the app');
  }
  // 3. bundle id / names
  if (b.plist) {
    const xml = fs.readFileSync(b.plist, 'utf8');
    const id = plistString(xml, 'CFBundleIdentifier');
    const want = expect === 'release' ? RELEASE_BUNDLE_ID : LAB_BUNDLE_ID;
    if (id !== want) problems.push(`Info.plist CFBundleIdentifier is ${id}, ${expect} needs ${want}`);
    notes.push(`bundle id ${id}`);
  }
  if (b.kind === 'win' || b.kind === 'linux') {
    const re = b.kind === 'win' ? /^KriyaOne(Lab)?\.exe$/i : /^kriya-one(-lab)?$/;
    const exes = fs.readdirSync(b.shellExeDir).filter((f) => re.test(f));
    const want = b.kind === 'win' ? (expect === 'release' ? 'KriyaOne.exe' : 'KriyaOneLab.exe') : expect === 'release' ? 'kriya-one' : 'kriya-one-lab';
    if (exes.length && !exes.includes(want)) problems.push(`${exes.join(', ')}: the ${expect} shell is ${want}`);
  }
  // 4. Electron fuses
  const fuses = inspectFuses(b.root, expect);
  if (!fuses.length) {
    if (allowNoElectron) notes.push('no Electron binary (a --no-electron build): fuses not checked');
    else problems.push('no Electron binary found: the fuses could not be read (pass --allow-no-electron for a --no-electron test build)');
  }
  for (const f of fuses) {
    for (const p of f.problems) problems.push(`${path.relative(b.root, f.file) || path.basename(f.file)}: fuse ${p}`);
    notes.push(`fuses ${path.relative(b.root, f.file) || path.basename(f.file)}: ${f.wires.map((w) => Object.entries(w.fuses).map(([k, v]) => `${k}=${v}`).join(',')).join(' | ')}`);
  }
  return { kind: b.kind, root: b.root, problems, notes, fuses: fuses.map((f) => ({ file: f.file, wires: f.wires.map((w) => w.fuses) })) };
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const have = (bin) => spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8' }).status === 0;

/** Unpacks `artefact` (when it is an archive) and returns { dir, cleanup, note } or { receipt } for a checked setup .exe. */
export function unpack(artefact, expect) {
  const st = fs.statSync(artefact);
  if (st.isDirectory()) return { dir: artefact, cleanup: () => {} };
  const lower = artefact.toLowerCase();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-no-test-hooks-'));
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  const ok = (r, what) => {
    if (r.status !== 0) {
      cleanup();
      throw new Error(`${what} failed: ${(r.stderr || r.stdout || '').trim().slice(-400)}`);
    }
  };
  if (/\.(tar\.gz|tgz)$/.test(lower)) {
    ok(spawnSync('tar', ['-xzf', artefact, '-C', tmp], { encoding: 'utf8' }), `tar -xzf ${artefact}`);
    return { dir: tmp, cleanup };
  }
  if (lower.endsWith('.zip')) {
    ok(spawnSync('unzip', ['-q', artefact, '-d', tmp], { encoding: 'utf8' }), `unzip ${artefact}`);
    return { dir: tmp, cleanup };
  }
  if (lower.endsWith('.dmg')) {
    if (process.platform !== 'darwin') {
      cleanup();
      throw new Error(`${artefact}: a .dmg is checked on macOS (hdiutil); check the .app.tar.gz or the .app built with it instead`);
    }
    const mnt = path.join(tmp, 'mnt');
    fs.mkdirSync(mnt);
    ok(spawnSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mnt, artefact], { encoding: 'utf8' }), `hdiutil attach ${artefact}`);
    return { dir: mnt, cleanup: () => (spawnSync('hdiutil', ['detach', mnt, '-force']), cleanup()) };
  }
  if (lower.endsWith('.exe')) {
    if (have('innounp')) {
      ok(spawnSync('innounp', ['-x', '-q', `-d${tmp}`, artefact], { encoding: 'utf8' }), `innounp ${artefact}`);
      // innounp writes {app}\...: make it look like an install folder
      const app = path.join(tmp, '{app}');
      return { dir: isDir(app) ? app : tmp, cleanup };
    }
    cleanup();
    const receipt = `${artefact}.no-test-hooks.json`;
    if (!isFile(receipt)) throw new Error(`${artefact}: no innounp on PATH and no ${path.basename(receipt)} receipt from the packager's stage check`);
    const r = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    if (r.sha256 !== sha256(artefact)) throw new Error(`${receipt}: written for another build (SHA-256 differs)`);
    if (r.expect !== expect || r.ok !== true) throw new Error(`${receipt}: the packager's check was ${r.expect} ok=${r.ok}, not ${expect} ok`);
    return { receipt: r };
  }
  // NAT-LNX2: the Linux desktop app. A .deb's files (dpkg-deb -x; its app is opt/kriya-one); an AppImage's squashfs,
  // read at the end of its ELF runtime (unsquashfs -o: nothing is run, so an arm64 AppImage is checked on x86-64 too).
  if (lower.endsWith('.deb')) {
    ok(spawnSync('dpkg-deb', ['-x', artefact, tmp], { encoding: 'utf8' }), `dpkg-deb -x ${artefact}`);
    return { dir: tmp, cleanup };
  }
  if (lower.endsWith('.appimage')) {
    const dir = path.join(tmp, 'AppDir');
    ok(spawnSync('unsquashfs', ['-q', '-n', '-d', dir, '-o', String(appImageOffset(artefact)), artefact], { encoding: 'utf8' }), `unsquashfs ${artefact}`);
    return { dir, cleanup };
  }
  cleanup();
  throw new Error(`${artefact}: not a folder, .tar.gz, .zip, .dmg, .exe, .deb or .AppImage`);
}

/** Where an AppImage's squashfs starts: the end of its ELF runtime (section headers last: e_shoff + e_shnum × e_shentsize). */
export function appImageOffset(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const h = Buffer.alloc(64);
    fs.readSync(fd, h, 0, 64, 0);
    if (h.readUInt32BE(0) !== 0x7f454c46) throw new Error(`${file}: not an AppImage (no ELF runtime)`);
    const is64 = h[4] === 2;
    const le = h[5] === 1;
    const u16 = (o) => (le ? h.readUInt16LE(o) : h.readUInt16BE(o));
    const u32 = (o) => (le ? h.readUInt32LE(o) : h.readUInt32BE(o));
    const shoff = is64 ? Number(le ? h.readBigUInt64LE(0x28) : h.readBigUInt64BE(0x28)) : u32(0x20);
    const [shentsize, shnum] = is64 ? [u16(0x3a), u16(0x3c)] : [u16(0x2e), u16(0x30)];
    const off = shoff + shentsize * shnum;
    const magic = Buffer.alloc(4);
    fs.readSync(fd, magic, 0, 4, off);
    if (magic.toString('latin1') !== 'hsqs') throw new Error(`${file}: no squashfs after the AppImage runtime (offset ${off})`);
    return off;
  } finally {
    fs.closeSync(fd);
  }
}

/** Checks each artefact; returns [{ artefact, ok, bundles: [...], error }]. */
export function checkArtefacts(artefacts, { expect = 'release', allowNoElectron = false } = {}) {
  return artefacts.map((artefact) => {
    let u;
    try {
      u = unpack(artefact, expect);
    } catch (e) {
      return { artefact, ok: false, bundles: [], error: e.message };
    }
    if (u.receipt) return { artefact, ok: true, bundles: [{ kind: 'win-setup', problems: [], notes: [`checked on its stage at build time (${u.receipt.at})`], fuses: u.receipt.fuses ?? [] }] };
    try {
      const bundles = findBundles(u.dir).map((b) => checkBundle(b, { expect, allowNoElectron }));
      if (!bundles.length) return { artefact, ok: false, bundles, error: 'no Kriya One bundle found inside' };
      return { artefact, ok: bundles.every((b) => !b.problems.length), bundles };
    } finally {
      u.cleanup();
    }
  });
}

/** The shipped folders of the repo itself (lint): markers outside the allowlist, plus the fuse codec on a sample wire. */
export function checkSource(repo = REPO) {
  const problems = [];
  const dirs = ['server', 'web', 'bin', 'tools', 'brands', 'templates', 'scripts', 'deploy', 'desktop'];
  const files = dirs.flatMap((d) => walk(path.join(repo, d), d));
  for (const [, rel] of files) if (/(^|\/)lab-flavor\.json$/.test(rel)) problems.push(`${rel}: a lab flavour file in a shipped folder`);
  scanText(files, problems);
  for (const p of Object.keys(ALLOW)) if (!fs.existsSync(path.join(repo, p))) problems.push(`ALLOW lists ${p}, which does not exist: drop it`);
  // the codec: a sample Electron 45 wire (101100011) → release → read back
  const sample = Buffer.concat([Buffer.from('xx'), SENTINEL, Buffer.from([1, 9]), Buffer.from('101100011'), Buffer.from('yy')]);
  writeWires(sample, FLAVOR_FUSES.release);
  const back = readWires(sample)[0]?.fuses;
  const bad = back ? fuseProblems(back, 'release') : ['no wire'];
  if (bad.length || back.EnableCookieEncryption !== 0 || back.GrantFileProtocolExtraPrivileges !== 1) problems.push(`electron-fuses codec self-test failed: ${bad.join('; ')}`);
  return { ok: !problems.length, problems, files: files.length };
}

function main(argv) {
  let expect = 'release';
  let allowNoElectron = false;
  let json = false;
  let source = false;
  const arts = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--expect') expect = argv[++i];
    else if (a.startsWith('--expect=')) expect = a.slice(9);
    else if (a === '--allow-no-electron') allowNoElectron = true;
    else if (a === '--json') json = true;
    else if (a === '--source') source = true;
    else arts.push(a);
  }
  if (!['release', 'lab'].includes(expect) || (!source && !arts.length)) {
    console.error('usage: node scripts/release-no-test-hooks.mjs [--expect release|lab] [--allow-no-electron] [--json] <artefact>... | --source');
    return 2;
  }
  if (source) {
    const r = checkSource();
    if (json) console.log(JSON.stringify(r, null, 2));
    for (const p of r.problems) console.error(`release-no-test-hooks: ${p}`);
    if (!json && r.ok) console.log(`release-no-test-hooks: source ok (${r.files} shipped files, ${Object.keys(ALLOW).length} allowlisted hook files)`);
    return r.ok ? 0 : 1;
  }
  const results = checkArtefacts(arts, { expect, allowNoElectron });
  if (json) console.log(JSON.stringify(results, null, 2));
  else {
    for (const r of results) {
      console.log(`${r.ok ? 'PASS' : 'FAIL'} ${expect} ${r.artefact}${r.error ? `: ${r.error}` : ''}`);
      for (const b of r.bundles) {
        for (const n of b.notes) console.log(`  ${b.kind}: ${n}`);
        for (const p of b.problems) console.log(`  ${b.kind}: FAIL ${p}`);
      }
    }
  }
  return results.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
