#!/usr/bin/env node
// Kriya Host for the Kriya portal (https://getkriya.in; docs/KRIYA-HOST-NPX.md): everything it serves for
// `npx -y https://getkriya.in/kriya-host.tgz …`, staged in one folder. No dependencies; nothing is uploaded.
//   node scripts/portal-stage.mjs [--bin-dir DIR] [--targets "linux/amd64 linux/arm64 …"] [--out DIR]   (npm run stage:portal)
// <out> (default dist/portal/, gitignored):
//   kriya-host.tgz, kriya-clicker.tgz      the launchers (npm pack of npm/kriya-host, npm/kriya-clicker; served at /)
//   SHA256SUMS                             the two tarballs (the portal's build.sh adds them to its /SHA256SUMS)
//   host/<version>/kriya-host-<os>-<arch>[.exe], host/<version>/SHA256SUMS   the binaries (host/build.sh; --bin-dir
//                                          reuses ones built already) and their checksums, which the launchers check
//   host/latest.json                       {"version": "<version>"}: what `kriya-host update` moves to
// <version> is VERSION, also the launchers' own. Then scripts/portal-copy.sh puts it into the portal's release/kriya-host/.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAUNCHERS = ['kriya-host', 'kriya-clicker'];
const ALL = 'linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64';

const argv = process.argv.slice(2);
const opt = { targets: ALL, binDir: null, out: path.join(REPO, 'dist', 'portal') };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const val = () => (a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i]);
  if (/^--targets(=|$)/.test(a)) opt.targets = val().replaceAll(',', ' ');
  else if (/^--bin-dir(=|$)/.test(a)) opt.binDir = path.resolve(val());
  else if (/^--out(=|$)/.test(a)) opt.out = path.resolve(val());
  else die(`unknown option ${a}\nusage: node scripts/portal-stage.mjs [--bin-dir DIR] [--targets "${ALL}"] [--out DIR]`);
}
const targets = opt.targets.split(/\s+/).filter(Boolean);
for (const t of targets) if (!/^(linux|darwin|windows)\/(amd64|arm64)$/.test(t)) die(`unknown target ${t}`);

function die(m) {
  console.error(`portal-stage: ${m}`);
  process.exit(1);
}
function sh(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...o });
  if (r.status !== 0) die(`${cmd} ${args.join(' ')} failed (${r.status ?? r.signal})`);
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const sums = (dir, names) => names.map((n) => `${sha(path.join(dir, n))}  ${n}\n`).join('');
const binName = (t) => `kriya-host-${t.replace('/', '-')}${t.startsWith('windows/') ? '.exe' : ''}`;

const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim();
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) die(`VERSION isn't a semantic version: ${version}`);
for (const n of LAUNCHERS) {
  const v = JSON.parse(fs.readFileSync(path.join(REPO, 'npm', n, 'package.json'), 'utf8')).version;
  if (v !== version) die(`npm/${n}/package.json says ${v}, VERSION says ${version}`);
}
const shared = fs.readFileSync(path.join(REPO, 'npm', 'kriya-host', 'lib', 'platform.js'));
if (!shared.equals(fs.readFileSync(path.join(REPO, 'npm', 'kriya-clicker', 'lib', 'platform.js')))) die('npm/kriya-clicker/lib/platform.js differs from npm/kriya-host/lib/platform.js: copy it over');

fs.rmSync(opt.out, { recursive: true, force: true });
const hostDir = path.join(opt.out, 'host', version);
fs.mkdirSync(hostDir, { recursive: true });

// ---- the binaries
if (opt.binDir) {
  for (const t of targets) {
    const f = path.join(opt.binDir, binName(t));
    if (!fs.existsSync(f)) die(`no ${binName(t)} in ${opt.binDir}`);
    fs.copyFileSync(f, path.join(hostDir, binName(t)));
  }
} else {
  console.log(`== building kriya-host ${version} for ${targets.join(' ')}`);
  sh('sh', [path.join(REPO, 'host', 'build.sh'), hostDir], { env: { ...process.env, KRIYA_HOST_TARGETS: targets.join(' '), KRIYA_HOST_VERSION: version } });
}
const bins = targets.map(binName).sort();
for (const b of bins) fs.chmodSync(path.join(hostDir, b), 0o755);
fs.writeFileSync(path.join(hostDir, 'SHA256SUMS'), sums(hostDir, bins));
fs.writeFileSync(path.join(opt.out, 'host', 'latest.json'), JSON.stringify({ version }) + '\n');

// ---- the launchers
// On <out>'s own filesystem: the tarballs are renamed into it (a tmpfs /tmp, Ubuntu 26.04's default, gave EXDEV).
const tmp = fs.mkdtempSync(path.join(opt.out, '.stage-'));
try {
  for (const n of LAUNCHERS) {
    const dir = path.join(tmp, n);
    fs.cpSync(path.join(REPO, 'npm', n), dir, { recursive: true });
    for (const f of Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).bin ?? {})) fs.chmodSync(path.join(dir, f), 0o755);
    sh('npm', ['pack', '--silent', '--pack-destination', tmp], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
    fs.renameSync(path.join(tmp, `${n}-${version}.tgz`), path.join(opt.out, `${n}.tgz`));
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
fs.writeFileSync(path.join(opt.out, 'SHA256SUMS'), sums(opt.out, LAUNCHERS.map((n) => `${n}.tgz`)));

console.log(`== ${path.relative(REPO, opt.out) || opt.out} (kriya-host ${version})`);
for (const f of ['SHA256SUMS', `host/${version}/SHA256SUMS`]) process.stdout.write(`-- ${f}\n${fs.readFileSync(path.join(opt.out, f), 'utf8')}`);
console.log(`-- host/latest.json ${fs.readFileSync(path.join(opt.out, 'host', 'latest.json'), 'utf8').trim()}`);
console.log('next: scripts/portal-copy.sh (into the portal\'s release/kriya-host/, then its ./build.sh)');
