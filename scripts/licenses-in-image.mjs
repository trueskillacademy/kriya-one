#!/usr/bin/env node
// node scripts/licenses-in-image.mjs IMAGE [OTHER_ARCH_IMAGE] [--out OUT]: write docs/LICENSES-IN-IMAGE.md from a built Kriya One
// image: the third-party programs in it under their own licences (FFmpeg and its GPL libraries first), and every
// Debian/Ubuntu package with its version, its source package and source version, and the licences its
// /usr/share/doc/<package>/copyright names (DEP-5 "License:" fields, else the licence names found in the text).
// OTHER_ARCH_IMAGE (the release's image for the other architecture): its packages that differ from IMAGE's are listed
// too (read from its dpkg status file, nothing in it is run). Run it on the release images (docs/RELEASING.md, step 5):
// their version label must be VERSION (--any-version for a test image). --check: the doc's header is VERSION (no Docker).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

// --check [--ref REF] [--doc FILE --version X.Y.Z]: the doc's "from the Kriya One <version>, linux/…" is VERSION
// (at REF: both files as committed there). No Docker. The release's tag push runs it (scripts/install-hooks.sh).
export const headerVersion = (md) => /from the Kriya One (\S+?), linux\//.exec(md)?.[1] ?? null;

// Known advisories in npm packages the image bundles that no fixed version of the same major exists for yet (the
// release notes say the same: CHANGELOG.md, docs/WHATS-NEW.md). Each entry: the package, the copies (read from the
// image), and what is still open. Remove an entry when the fix ships.
export const OPEN_ADVISORIES = [
  { pkg: 'tar', major: 7, copies: { "the image's npm": '/usr/local/lib/node_modules/npm/node_modules/tar/package.json' },
    open: 'CVE-2026-140118 and CVE-2026-140119 (High) and the other advisories fixed only in tar 8 (CVE-2026-140229 to CVE-2026-140252: 19 High and 1 Medium) remain in npm\'s copy only. npm, even its newest release, works only with tar 7 (installing a package fails with tar 8); 7.5.24 is the newest 7.x and the image pins it (`docker/vscode/dep-pins.json`, checked against its published checksum). npm unpacks only packages from the npm registry, each checked against its published checksum (for example the engines on first use), as the assistant\'s own user, never as root; the advisories are about crashing tar (out of memory), not running code. Fixed when npm ships tar 8 (npm/pacote PRs #549 and #550). VS Code in the browser (code-server) and Firebase CLI (`firebase-tools`) both have tar 8.1.5, with these fixed.' },
];

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
if (argv[0] === '--check') {
  const opt = (k) => (argv.indexOf(k) > 0 ? argv[argv.indexOf(k) + 1] : undefined);
  const ref = opt('--ref');
  const show = (f) => (ref ? execFileSync('git', ['-C', REPO, 'show', `${ref}:${f}`], { encoding: 'utf8' }) : fs.readFileSync(path.join(REPO, f), 'utf8'));
  const md = opt('--doc') ? fs.readFileSync(opt('--doc'), 'utf8') : show('docs/LICENSES-IN-IMAGE.md');
  const want = (opt('--version') ?? show('VERSION')).trim();
  const got = headerVersion(md);
  if (got !== want) {
    console.error(`docs/LICENSES-IN-IMAGE.md says it is from the Kriya One ${got ?? '(no version line)'} image, VERSION is ${want}: regenerate it from this release's images (docs/RELEASING.md step 5): node scripts/licenses-in-image.mjs <arm64 image> <amd64 image>`);
    process.exit(1);
  }
  console.log(`licenses-in-image: docs/LICENSES-IN-IMAGE.md is from the ${got} image`);
  process.exit(0);
}
const anyVersion = argv.includes('--any-version') && argv.splice(argv.indexOf('--any-version'), 1);
const oi = argv.indexOf('--out');
const out = oi >= 0 ? argv.splice(oi, 2)[1] : path.join(REPO, 'docs', 'LICENSES-IN-IMAGE.md');
const [image, other] = argv;
if (!image) {
  console.error('usage: node scripts/licenses-in-image.mjs IMAGE [OTHER_ARCH_IMAGE] [--out OUT]');
  process.exit(2);
}
// Generated from this version's image: the image's version label must be VERSION (--any-version: a test image).
{
  const v = execFileSync('docker', ['image', 'inspect', image, '--format', '{{index .Config.Labels "org.opencontainers.image.version"}}'], { encoding: 'utf8' }).trim();
  const want = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim();
  if (v !== want && !anyVersion) {
    console.error(`licenses-in-image: ${image} is Kriya One ${v || '(no version label)'}, which is not VERSION (${want}): use this release's images, or --any-version`);
    process.exit(1);
  }
}
const inImage = (script) => execFileSync('docker', ['run', '--rm', '--entrypoint', 'sh', image, '-c', script], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const pkgs = inImage(`dpkg-query -W -f '\${Package}\\t\${Version}\\t\${source:Package}\\t\${source:Version}\\t\${Architecture}\\n' | sort`)
  .trim().split('\n').map((l) => { const [name, version, src, srcVersion, arch] = l.split('\t'); return { name, version, src, srcVersion, arch }; });
// Every copyright file, separated by a marker line (one docker run for all of them).
const raw = inImage(`for f in /usr/share/doc/*/copyright; do p=\${f#/usr/share/doc/}; echo "@@@@ \${p%/copyright}"; cat "$f"; done`);
const copyright = new Map();
for (const part of raw.split(/^@@@@ /m).slice(1)) {
  const nl = part.indexOf('\n');
  copyright.set(part.slice(0, nl).trim(), part.slice(nl + 1));
}
const NAMES = [
  [/\bAGPL|Affero General Public/i, 'AGPL'], [/\bLGPL|Lesser General Public|Library General Public/i, 'LGPL'],
  [/\bGPL\b|GPL-\d|GNU General Public/i, 'GPL'], [/\bMPL\b|MPL-\d|Mozilla Public/i, 'MPL'], [/Apache/i, 'Apache'],
  [/\bMIT\b|Expat/i, 'MIT'], [/\bBSD/i, 'BSD'], [/\bISC\b/, 'ISC'], [/\bZlib\b/i, 'Zlib'], [/public[- ]domain/i, 'public-domain'],
  [/\bOFL|Open Font License/i, 'OFL'], [/\bPSF|Python Software Foundation/i, 'PSF'], [/\bEPL|Eclipse Public/i, 'EPL'],
  [/\bCC-BY|Creative Commons/i, 'CC'], [/\bArtistic/i, 'Artistic'], [/\bcurl\b license/i, 'curl'],
];
function licences(text) {
  if (!text) return '(no copyright file)';
  const fields = [...text.matchAll(/^License:\s*(.+)$/gm)].map((m) => m[1].trim()).filter((l) => l && l.length < 60);
  const uniq = [...new Set(fields.flatMap((f) => f.split(/\s+(?:or|and)\s+|\s*\|\s*|,\s*/i)).map((s) => s.replace(/[()]/g, '').trim()).filter(Boolean))];
  if (uniq.length) return uniq.slice(0, 8).join(', ') + (uniq.length > 8 ? `, … (${uniq.length})` : '');
  const found = NAMES.filter(([re]) => re.test(text)).map(([, n]) => n);
  return found.length ? found.join(', ') : 'see the copyright file';
}
const docName = (p) => (copyright.has(p.name) ? p.name : copyright.has(p.name.replace(/:.*/, '')) ? p.name.replace(/:.*/, '') : null);
const rows = pkgs.map((p) => ({ ...p, lic: licences(copyright.get(docName(p) ?? '')) }));
const copyleft = rows.filter((r) => /GPL|LGPL|AGPL|MPL/.test(r.lic));
const srcs = new Set(rows.map((r) => `${r.src} ${r.srcVersion}`));
const esc = (s) => String(s).replace(/\|/g, '\\|');
const byName = new Map(rows.map((r) => [r.name.replace(/:.*/, ''), r]));

// The other architecture's image: its dpkg status file, copied out of a created (never started) container.
function statusOf(img) {
  const c = execFileSync('docker', ['create', '--platform', `linux/${execFileSync('docker', ['image', 'inspect', img, '--format', '{{.Architecture}}'], { encoding: 'utf8' }).trim()}`, img], { encoding: 'utf8' }).trim();
  try {
    const st = execFileSync('docker', ['cp', `${c}:/var/lib/dpkg/status`, '-'], { encoding: 'latin1', maxBuffer: 256 * 1024 * 1024 });
    const m = new Map();
    for (const para of st.split(/\n\n+/)) {
      const f = (k) => (para.match(new RegExp(`^${k}: (.+)$`, 'm')) ?? [])[1];
      const name = f('Package');
      if (!name || !/ installed$/.test(f('Status') ?? '')) continue;
      const src = (f('Source') ?? name).split(' ');
      m.set(name, { name, version: f('Version'), src: src[0], srcVersion: (src[1] ?? '').replace(/[()]/g, '') || f('Version') });
    }
    return m;
  } finally { execFileSync('docker', ['rm', c]); }
}
let otherMd = '';
if (other) {
  const archOf = (img) => execFileSync('docker', ['image', 'inspect', img, '--format', '{{.Architecture}}'], { encoding: 'utf8' }).trim();
  const a = archOf(image), b = archOf(other);
  const norm = (n) => n.replace(/aarch64-linux-gnu|x86-64-linux-gnu/, '<arch>-linux-gnu');
  const mine = new Map(pkgs.map((p) => [norm(p.name), p]));
  const theirs = new Map([...statusOf(other).values()].map((p) => [norm(p.name), p]));
  const diff = [...theirs.values()].filter((p) => mine.get(norm(p.name))?.version !== p.version).sort((x, y) => x.name.localeCompare(y.name));
  const only = [...mine.values()].filter((p) => !theirs.has(norm(p.name))).map((p) => `\`${p.name}\``);
  otherMd = `
## The linux/${b} image

The Kriya One ${execFileSync('docker', ['image', 'inspect', other, '--format', '{{index .Config.Labels "org.opencontainers.image.version"}}'], { encoding: 'utf8' }).trim()} linux/${b} image is built from the same Dockerfiles. It has
${theirs.size} packages; the ones that are not in the linux/${a} list above at the same version (an architecture's own
packages, or a newer Ubuntu update when the two were built on different days) are:

| Package | Version | Source package | Source version | Licences |
|---|---|---|---|---|
${diff.map((p) => `| \`${p.name}\` | ${p.version} | \`${p.src}\` | ${p.srcVersion} | ${esc(byName.get(p.name)?.lic ?? 'see /usr/share/doc/' + p.name + '/copyright in that image')} |`).join('\n')}
${only.length ? `\nIn the linux/${a} image only: ${only.join(', ')}.\n` : ''}`;
}

const advisories = OPEN_ADVISORIES.map((a) => {
  const found = Object.entries(a.copies).map(([where, f]) => [where, inImage(`node -p "require('${f}').version" 2>/dev/null || true`).trim()]).filter(([, v]) => v);
  if (!found.some(([, v]) => Number(v.split('.')[0]) === a.major)) return '';
  return `- **\`${a.pkg}\`** (${found.map(([where, v]) => `${v} in ${where}`).join(', ')}): ${a.open}`;
}).filter(Boolean);
const advisoriesMd = advisories.length ? `
## Known security advisories not fixed yet

Found by the release's image scan (Trivy; docs/SECURITY-SUPPLY-CHAIN.md) in npm packages the image bundles, with no
fixed version that the programs bundling them support yet:

${advisories.join('\n')}
` : '';

const meta = inImage(`ffmpeg -hide_banner -version | head -3; echo; uname -m`).trim().split('\n');
const ffConf = (meta.find((l) => l.startsWith('configuration:')) ?? '').replace('configuration: ', '');
const label = execFileSync('docker', ['image', 'inspect', image, '--format', '{{index .Config.Labels "org.opencontainers.image.version"}}, linux/{{.Architecture}}'], { encoding: 'utf8' }).trim();
// FFmpeg and the libraries it links that are under the GPL (Ubuntu enables them with --enable-gpl), and its LGPL parts.
const FF = ['ffmpeg', 'libavcodec60', 'libavformat60', 'libavfilter9', 'libavdevice60', 'libavutil58', 'libswscale7', 'libswresample4', 'libpostproc57',
  'libx264-164', 'libx265-199', 'libvidstab1.1', 'librubberband2', 'libzvbi0t64', 'libmp3lame0', 'libopus0', 'libvpx9', 'libdav1d7'];
const ffRows = FF.map((n) => byName.get(n)).filter(Boolean);

// Non-Debian CLI tools installed into /usr/local or /opt in the Kriya One image (read from the image itself).
const NON_DEBIAN_PROBES = [
  { name: 'Node.js', cmd: 'node -v', path: '/usr/local/bin/node', lic: 'MIT and others' },
  { name: 'uv', cmd: "uv --version | awk '{print $2}'", path: '/usr/local/bin/uv', lic: 'MIT / Apache-2.0' },
  { name: 'Playwright', cmd: "node -p \"require('/usr/local/lib/node_modules/playwright/package.json').version\"", path: '/usr/local/lib/node_modules/playwright', lic: 'Apache-2.0 (Chromium: BSD-3-Clause and others)' },
  { name: '`@openai/codex`', cmd: "node -p \"require('/usr/local/lib/node_modules/@openai/codex/package.json').version\"", path: '/usr/local/bin/codex', lic: 'Apache-2.0 (bundles ripgrep: MIT / Unlicense)' },
  { name: '`modern-web-guidance`', cmd: "node -p \"require('/usr/local/lib/node_modules/modern-web-guidance/package.json').version\"", path: '/usr/local/bin/modern-web-guidance', lic: 'Apache-2.0' },
  { name: '`firebase-tools`', cmd: "node -p \"const p=require('/usr/local/lib/node_modules/firebase-tools/package.json'); p.version + '\\t' + p.license\"", path: '/usr/local/bin/firebase', lic: 'MIT' },
  { name: '`code-server`', cmd: "node -p \"require('/opt/code-server/package.json').version\"", path: '/opt/code-server', lic: 'MIT (see `/opt/code-server/ThirdPartyNotices.txt`)' },
];
const toolLines = inImage(NON_DEBIAN_PROBES.map((t, i) => `printf '${i}\\t%s\\n' "$(${t.cmd} 2>/dev/null || true)"`).join('\n'))
  .trim().split('\n');
const toolRows = toolLines.map((l) => {
  const [idx, v, detectedLic] = l.split('\t');
  const t = NON_DEBIAN_PROBES[Number(idx)];
  if (!t || !v) return null;
  return { name: t.name, version: v.trim(), path: t.path, lic: (detectedLic || t.lic).trim() };
}).filter(Boolean);
const toolsMd = toolRows.length ? `
## Non-Debian programs installed in the image

Pinned third-party tools installed outside \`apt\` (full notices and transitive dependency details in [THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md)):

| Program | Version | Path | Licence |
|---|---|---|---|
${toolRows.map((r) => `| ${r.name} | ${esc(r.version)} | \`${r.path}\` | ${esc(r.lic)} |`).join('\n')}
` : '';

const md = `# Third-party software in the Kriya One container image

Kriya One's own code is under the Apache License 2.0 ([LICENSE](../LICENSE)). **The container image also includes
third-party programs under their own licences, e.g. FFmpeg (GPL), and the Ubuntu 24.04 packages it is built on.** They
are separate programs: Kriya One runs them as subprocesses and does not link to them, so they and Kriya One are an
aggregate on one image ("mere aggregation", GPL-2.0 §2; "aggregate", GPL-3.0 §5) and their licences don't extend to
Kriya One's code. Each package's licence text is in the image at \`/usr/share/doc/<package>/copyright\`. What else the
image installs that isn't a Debian package (Node.js, Playwright's Chromium, uv, the Codex CLI, Modern Web Guidance, Firebase CLI (\`firebase-tools\`, MIT), code-server, and the npm packages
such as chrome-devtools-mcp with the libraries it bundles, one of them under MPL-2.0) is
in [THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md); the models downloaded at run time are in
[MODEL-LICENSES.md](MODEL-LICENSES.md).

Generated by \`node scripts/licenses-in-image.mjs\` from the Kriya One ${label} image${other ? `; the other architecture's
differences at the end` : ''}.

## Corresponding source

Every package below comes unmodified from the Ubuntu 24.04 ("noble") archive. Its source is the Ubuntu source package
named in the **Source** column, at the **Source version**:

- from the archive: \`apt-get source <source>=<source version>\` (with \`deb-src\` enabled), or the package's page at
  \`https://launchpad.net/ubuntu/+source/<source>/<source version>\`; a version the archive no longer has stays on
  \`https://snapshot.ubuntu.com\`;
- all of the GPL and LGPL ones at once: \`scripts/image-sources.sh IMAGE OUTDIR --fetch\`, which the release publishes
  next to the images (docs/RELEASING.md);
- or ask us in the repository's GitHub Issues (NOTICE has the written offer, valid for three years after we last
  distribute an image).

## FFmpeg

\`/usr/bin/ffmpeg\` (and \`ffprobe\`) is Ubuntu's unmodified \`ffmpeg\` package. Ubuntu builds it with \`--enable-gpl\`, so it
links GPL libraries (x264, x265, vid.stab, Rubber Band, ZVBI) and **the ffmpeg program as a whole is under the GNU GPL,
version 2 or later** (some parts GPL-3+); its libraries are LGPL-2.1+ on their own. Kriya One calls it only as a
separate program (\`execFile\`/\`spawn\` in \`server/audiorender.ts\`, \`server/voice.ts\`,
\`tools/file-downloader/mcp.mjs\`, \`tools/web-browser/lib/audio.mjs\`) for MP3 (libmp3lame), M4A (aac), Opus, WAV and
video stills; nothing in Kriya One links to libav*.

Build configuration: \`${esc(ffConf)}\`

| Package | Version | Source package | Source version | Licences (from its copyright file) |
|---|---|---|---|---|
${ffRows.map((r) => `| \`${r.name}\` | ${r.version} | \`${r.src}\` | ${r.srcVersion} | ${esc(r.lic)} |`).join('\n')}

${advisoriesMd}
${toolsMd}
## Every Debian package in the image

${rows.length} packages from ${srcs.size} source packages; ${copyleft.length} of them name the GPL, LGPL, AGPL or MPL in their
copyright file. The licences column is a summary (the copyright file's \`License:\` fields, or the licence names found in
it); the copyright file is authoritative.

| Package | Version | Source package | Source version | Licences (from its copyright file) |
|---|---|---|---|---|
${rows.map((r) => `| \`${r.name}\` | ${r.version} | \`${r.src}\` | ${r.srcVersion} | ${esc(r.lic)} |`).join('\n')}
${otherMd}`;
fs.writeFileSync(out, md);
console.log(`licenses-in-image: ${rows.length} packages (${srcs.size} source packages, ${copyleft.length} copyleft), ffmpeg rows ${ffRows.length} → ${path.relative(process.cwd(), out)}`);
}
