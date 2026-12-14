#!/usr/bin/env node
// A Kriya One release (semantic versioning; the version lives in VERSION). Nothing is pushed or published here:
// docs/RELEASING.md has the whole procedure, and the publish steps it prints need the maintainers' approval.
// Kriya One is native-only (Workstream 4, U6): a release is native artifacts, never an image.
//   npm run release -- --bump patch|minor|major|X.Y.Z[-rc.N]
//       sets VERSION, package.json, package-lock.json, npm/*/package.json, the README's version badge and the /healthz
//       literals of test/agent.test.ts and test/server.test.ts; turns CHANGELOG.md's "## Unreleased" into the release's section
//       (a pre-release keeps "## Unreleased"). Commit that, then:
//   npm run release [-- --dry-run] [--mac] [--git-tag] [--sbom] [--no-install-check]
//       checks (versions agree, the CHANGELOG section, a clean tree, release-identity.json is applied everywhere, the
//       architecture map, the release notes, no placeholder pins, the formal proofs: scripts/verify-models.mjs), builds Kriya Host's portal files
//       (scripts/portal-stage.mjs → dist/portal/) and the architecture map of this version (scripts/arch-map.mjs →
//       dist/architecture/), and assembles the GitHub Release's assets in dist/release/:
//         - the installers and native launchers: install.sh, install.ps1, install-app.sh, install-app.ps1, kriya-native.sh,
//           kriya-native.ps1;
//         - the app (kriya-one-<version>-source.tar.gz: git archive of the tag, scripts/release-source.mjs): what the
//           launchers install and Kriya Native's self-updater downloads, checks (SHA-256) and swaps in;
//         - the native bundles built for this release when they are there: dist/macos-native/ (the .app tarball and
//           .dmg: scripts/package-macos-native.sh, --mac builds it here), dist/windows-native/ (the setup .exe:
//           scripts/package-windows-native.ps1, .github/workflows/build-windows-native.yml) and dist/linux-native/
//           (the Linux desktop app, NAT-LNX2: Kriya-One-<v>-linux-<arch>.AppImage + kriya-one_<v>_<arch>.deb,
//           scripts/package-linux-native.sh on an arm64 and an x86-64 Linux machine, the second one's files copied in);
//         - latest.json: the native release manifest (server/oneversion.ts DEFAULT_NATIVE_MANIFEST_URL): the version,
//           the notes, and per platform (darwin-arm64, darwin-x64, linux-arm64, linux-x64, win32-x64) the app's URL,
//           SHA-256 and size;
//         - CHANGELOG.md and SHA256SUMS;
//       then NAT-PKG1 (scripts/package-check.mjs): the folder against scripts/package-manifest.json, and the app installed
//       from it with the public one-liner (a throwaway instance on its own port) serving every route of the manifest
//       (--no-install-check skips that install, offline only).
//       --git-tag adds the annotated tag v<version> here first (not pushed). --sbom (optional; needs syft) adds the
//       source SBOMs (scripts/sbom.sh) to dist/release/ and SHA256SUMS (docs/SECURITY-SUPPLY-CHAIN.md). --dry-run
//       prints every step and changes nothing.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { sourceArchive } from './release-source.mjs';

const REPO = process.env.KRIYA_RELEASE_REPO ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;
const { values: o } = parseArgs({
  options: {
    bump: { type: 'string' },
    mac: { type: 'boolean', default: false },
    'git-tag': { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    sbom: { type: 'boolean', default: false },
    'no-install-check': { type: 'boolean', default: false },
  },
});
const dry = o['dry-run'];
const file = (f) => path.join(REPO, f);
const read = (f) => fs.readFileSync(file(f), 'utf8');
const die = (msg) => {
  console.error(`release: ${msg}`);
  process.exit(1);
};
const git = (...args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' });
const run = (cmd, args, opts = {}) => {
  console.log(`+ ${dry ? '(dry run) ' : ''}${[cmd, ...args].join(' ')}`);
  if (dry) return;
  const r = spawnSync(cmd, args, { cwd: REPO, stdio: 'inherit', ...opts });
  if (r.status !== 0) die(`${cmd} failed (${r.status ?? r.signal})`);
};

export function bumped(current, how) {
  if (SEMVER.test(how)) return how;
  const m = current.match(SEMVER);
  if (!m) throw new Error(`VERSION isn't a semantic version: ${current}`);
  const [maj, min, pat] = m.slice(1, 4).map(Number);
  if (how === 'major') return `${maj + 1}.0.0`;
  if (how === 'minor') return `${maj}.${min + 1}.0`;
  if (how === 'patch') return m[4] ? `${maj}.${min}.${pat}` : `${maj}.${min}.${pat + 1}`;
  throw new Error(`--bump: patch, minor, major or a version like 1.2.3 (not ${how})`);
}

const version = read('VERSION').trim();
if (!SEMVER.test(version)) die(`VERSION isn't a semantic version: ${version}`);
const HEALTHZ = ['test/agent.test.ts', 'test/server.test.ts'];
const healthzRe = (v) => new RegExp(`(version: ')${v.replace(/\./g, '\\.')}(')`, 'g');

// ---------------------------------------------------------------- --bump
if (o.bump) {
  let next;
  try {
    next = bumped(version, o.bump);
  } catch (e) {
    die(e.message);
  }
  const log = read('CHANGELOG.md');
  if (!/^## Unreleased$/m.test(log)) die('CHANGELOG.md has no "## Unreleased" section to release');
  const files = ['VERSION', 'package.json', 'package-lock.json', ...fs.readdirSync(file('npm')).map((d) => `npm/${d}/package.json`).filter((f) => fs.existsSync(file(f))), ...HEALTHZ, 'README.md', ...(next.includes('-') ? [] : ['CHANGELOG.md'])];
  if (dry) {
    console.log(`(dry run) ${version} → ${next}: ${files.join(', ')}`);
    process.exit(0);
  }
  fs.writeFileSync(file('VERSION'), `${next}\n`);
  for (const f of files.filter((f) => f.endsWith('package.json') || f === 'package-lock.json')) {
    const j = JSON.parse(read(f));
    j.version = next;
    if (j.packages?.['']) j.packages[''].version = next;
    fs.writeFileSync(file(f), JSON.stringify(j, null, 2) + '\n');
  }
  for (const f of HEALTHZ) {
    const s = read(f);
    if (!healthzRe(version).test(s)) die(`${f} has no healthz literal version: '${version}'`);
    fs.writeFileSync(file(f), s.replace(healthzRe(version), `$1${next}$2`));
  }
  const readme = read('README.md').replace(/version-[0-9A-Za-z.-]+?-informational/, `version-${next.replace(/-/g, '--')}-informational`).replace(/\[!\[Version [^\]]+\]/, `[![Version ${next}]`);
  fs.writeFileSync(file('README.md'), readme);
  if (!next.includes('-')) {
    const today = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(file('CHANGELOG.md'), log.replace(/^## Unreleased$/m, `## Unreleased\n\n## ${next} (${today})`));
  }
  console.log(`${version} → ${next}: ${files.join(', ')}. Commit ("Kriya One ${next}"), then: npm run release`);
  process.exit(0);
}

// ---------------------------------------------------------------- checks
const pkg = JSON.parse(read('package.json'));
if (pkg.version !== version) die(`package.json says ${pkg.version}, VERSION says ${version}: npm run release -- --bump ${version}`);
const lock = JSON.parse(read('package-lock.json'));
if (lock.version !== version || lock.packages?.['']?.version !== version) die(`package-lock.json isn't ${version}`);
for (const d of fs.readdirSync(file('npm'))) {
  const f = `npm/${d}/package.json`;
  if (fs.existsSync(file(f)) && JSON.parse(read(f)).version !== version) die(`${f} isn't ${version}`);
}
for (const f of HEALTHZ) if (!healthzRe(version).test(read(f))) die(`${f}'s /healthz literal isn't ${version}`);
const section = version.includes('-') ? /^## Unreleased$/m : new RegExp(`^## ${version.replace(/\./g, '\\.')} `, 'm');
if (!section.test(read('CHANGELOG.md'))) die(`CHANGELOG.md has no section for ${version}`);
const ident = spawnSync('node', [file('scripts/release-identity.mjs'), '--check'], { cwd: REPO, encoding: 'utf8' });
if (ident.status !== 0) die(`release-identity.json isn't applied everywhere:\n${ident.stderr}`);
const id = JSON.parse(read('release-identity.json'));
// The architecture map has words for every server file and tool (the portal's /docs/architecture/ is made from it).
const arch = spawnSync('node', [file('scripts/arch-map.mjs'), '--check'], { cwd: REPO, encoding: 'utf8' });
if (arch.status !== 0) die(`the architecture map is out of date (scripts/arch-map/content.mjs):\n${arch.stderr}`);
// The release notes in plain words (docs/WHATS-NEW.md: the website's /releases/, the README's "What's new", the GitHub
// Release, latest.json's notes): this version's section is written and the README shows it.
if (!version.includes('-')) {
  const notes = spawnSync('node', [file('scripts/release-notes.mjs'), '--check'], { cwd: REPO, encoding: 'utf8' });
  if (notes.status !== 0) die(`the release notes aren't ready (docs/WHATS-NEW.md, docs/RELEASING.md "Release notes"):\n${notes.stderr}`);
}
// No placeholder pins (scripts/release-pins.mjs: e.g. a model's Hugging Face commit SHA not filled in yet). A dry run
// only says so, so the gates can rehearse before the upload.
{
  const pins = spawnSync('node', [file('scripts/release-pins.mjs'), '--check'], { cwd: REPO, encoding: 'utf8' });
  if (pins.status !== 0 && !dry) die(pins.stderr.trim());
  if (pins.status !== 0) console.log(`(dry run) would stop here: ${pins.stderr.trim()}`);
}
// NAT-FV1: the formal proofs (scripts/verify-models.mjs): every gate invariant of specs/*.qnt proved by Apalache and
// every known bug still reproduced, else no release. The proof report goes to dist/proof/proof-report.json (the release
// review deck's "Formal proofs" slide). Skipped, with a note, when Quint / Apalache / Java 17+ aren't on this machine
// (KRIYA_RELEASE_REQUIRE_PROOFS=1 makes them required).
{
  const proofOut = dry ? path.join(os.tmpdir(), `kriya-proof-report-${process.pid}.json`) : file('dist/proof/proof-report.json');
  const proofArgs = [file('scripts/verify-models.mjs'), '--out', proofOut, ...(process.env.KRIYA_RELEASE_REQUIRE_PROOFS === '1' ? ['--require'] : [])];
  console.log(`+ node ${proofArgs.map((a) => path.relative(REPO, a) || a).join(' ')}`);
  const proofs = spawnSync('node', proofArgs, { cwd: REPO, encoding: 'utf8' });
  const said = `${proofs.stdout}${proofs.stderr}`.trim().split('\n').filter((l) => l.startsWith('verify-models:')).pop() ?? '';
  if (proofs.status !== 0) die(`the formal proofs failed (npm run verify:models):\n${`${proofs.stdout}${proofs.stderr}`.trim().split('\n').filter((l) => /^(✗|verify-models:)/.test(l)).join('\n')}`);
  console.log(said || 'verify-models: done');
}
const dirty = git('status', '--porcelain').stdout.trim();
if (dirty && !o['allow-dirty'] && !dry) die(`uncommitted changes (commit them, or --allow-dirty):\n${dirty}`);
const head = git('rev-parse', '--short', 'HEAD').stdout.trim();
console.log(`== Kriya One ${version} (${head}${dirty ? ', with uncommitted changes' : ''}); native release, source ${id.repo}, portal ${id.portal}`);

// ---------------------------------------------------------------- the native bundles, Kriya Host's portal files, the release assets
if (o.mac) run('bash', [file('scripts/package-macos-native.sh'), '--out', file('dist/macos-native'), '--version', version, ...(process.platform === 'darwin' ? [] : ['--no-dmg'])]);
run('node', [file('scripts/portal-stage.mjs'), '--out', file('dist/portal')]);
run('node', [file('scripts/arch-map.mjs'), '--out', file('dist/architecture')]);
// NAT-UPG3: install-app.sh / install-app.ps1 are the desktop app's one-line installers (and what its Update button runs).
const assets = ['install.sh', 'install.ps1', 'install-app.sh', 'install-app.ps1', 'kriya-native.sh', 'kriya-native.ps1'];
/** The native bundles built for this version (dist/macos-native, dist/windows-native, dist/linux-native), when they are there. */
// NAT-MACX64: the Intel Mac app is built on GitHub (.github/workflows/build-native-mac.yml, macos-15-intel, from the
// release tag); its artifact kriya-one-macos-x64-unsigned is unpacked into dist/macos-native-x64/ (gh run download).
const nativeBundles = () =>
  ['dist/macos-native', 'dist/macos-native-x64', 'dist/windows-native', 'dist/linux-native'].flatMap((d) =>
    fs.existsSync(file(d)) ? fs.readdirSync(file(d)).filter((f) => f.includes(version) && /\.(dmg|zip|app\.tar\.gz|exe|AppImage|deb)$/.test(f)).map((f) => `${d}/${f}`) : [],
  );
// NAT-MACX64: the x64 Mac files are the workflow's own: each must match the SHA256SUMS that came with them; a release
// with the Apple silicon app but no Intel one says so (Intel Macs then keep their version: install-app.sh says why).
{
  const x64 = file('dist/macos-native-x64');
  if (fs.existsSync(x64)) {
    const sumsFile = path.join(x64, 'SHA256SUMS');
    if (!fs.existsSync(sumsFile)) die('dist/macos-native-x64/ has no SHA256SUMS (unpack the whole kriya-one-macos-x64-unsigned artifact)');
    const want = new Map(fs.readFileSync(sumsFile, 'utf8').split('\n').map((l) => l.match(/^([0-9a-f]{64}) [ *](.+)$/)).filter(Boolean).map((m) => [m[2].trim(), m[1]]));
    for (const f of fs.readdirSync(x64).filter((n) => /-x64-unsigned\.(dmg|zip|app\.tar\.gz)$/.test(n))) {
      if (!f.includes(version)) die(`dist/macos-native-x64/${f} is not Kriya One ${version}`);
      const got = crypto.createHash('sha256').update(fs.readFileSync(path.join(x64, f))).digest('hex');
      if (want.get(f) !== got) die(`dist/macos-native-x64/${f}: SHA-256 ${got} does not match its SHA256SUMS`);
    }
  }
  const names = nativeBundles().map((b) => path.basename(b));
  if (names.some((n) => /-arm64-unsigned\.(dmg|zip)$/.test(n)) && !names.some((n) => /-x64-unsigned\.(dmg|zip)$/.test(n)))
    console.log('release: note: no Intel Mac app (dist/macos-native-x64/): run .github/workflows/build-native-mac.yml on the tag and unpack its artifact there');
}
// NAT-SEC2: every native bundle of this release is a RELEASE build: no lab / test file or marker, no test hook off
// the allowlist, Electron's RunAsNode / NODE_OPTIONS / --inspect fuses off (scripts/release-no-test-hooks.mjs; a
// setup.exe is vouched for by the packager's receipt, or innounp). The shipped sources are checked in any case.
{
  const bundles = nativeBundles();
  const hooks = spawnSync('node', [file('scripts/release-no-test-hooks.mjs'), ...(bundles.length ? bundles.map(file) : ['--source'])], { cwd: REPO, encoding: 'utf8' });
  if (hooks.status !== 0) die(`release-no-test-hooks failed (a lab or test build, or Electron fuses left on):\n${`${hooks.stdout}${hooks.stderr}`.trim()}`);
  console.log(hooks.stdout.trim().split('\n').pop());
}
// The tag first (--git-tag), so the sources asset is the git archive of the tag itself.
if (o['git-tag']) run('git', ['tag', '-a', `v${version}`, '-m', `Kriya One ${version}`]);
console.log(`${dry ? '(dry run) ' : ''}dist/release/: deploy/one/{${assets.join(',')}}, the native bundles (${nativeBundles().map((b) => path.basename(b)).join(', ') || 'none built yet'}), CHANGELOG.md, kriya-one-${version}-source.tar.gz (git archive of v${version})${o.sbom ? ', the SBOMs (scripts/sbom.sh)' : ''}, latest.json, SHA256SUMS`);
if (dry && o.sbom) run('bash', [file('scripts/sbom.sh'), '--out', file('dist/release'), '--version', version]);
if (!dry) {
  const out = file('dist/release');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const f of assets) fs.copyFileSync(file(`deploy/one/${f}`), path.join(out, f));
  const bundles = nativeBundles().map((b) => (fs.copyFileSync(file(b), path.join(out, path.basename(b))), path.basename(b))).sort();
  fs.copyFileSync(file('CHANGELOG.md'), path.join(out, 'CHANGELOG.md'));
  let source;
  try {
    source = sourceArchive({ repo: REPO, version, out });
  } catch (e) {
    die(e.message);
  }
  console.log(`release: ${source.name} = git archive ${source.ref}${source.note ? ` (${source.note})` : ''}`);
  // latest.json: what Kriya Native's self-updater reads (server/oneversion.ts fetchNativeManifest, nativeupdater.ts):
  // every platform installs the same app (Node.js runs it everywhere; the launchers keep its node_modules).
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex');
  const app = { url: `https://${id.repo}/releases/download/v${version}/${source.name}`, sha256: source.sha256, size: fs.statSync(path.join(out, source.name)).size, filename: source.name, format: 'tar.gz' };
  const summary = spawnSync('node', [file('scripts/release-notes.mjs'), '--summary', version.replace(/-.*$/, '')], { cwd: REPO, encoding: 'utf8' });
  const manifest = {
    version,
    revision: git('rev-parse', 'HEAD').stdout.trim(),
    releasedAt: new Date().toISOString(),
    notes: summary.status === 0 ? summary.stdout.trim() : null,
    notesUrl: `${id.website ?? id.portal}/releases/#v${version.replace(/-.*$/, '')}`,
    assets: Object.fromEntries(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'].map((k) => [k, app])),
  };
  fs.writeFileSync(path.join(out, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const sboms = [];
  if (o.sbom) {
    run('bash', [file('scripts/sbom.sh'), '--out', out, '--version', version]);
    sboms.push(...fs.readdirSync(out).filter((f) => /\.(cdx|spdx)\.json$/.test(f)).sort());
    fs.rmSync(path.join(out, 'SBOM-SHA256SUMS'), { force: true }); // listed in SHA256SUMS below
  }
  // CHANGELOG.md too: every file of the Release is in SHA256SUMS (0.5.0's was added by hand; NAT-PKG1 checks it).
  const names = [...assets, ...bundles, source.name, 'latest.json', 'CHANGELOG.md', ...sboms];
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), names.map((n) => `${sha(n)}  ${n}\n`).join(''));
  process.stdout.write(fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8'));
  // NAT-PKG1: what the release ships and what an installed copy serves (scripts/package-manifest.json). First the folder
  // (every file, SHA256SUMS, latest.json); then the app installed from it with the public one-liner, as a throwaway
  // instance on its own port (scripts/package-check.mjs --install): every route answers, Add machine's Kriya Host
  // included. 0.5.0 would have stopped here (NAT-HOST3). --no-install-check skips the install (offline), and says so.
  const pc = (args, label) => {
    console.log(`+ node scripts/package-check.mjs ${args.join(' ')}`);
    const r = spawnSync('node', [file('scripts/package-check.mjs'), ...args], { cwd: REPO, encoding: 'utf8' });
    if (r.status !== 0) die(`the package check (${label}) failed:\n${`${r.stdout}${r.stderr}`.split('\n').filter((l) => /❌|^# |package-check:/.test(l)).join('\n')}`);
    console.log(`package check (${label}): ${(r.stdout.match(/^- result: .*$/m) ?? ['ok'])[0].replace(/^- /, '')}`);
  };
  pc(['--release', out, '--out', file('dist/package-check/release')], 'the release folder');
  if (o['no-install-check']) console.log('release: --no-install-check: the package check of an install from dist/release/ was SKIPPED (run it before publishing: node scripts/package-check.mjs --install dist/release)');
  else pc(['--install', out, '--out', file('dist/package-check/install')], 'installed with the one-liner');
}
// The text the publish steps use (not a Release asset): the GitHub Release notes.
console.log(`${dry ? '(dry run) ' : ''}dist/release-notes/: github.md (gh release create --notes-file)`);
{
  const notesOut = file('dist/release-notes');
  const ghPath = path.join(notesOut, 'github.md');
  const baseVersion = version.replace(/-.*$/, '');
  const rn = (...a) => spawnSync('node', [file('scripts/release-notes.mjs'), ...a], { cwd: REPO, encoding: 'utf8', env: { ...process.env, KRIYA_REVISION: head } });
  const ghArgs = ['--github', baseVersion, ...(fs.existsSync(ghPath) ? ['--existing', ghPath] : [])];
  const gh = rn(...ghArgs);
  if (gh.status !== 0 && !version.includes('-')) die(`release-notes --github failed:\n${gh.stderr.trim()}`);
  if (!dry) {
    fs.rmSync(notesOut, { recursive: true, force: true });
    fs.mkdirSync(notesOut, { recursive: true });
    if (gh.status === 0) {
      fs.writeFileSync(ghPath, gh.stdout);
      const chk = rn('--check-github', ghPath, baseVersion);
      if (chk.status !== 0) die(`dist/release-notes/github.md failed Known advisories gate:\n${chk.stderr.trim()}`);
    } else console.log(`release-notes: no GitHub notes for ${version}: ${gh.stderr.trim()}`);
  }
}
console.log(`next (docs/RELEASING.md): the Windows setup (.github/workflows/build-windows-native.yml) and the macOS .dmg (on a Mac:
  scripts/package-macos-native.sh) into dist/windows-native/ and dist/macos-native/, then npm run release again to list them;
  then, with approval only: the tag v${version}, the GitHub Release (dist/release/*, latest.json last: installed Kriya One
  updates from it), scripts/portal.sh stage|host|arch + the portal's deploy, and the release notes
  (gh release create --notes-file dist/release-notes/github.md, scripts/portal.sh notes).`);
