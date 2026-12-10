#!/usr/bin/env node
// A Kriya One release (semantic versioning; the version lives in VERSION). Nothing is pushed or published here:
// docs/RELEASING.md has the whole procedure, and the publish steps it prints need the maintainers' approval.
//   npm run release -- --bump patch|minor|major|X.Y.Z[-rc.N]
//       sets VERSION, package.json, package-lock.json, npm/*/package.json, the README's version badge and the /healthz
//       literals of test/agent.test.ts and test/server.test.ts; turns CHANGELOG.md's "## Unreleased" into the release's section
//       (a pre-release keeps "## Unreleased"). Commit that, then:
//   npm run release [-- --dry-run] [--arch arm64|amd64] [--no-image] [--git-tag] [--sbom]
//       checks (versions agree, the CHANGELOG section, a clean tree, release-identity.json is applied everywhere),
//       builds the image for this machine's arch from a clean detached worktree of HEAD (scripts/build-arch.sh),
//       builds the control app (deploy/one/panel/build.sh → dist/panel/) and Kriya Host's portal files
//       (scripts/portal-stage.mjs → dist/portal/), the architecture map of this version (scripts/arch-map.mjs →
//       dist/architecture/: the portal's /docs/architecture/, scripts/portal.sh arch), and assembles the GitHub Release's assets in dist/release/:
//       install.sh, install.ps1, install.cmd, reach.sh, kriya-one-panel-*, CHANGELOG.md, the sources
//       (kriya-one-<version>-source.tar.gz: git archive of the tag, scripts/release-source.mjs) and SHA256SUMS.
//       --git-tag adds the annotated tag v<version> here first (not pushed). --sbom (optional; needs syft) adds the SBOMs (scripts/sbom.sh:
//       CycloneDX + SPDX of the source and of the image built here, kriya-one-<version>-{source,image-<arch>}.{cdx,spdx}.json)
//       to dist/release/ and SHA256SUMS (docs/SECURITY-SUPPLY-CHAIN.md). --dry-run prints every step and changes nothing.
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
    arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'amd64' },
    'no-image': { type: 'boolean', default: false },
    'git-tag': { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    sbom: { type: 'boolean', default: false },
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
// Release, the image's description): this version's section is written and the README shows it.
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
const dirty = git('status', '--porcelain').stdout.trim();
if (dirty && !o['allow-dirty'] && !dry) die(`uncommitted changes (commit them, or --allow-dirty):\n${dirty}`);
const head = git('rev-parse', '--short', 'HEAD').stdout.trim();
console.log(`== Kriya One ${version} (${head}${dirty ? ', with uncommitted changes' : ''}); images ${id.image}/kriya-one, source ${id.repo}, portal ${id.portal}`);

// ---------------------------------------------------------------- the image (this arch), from a clean worktree
if (!o['no-image']) {
  const wt = path.join(os.tmpdir(), `kriya-one-release-${head}`);
  run('git', ['worktree', 'add', '--detach', wt, 'HEAD']);
  try {
    run('bash', [file('scripts/build-arch.sh'), o.arch, wt]);
  } finally {
    run('git', ['worktree', 'remove', '--force', wt]);
  }
}

// ---------------------------------------------------------------- the control app, Kriya Host's portal files, the release assets
run('sh', [file('deploy/one/panel/build.sh'), file('dist/panel')], { env: { ...process.env, KRIYA_PANEL_VERSION: version } });
run('node', [file('scripts/portal-stage.mjs'), '--out', file('dist/portal')]);
run('node', [file('scripts/arch-map.mjs'), '--out', file('dist/architecture')]);
const assets = ['install.sh', 'install.ps1', 'install.cmd', 'reach.sh'];
// The tag first (--git-tag), so the sources asset is the git archive of the tag itself.
if (o['git-tag']) run('git', ['tag', '-a', `v${version}`, '-m', `Kriya One ${version}`]);
console.log(`${dry ? '(dry run) ' : ''}dist/release/: deploy/one/{${assets.join(',')}}, dist/panel/kriya-one-panel-*, CHANGELOG.md, kriya-one-${version}-source.tar.gz (git archive of v${version})${o.sbom ? ', the SBOMs (scripts/sbom.sh)' : ''}, SHA256SUMS`);
if (dry && o.sbom) run('bash', [file('scripts/sbom.sh'), '--out', file('dist/release'), '--version', version, '--image', `docker:${id.image}/kriya-one:${version}-${o.arch}`]);
if (!dry) {
  const out = file('dist/release');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const f of assets) fs.copyFileSync(file(`deploy/one/${f}`), path.join(out, f));
  const panels = fs.readdirSync(file('dist/panel')).filter((f) => f.startsWith('kriya-one-panel-'));
  if (panels.length !== 6) die(`dist/panel has ${panels.length} kriya-one-panel binaries, not 6`);
  for (const f of panels) fs.copyFileSync(file(`dist/panel/${f}`), path.join(out, f));
  fs.copyFileSync(file('CHANGELOG.md'), path.join(out, 'CHANGELOG.md'));
  let source;
  try {
    source = sourceArchive({ repo: REPO, version, out });
  } catch (e) {
    die(e.message);
  }
  console.log(`release: ${source.name} = git archive ${source.ref}${source.note ? ` (${source.note})` : ''}`);
  const sboms = [];
  if (o.sbom) {
    // The image of this arch when it was built here (scripts/build-arch.sh tags it <image>/kriya-one:<version>-<arch>).
    const ref = `${id.image}/kriya-one:${version}-${o.arch}`;
    const have = spawnSync('docker', ['image', 'inspect', ref], { stdio: 'ignore' }).status === 0;
    if (!have) console.log(`release: --sbom: no local image ${ref}, so the source SBOM only`);
    run('bash', [file('scripts/sbom.sh'), '--out', out, '--version', version, ...(have ? ['--image', `docker:${ref}`] : [])]);
    sboms.push(...fs.readdirSync(out).filter((f) => /\.(cdx|spdx)\.json$/.test(f)).sort());
    fs.rmSync(path.join(out, 'SBOM-SHA256SUMS'), { force: true }); // listed in SHA256SUMS below
  }
  const names = [...assets, ...panels.sort(), source.name, ...sboms];
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex');
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), names.map((n) => `${sha(n)}  ${n}\n`).join(''));
  process.stdout.write(fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8'));
}
// The texts the publish steps use (not Release assets): the GitHub Release notes (step 9) and the image index's
// annotations with the imagetools command (step 8).
console.log(`${dry ? '(dry run) ' : ''}dist/release-notes/: github.md (gh release create --notes-file), annotations.txt (imagetools create --annotation)`);
{
  const notesOut = file('dist/release-notes');
  const ghPath = path.join(notesOut, 'github.md');
  const baseVersion = version.replace(/-.*$/, '');
  const rn = (...a) => spawnSync('node', [file('scripts/release-notes.mjs'), ...a], { cwd: REPO, encoding: 'utf8', env: { ...process.env, KRIYA_REVISION: head } });
  const ghArgs = ['--github', baseVersion, ...(fs.existsSync(ghPath) ? ['--existing', ghPath] : [])];
  const gh = rn(...ghArgs);
  const ann = rn('--annotations', version);
  if (gh.status !== 0 && !version.includes('-')) die(`release-notes --github failed:\n${gh.stderr.trim()}`);
  if (dry) process.stdout.write(ann.stdout);
  else {
    fs.rmSync(notesOut, { recursive: true, force: true });
    fs.mkdirSync(notesOut, { recursive: true });
    if (gh.status === 0) {
      fs.writeFileSync(ghPath, gh.stdout);
      const chk = rn('--check-github', ghPath, baseVersion);
      if (chk.status !== 0) die(`dist/release-notes/github.md failed Known advisories gate:\n${chk.stderr.trim()}`);
    } else console.log(`release-notes: no GitHub notes for ${version}: ${gh.stderr.trim()}`);
    fs.writeFileSync(path.join(notesOut, 'annotations.txt'), ann.stdout);
  }
}
console.log(`next (docs/RELEASING.md): the other arch (scripts/amd64-builder/remote-build.sh ${head}), scripts/layer-scan.sh on both,
  scripts/image-sources.sh IMAGE dist/sources-${version} --fetch, the throwaway checks; then, with approval only:
  push ${id.image}/kriya-one:${version} (+ :latest)${(id.mirrors ?? []).map((m) => ` and the mirror ${m}/kriya-one`).join('')}, the tag v${version}, the GitHub Release (dist/release/*), scripts/portal.sh stage|host|arch (arch: the architecture map
  of ${version} into the portal's site/docs/architecture/, committed there) + the portal's deploy.
  Release notes (docs/RELEASING.md "Release notes"): the image index with dist/release-notes/annotations.txt, the GitHub Release
  with --notes-file dist/release-notes/github.md, scripts/portal.sh notes (the portal's /releases/, committed there).`);
