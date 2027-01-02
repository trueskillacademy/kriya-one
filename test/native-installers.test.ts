// D2 (Workstream 4, native-only): the installers are thin native downloaders. deploy/one/install.sh (macOS, Linux)
// and deploy/one/install.ps1 (Windows) read the native release manifest (latest.json, as the self-updater does), check
// the app's SHA-256, unpack it into the Kriya data folder and hand over to deploy/one/kriya-native.{sh,ps1}. No VM, no
// image, no other runtime; both stay under 200 lines.
// install.sh runs here for real against a fake release: `curl` on PATH serves files from a folder, and the app's own
// kriya-native.sh is a stub that logs how it was called.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SH = path.join(REPO, 'deploy', 'one', 'install.sh');
const PS1 = path.join(REPO, 'deploy', 'one', 'install.ps1');
const ROOT = tmpDir('kriya-native-installers-');
const JARGON = /docker|colima|podman|ghcr\.io|\bwsl\b|docker desktop|--runtime|container/i;

/** A fake release: the app tarball (kriya-one-<v>/ with server/main.ts and a stub kriya-native.sh) and latest.json. */
function release(version: string, opts: { badSha?: boolean; platformKey?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(ROOT, 'rel-'));
  const app = path.join(dir, 'src', `kriya-one-${version}`);
  fs.mkdirSync(path.join(app, 'server'), { recursive: true });
  fs.mkdirSync(path.join(app, 'deploy', 'one'), { recursive: true });
  fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// app\n');
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kriya-one', version }));
  fs.writeFileSync(path.join(app, 'deploy', 'one', 'kriya-native.sh'), '#!/bin/sh\necho "kriya-native $*" >>"$NATIVE_LOG"\necho "HTTPS_MODE=${KRIYA_HTTPS_MODE:-}" >>"$NATIVE_LOG"\n');
  const tgz = path.join(dir, `kriya-one-${version}-source.tar.gz`);
  assert.equal(spawnSync('tar', ['-czf', tgz, '-C', path.join(dir, 'src'), `kriya-one-${version}`]).status, 0);
  const sha = opts.badSha ? '0'.repeat(64) : crypto.createHash('sha256').update(fs.readFileSync(tgz)).digest('hex');
  const asset = { url: `https://downloads.example.test/kriya-one/releases/download/v${version}/${path.basename(tgz)}`, sha256: sha, size: fs.statSync(tgz).size };
  const keys = opts.platformKey ? [opts.platformKey] : ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'];
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version, notes: 'Kriya One test release', assets: Object.fromEntries(keys.map((k) => [k, asset])) }, null, 2));
  // 0.5.0: the release's SHA256SUMS lists the app too (install.sh checks both).
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sha}  ${path.basename(tgz)}\n`);
  // `curl -sS [--retry N] -o FILE --max-redirs 0 -w FMT URL`: the file named like the URL's last part, from this
  // folder, answered 200 (the real redirect handling is in rc050-install-linux.test.ts, over real HTTPS).
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\nout=""; url=""; w=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; --retry|--max-redirs|-m) shift 2 ;; -w) w=1; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done\necho "$url" >>"${dir}/urls"\ncp "${dir}/$(basename "$url")" "$out" || exit 22\n[ -z "$w" ] || printf '200 '\n`, { mode: 0o755 });
  return { dir, bin, tgz };
}

function run(rel: { dir: string; bin: string }, args: string[], env: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(ROOT, 'home-'));
  const log = path.join(home, 'native.log');
  // A copy of the installer outside the checkout, as `curl … | sh` runs it (no checkout next to it).
  const copy = path.join(home, 'install.sh');
  fs.copyFileSync(SH, copy);
  const r = spawnSync('sh', [copy, ...args], {
    encoding: 'utf8',
    env: { PATH: `${rel.bin}:${process.env.PATH}`, HOME: home, NATIVE_LOG: log, KRIYA_UPDATE_MANIFEST_URL: 'https://downloads.example.test/kriya-one/releases/latest/download/latest.json', KRIYA_NATIVE_OS: 'Linux', ...env },
  });
  return { ...r, home, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

test('install.sh and install.ps1: native only, short (install.ps1 under 200 lines; install.sh under 480 with the 0.5.0 pinned download and upgrade, the NAT-LNX2 desktop app offer, and the 0.5.7 light backup + --rollback, NAT-UPDBACKUP1, and the 0.5.9 progress + --resume of Update now, NAT-LINUXUPD1), no container or VM words', () => {
  for (const f of [SH, PS1]) {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(s.split('\n').length < (f === SH ? 480 : 200), `${path.basename(f)}: ${s.split('\n').length} lines`);
    assert.doesNotMatch(s, JARGON, path.basename(f));
  }
  for (const gone of ['install.cmd', 'reach.sh', 'compose.yaml', 'panel']) assert.ok(!fs.existsSync(path.join(REPO, 'deploy', 'one', gone)), `deploy/one/${gone} is retired`);
  const p = spawnSync('sh', ['-n', SH]);
  assert.equal(p.status, 0, 'install.sh parses');
});

test('install.sh: reads latest.json, checks the SHA-256, unpacks into ~/Kriya/app/<version> and hands over to kriya-native.sh install', () => {
  const rel = release('9.8.7');
  const r = run(rel, ['--name', 'work', '--share', '/srv/docs:docs:ro', '--no-open']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const app = path.join(r.home, 'Kriya', 'app', '9.8.7');
  assert.ok(fs.existsSync(path.join(app, 'server', 'main.ts')), 'the app is unpacked');
  assert.equal(fs.readlinkSync(path.join(r.home, 'Kriya', 'app', 'current')), '9.8.7');
  assert.match(r.log, new RegExp(`^kriya-native install --name work --data ${r.home}/Kriya --app-root ${app} --port \\d{4} --share /srv/docs:docs:ro --no-open$`, 'm'));
  const port = Number(/--port (\d+)/.exec(r.log)![1]);
  assert.ok(port >= 8810 && port < 8900, 'a free pair from 8810 (PORT and PORT+100)');
  assert.deepEqual(fs.readFileSync(path.join(rel.dir, 'urls'), 'utf8').trim().split('\n'), ['https://downloads.example.test/kriya-one/releases/latest/download/latest.json', 'https://downloads.example.test/kriya-one/releases/latest/download/SHA256SUMS', 'https://downloads.example.test/kriya-one/releases/download/v9.8.7/kriya-one-9.8.7-source.tar.gz']);
  assert.ok(!fs.readdirSync(path.join(r.home, 'Kriya', 'app')).some((f) => f.startsWith('.download')), 'the download folder is cleaned up');
});

test('install.sh: a download whose SHA-256 is not the release’s is refused, and nothing is installed', () => {
  const rel = release('9.8.8', { badSha: true });
  const r = run(rel, []);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /SHA-256 doesn't match/);
  assert.equal(r.log, '', 'kriya-native.sh never ran');
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya', 'app', '9.8.8')));
});

test('install.sh: no download for this computer, Windows, a bad option: clear refusals', () => {
  const rel = release('9.8.9', { platformKey: 'darwin-arm64' });
  const r = run(rel, []);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no download for linux-/);
  const win = run(rel, [], { KRIYA_NATIVE_OS: 'MINGW64_NT' });
  assert.match(win.stderr, /install\.ps1/);
  assert.match(run(rel, ['--https', 'caddy']).stderr, /--https: tailscale, local, local:HOST, domain or off/);
  assert.match(run(rel, ['--name', 'Bad Name']).stderr, /--name/);
});

test('install.sh --https tailscale: after the install, kriya-native.sh https on with the choice', () => {
  const rel = release('9.9.0');
  const r = run(rel, ['--https', 'tailscale', '--port', '8822']);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.log.trim().split('\n');
  assert.match(lines[0]!, /^kriya-native install --name assistant .* --port 8822$/);
  assert.match(lines[2]!, /^kriya-native https on --name assistant --data /);
  assert.equal(lines[3], 'HTTPS_MODE=tailscale');
});

test('install.sh --check and --uninstall --purge go to kriya-native.sh check / uninstall; nothing is downloaded', () => {
  const rel = release('9.9.1');
  const inst = run(rel, ['--no-open']);
  assert.equal(inst.status, 0, inst.stderr);
  const env = { HOME: inst.home, NATIVE_LOG: inst.log ? path.join(inst.home, 'native.log') : '' };
  fs.rmSync(path.join(rel.dir, 'urls'));
  const copy = path.join(inst.home, 'install.sh');
  const chk = spawnSync('sh', [copy, '--check'], { encoding: 'utf8', env: { ...process.env, PATH: `${rel.bin}:${process.env.PATH}`, ...env, KRIYA_NATIVE_OS: 'Linux' } });
  assert.equal(chk.status, 0, chk.stderr);
  const un = spawnSync('sh', [copy, '--uninstall', '--purge'], { encoding: 'utf8', env: { ...process.env, PATH: `${rel.bin}:${process.env.PATH}`, ...env, KRIYA_NATIVE_OS: 'Linux' } });
  assert.equal(un.status, 0, un.stderr);
  const log = fs.readFileSync(path.join(inst.home, 'native.log'), 'utf8');
  assert.match(log, /^kriya-native check --name assistant --data \S+ --app-root \S+\/Kriya\/app\/current$/m);
  assert.match(log, /^kriya-native uninstall --name assistant --data \S+ --app-root \S+ --purge$/m);
  assert.ok(!fs.existsSync(path.join(rel.dir, 'urls')), 'no download for check or uninstall');
});

test('install.ps1: the manifest, SHA-256 check, safe unpack, then kriya-native.ps1 (static: no PowerShell here)', () => {
  const ps = fs.readFileSync(PS1, 'utf8');
  assert.match(ps, /\$m\.assets\.'win32-x64'/);
  assert.match(ps, /if \(\(Get-Sum \$file\) -ne \$assetSha\) \{ Die /);
  assert.match(ps, /refused an archive with unsafe paths/);
  assert.match(ps, /& \$native install @p/);
  assert.match(ps, /& \$native uninstall @p/);
  for (const opt of ['Name', 'Port', 'Bind', 'Data', 'Share', 'Version', 'Check', 'Uninstall', 'Purge']) assert.match(ps, new RegExp(`\\$${opt}\\b`));
  // kriya-native.ps1 installs the app's dependencies the installer didn't bring.
  assert.match(fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'utf8'), /Install-KriyaAppDeps \$root \$nodeBin/);
});

test('kriya-native.sh: https/funnel on this computer (Tailscale serve, Caddy) replace reach.sh; npm ci for an unpacked app', () => {
  const sh = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'utf8');
  assert.match(sh, /https\|funnel\) cmd_reach "\$CMD" "\$REACH_ARG"/);
  assert.match(sh, /"\$TS" serve --yes --bg --https=/);
  assert.match(sh, /"\$TS" funnel --yes --bg --https="\$_fport" --set-path="\$_fpath"/);
  assert.match(sh, /npm ci --omit=dev --ignore-scripts/);
  assert.ok(!/docker|colima|podman/i.test(sh), 'kriya-native.sh: no container words');
  const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'https', 'maybe'], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /https on\|off/);
});

test('install.sh --app (NAT-LNX2): the AppImage the release lists, SHA-256 checked, into ~/.local/share/kriya-one with a menu entry; a bad one is refused; --no-app / no display: not offered', () => {
  const rel = release('9.9.3');
  const arch = /aarch64|arm64/.test(spawnSync('uname', ['-m'], { encoding: 'utf8' }).stdout) ? 'arm64' : 'x64';
  const img = `Kriya-One-9.9.3-linux-${arch}.AppImage`;
  fs.writeFileSync(path.join(rel.dir, img), '#!/bin/sh\necho appimage\n');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(rel.dir, img))).digest('hex');
  fs.appendFileSync(path.join(rel.dir, 'SHA256SUMS'), `${sha}  ${img}\n`);
  const r = run(rel, ['--app', '--no-open']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const at = path.join(r.home, '.local', 'share', 'kriya-one', 'Kriya-One.AppImage');
  assert.equal(fs.readFileSync(at, 'utf8'), '#!/bin/sh\necho appimage\n');
  assert.equal(fs.statSync(at).mode & 0o777, 0o755);
  const entry = fs.readFileSync(path.join(r.home, '.local', 'share', 'applications', 'kriya-one.desktop'), 'utf8');
  assert.match(entry, new RegExp(`^Exec="${at.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" %U$`, 'm'));
  assert.match(entry, /^StartupWMClass=kriya-one$/m);
  assert.match(r.stdout, /desktop app 9\.9\.3 is in your app menu/);
  assert.match(fs.readFileSync(path.join(rel.dir, 'urls'), 'utf8'), new RegExp(`/v9\\.9\\.3/${img.replace(/\./g, '\\.')}`));
  // A tampered AppImage: refused.
  fs.writeFileSync(path.join(rel.dir, img), 'tampered');
  const bad = run(rel, ['--app', '--no-open']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /desktop app's SHA-256 doesn't match/);
  assert.ok(!fs.existsSync(path.join(bad.home, '.local', 'share', 'kriya-one', 'Kriya-One.AppImage')));
  // --no-app, or no --app and no display: no download, no question.
  for (const [args, env] of [[['--no-app'], { DISPLAY: ':0' }], [[], {}]] as const) {
    const n = run(rel, [...args, '--no-open'], env);
    assert.equal(n.status, 0, n.stderr);
    assert.ok(!fs.existsSync(path.join(n.home, '.local', 'share', 'kriya-one')));
  }
});

test('NAT-SHALT1: kriya-native.sh runs under a name without .sh (direct, sh, via PATH, and app-root detection)', () => {
  const nativeSrc = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
  const dir = fs.mkdtempSync(path.join(ROOT, 'shalt1-'));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  const noExt = path.join(binDir, 'kriya-native');
  fs.copyFileSync(nativeSrc, noExt);
  fs.chmodSync(noExt, 0o755);

  const bySh = spawnSync('sh', [noExt, '--help'], { encoding: 'utf8' });
  assert.equal(bySh.status, 0, bySh.stderr);
  assert.match(bySh.stdout, /Usage: sh kriya-native <command>/);
  assert.match(bySh.stdout, /without \.sh/i);

  const byPath = spawnSync('kriya-native', ['--help'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
  });
  assert.equal(byPath.status, 0, byPath.stderr);
  assert.match(byPath.stdout, /Usage: sh kriya-native <command>/);

  // Inside a fake app tree without .sh, default_app_root still resolves <app> even when invoked via PATH.
  const app = path.join(dir, 'app');
  fs.mkdirSync(path.join(app, 'server'), { recursive: true });
  fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(app, 'deploy', 'one'), { recursive: true });
  fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// app\n');
  fs.writeFileSync(path.join(app, 'scripts', 'native-start.mjs'), 'console.log(process.argv.slice(1).join(" "));\n');
  const appNoExt = path.join(app, 'deploy', 'one', 'kriya-native');
  fs.copyFileSync(nativeSrc, appNoExt);
  fs.chmodSync(appNoExt, 0o755);
  const unit = spawnSync('kriya-native', ['unit', '--name', 't2-shalt', '--data', path.join(dir, 'data')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${path.join(app, 'deploy', 'one')}:${process.env.PATH}` },
  });
  assert.equal(unit.status, 0, unit.stderr);
  assert.match(unit.stdout, new RegExp(app.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(unit.stdout, /--print-unit/);
});

test('NAT-SHALT1: install.sh hands over to extensionless kriya-native when kriya-native.sh is absent', () => {
  const rel = release('9.9.4');
  // Rebuild tarball with deploy/one/kriya-native (no .sh) instead of kriya-native.sh
  const app = path.join(rel.dir, 'src', 'kriya-one-9.9.4');
  fs.renameSync(path.join(app, 'deploy', 'one', 'kriya-native.sh'), path.join(app, 'deploy', 'one', 'kriya-native'));
  assert.equal(spawnSync('tar', ['-czf', rel.tgz, '-C', path.join(rel.dir, 'src'), 'kriya-one-9.9.4']).status, 0);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(rel.tgz)).digest('hex');
  const lj = JSON.parse(fs.readFileSync(path.join(rel.dir, 'latest.json'), 'utf8'));
  for (const k of Object.keys(lj.assets)) lj.assets[k].sha256 = sha;
  fs.writeFileSync(path.join(rel.dir, 'latest.json'), JSON.stringify(lj, null, 2));
  fs.writeFileSync(path.join(rel.dir, 'SHA256SUMS'), `${sha}  ${path.basename(rel.tgz)}\n`);

  const r = run(rel, ['--no-open']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.log, /^kriya-native install --name assistant /m);
});

test('NAT-SHALT1: installers mention .txt alternatives in hints/errors and kriya-native.ps1 supports extensionless names', () => {
  const rel = release('9.9.5');
  const shHelp = run(rel, ['--help']);
  assert.equal(shHelp.status, 0);
  assert.match(shHelp.stdout, /getkriya\.in\/kriya\.txt/);
  const shWinErr = run(rel, [], { KRIYA_NATIVE_OS: 'MINGW64_NT' });
  assert.match(shWinErr.stderr, /kriya-win\.txt/);

  const appSh = path.join(REPO, 'deploy', 'one', 'install-app.sh');
  const appShHelp = spawnSync('sh', [appSh, '--help'], { encoding: 'utf8' });
  assert.equal(appShHelp.status, 0);
  assert.match(appShHelp.stdout, /getkriya\.in\/kriya-mac\.txt/);
  const appShLinuxErr = spawnSync('sh', [appSh], { encoding: 'utf8', env: { ...process.env, KRIYA_NATIVE_OS: 'Linux' } });
  assert.notEqual(appShLinuxErr.status, 0);
  assert.match(appShLinuxErr.stderr, /kriya\.txt/);

  const ps1 = fs.readFileSync(PS1, 'utf8');
  assert.match(ps1, /getkriya\.in\/kriya-win\.txt/);
  assert.match(ps1, /kriya\.txt/);
  assert.match(ps1, /deploy\\one\\kriya-native['"]/);

  const appPs1 = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'install-app.ps1'), 'utf8');
  assert.match(appPs1, /getkriya\.in\/kriya-win-app\.txt/);
  assert.match(appPs1, /kriya-mac\.txt/);

  const nativePs1 = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'utf8');
  assert.doesNotMatch(nativePs1, /\$cl -like '\*kriya-native\.ps1\*'/, 'supervisor check must not require .ps1 extension');
  assert.match(nativePs1, /\$cl -like '\*kriya-native\*'/);
  assert.match(nativePs1, /Get-KriyaSelfScript/);
  assert.match(nativePs1, /scriptblock\]::Create/);
});
