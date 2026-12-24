// NAT-LNX3 · Linux polish from the 0.5.1 Linux field tests (a real Ubuntu desktop and a Docker Ubuntu 24.04):
//   F2  the sandbox step said "profile on disk but not loaded" for ANY profile naming bwrap, also Ubuntu's own
//       bwrap-userns-restrict (loaded, and still blocking): only Kriya's own profile is "not loaded".
//   F3  the server said a Linux install updates itself (selfUpdateSupported: true): on Linux the package does.
//   D2  the .deb's .desktop and icon were 0664 (the builder's umask 002): always 0644.
//   D4  the sudo command ran kriya-native.sh from a user-owned folder (the AppImage's copy in ~/Kriya/app): root now
//       copies it to a root-owned temp file, checks the SHA-256 shown, and runs only the copy.
// (F4 kriya-host stop: host/servicestop_test.go. D3 the Check again card: test/nat-lnx1-sandbox-browser.test.ts.)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NATIVE_SH = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
const ls = await import('../server/linuxsandbox.ts');
const ng = await import('../server/nativeguard.ts');
const ov = await import('../server/oneversion.ts');

const REAL_UID_MAP = 'bwrap: setting up uid map: Permission denied';
const linux = process.platform !== 'linux' && 'Linux only';
const ROOT = tmpDir('kriya-nat-lnx3-');
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// Ubuntu's own profile for the system bwrap (apparmor 4.0.1 extra-profiles/bwrap-userns-restrict, abridged).
const UBUNTU_BWRAP_PROFILE = (bwrap: string) => `abi <abi/4.0>,
include <tunables/global>

profile bwrap ${bwrap} flags=(attach_disconnected,mediate_deleted) {
  allow capability,
  allow file rwlkm /{**,},
  allow userns,
  allow px /** -> unpriv_bwrap,
  include if exists <local/bwrap>
}
`;

describe('NAT-LNX3 F2: only Kriya’s own profile is "not loaded yet"', () => {
  const base = { bwrapPath: '/usr/bin/bwrap', kriyaBwrap: 'absent' as const, appRoot: '/home/u/Kriya/app/0.5.1', sysctl: 1 as const, probe: { state: 'blocked' as const, detail: REAL_UID_MAP } };

  test('Ubuntu’s bwrap-userns-restrict (loaded, still blocking) → the restriction and Kriya’s fix, naming that profile', () => {
    const d = ls.diagnoseLinuxSandbox({ ...base, profile: { file: '/etc/apparmor.d/bwrap-userns-restrict', name: 'bwrap' } });
    assert.equal(d.state, 'userns-restricted');
    assert.doesNotMatch(d.why, /not loaded/);
    assert.match(d.why, /system’s own bubblewrap profile \(bwrap, \/etc\/apparmor\.d\/bwrap-userns-restrict\) does not allow it either/);
    assert.match(d.command, /sandbox-enable$/);
  });

  test('Kriya’s own profile on disk while bwrap is still blocked → profile-not-loaded', () => {
    const d = ls.diagnoseLinuxSandbox({ ...base, bwrapPath: ls.KRIYA_BWRAP, kriyaBwrap: 'installed', profile: { file: '/etc/apparmor.d/kriya-bwrap', name: 'kriya-bwrap' } });
    assert.equal(d.state, 'profile-not-loaded');
  });

  test('both on disk for the same bwrap (Ubuntu’s and Kriya’s): Kriya’s own profile is the one reported', () => {
    const dir = path.join(ROOT, 'both', 'apparmor.d');
    fs.mkdirSync(dir, { recursive: true });
    const bin = '/opt/x/bwrap';
    fs.writeFileSync(path.join(dir, 'bwrap-userns-restrict'), UBUNTU_BWRAP_PROFILE(bin));
    fs.writeFileSync(path.join(dir, 'kriya-bwrap'), ls.apparmorProfileText(bin));
    assert.deepEqual(ls.findAllowingProfile(bin, dir), { file: path.join(dir, 'kriya-bwrap'), name: 'kriya-bwrap' });
  });

  test('the guard itself (a staged Ubuntu 24.04 with its bwrap-userns-restrict) says userns-restricted, not "not loaded"', { skip: linux }, () => {
    const r = path.join(ROOT, 'ubuntu');
    fs.mkdirSync(path.join(r, 'proc', 'sys', 'kernel'), { recursive: true });
    fs.mkdirSync(path.join(r, 'etc', 'apparmor.d'), { recursive: true });
    fs.writeFileSync(path.join(r, 'proc', 'sys', 'kernel', 'apparmor_restrict_unprivileged_userns'), '1\n');
    const bin = path.join(ROOT, 'ubuntu-bwrap');
    fs.writeFileSync(bin, `#!/bin/sh\necho '${REAL_UID_MAP}' >&2\nexit 1\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(r, 'etc', 'apparmor.d', 'bwrap-userns-restrict'), UBUNTU_BWRAP_PROFILE(bin));
    const caps = ng.nativeGuardStatus(true, { ...process.env, KRIYA_SANDBOX_ROOT: r, KRIYA_NATIVE_BWRAP: bin });
    assert.equal(caps.available, false);
    assert.equal(caps.linux?.state, 'userns-restricted');
    assert.equal(caps.linux?.profile?.name, 'bwrap');
    assert.doesNotMatch(caps.reason, /not loaded/);
  });
});

describe('NAT-LNX3 F3: a Linux install updates with its package, never in place', () => {
  const env = { KRIYA_RUNTIME: 'native', KRIYA_ONE_VERSION: '0.5.1' };
  test('Settings → Updates: no self-update on Linux; macOS and Windows keep it', () => {
    assert.equal(ov.view(env, 'linux', 'arm64').selfUpdateSupported, false);
    assert.equal(ov.view(env, 'linux', 'x64').runtime, 'native', 'still Kriya Native (it checks for updates)');
    assert.equal(ov.view(env, 'darwin', 'arm64').selfUpdateSupported, true);
    assert.equal(ov.view(env, 'win32', 'x64').selfUpdateSupported, true);
    assert.equal(ov.selfUpdateSupported('linux'), false);
  });

  test('the updater: status says unsupported and Update / Go back are refused on Linux', { skip: linux }, async () => {
    const up = await import('../server/nativeupdater.ts');
    const prev = process.env.KRIYA_RUNTIME;
    process.env.KRIYA_RUNTIME = 'native';
    try {
      assert.equal(up.status(path.join(ROOT, 'inst'), { ...process.env, KRIYA_RUNTIME: 'native' }).supported, false);
      const ctx = { json: () => {}, readJson: async () => ({}), restartSelf: () => assert.fail('must not restart') };
      for (const p of ['/api/one/update/apply', '/api/one/update/rollback']) {
        await assert.rejects(up.route({} as never, {} as never, p, 'POST', ctx), (e: Error & { status?: number; code?: string }) => e.status === 409 && /updates with its package/.test(e.message), p);
      }
    } finally {
      if (prev === undefined) delete process.env.KRIYA_RUNTIME;
      else process.env.KRIYA_RUNTIME = prev;
    }
  });

  test('the Settings card: Linux shows how to update with the package and no Update button; the app hides Check for updates', () => {
    const src = fs.readFileSync(path.join(REPO, 'web', 'one', 'cards', 'system.js'), 'utf8');
    assert.match(src, /const packaged = \(\) => v\?\.runtime === 'native' && !native\(\);/);
    assert.match(src, /native\(\) \|\| \(oneClick\(\) && !jobRuns\(\)\) \? \$applyRow : null/, 'the Update button only where Kriya updates itself (NAT-LINUXUPD1: also an install.sh install that can)');
    assert.match(src, /APP_BUSY\.includes\(s\.state\) \|\| unsupported \? null : h\('div', \{ class: 'row' \}, \$check\)/);
  });
});

describe('NAT-LNX3 D4: root never runs the script from a user-owned folder', () => {
  const st = (uid: number, mode: number) => ({ uid, mode }) as fs.Stats;
  const chain = (owners: Record<string, fs.Stats>) => (p: string) => owners[p] ?? st(0, 0o40755);

  test('rootOwnedChain: the file and every folder above it root-owned and not writable by others', () => {
    const f = '/opt/kriya-one/resources/kriya/deploy/one/kriya-native.sh';
    assert.equal(ls.rootOwnedChain(f, chain({})), true);
    assert.equal(ls.rootOwnedChain(f, chain({ '/opt/kriya-one/resources/kriya': st(1000, 0o40755) })), false, 'a user-owned folder could swap the file');
    assert.equal(ls.rootOwnedChain(f, chain({ [f]: st(0, 0o100664) })), false, 'group-writable');
    assert.equal(ls.rootOwnedChain(f, () => { throw new Error('ENOENT'); }), false);
  });

  test('the command: plain for the .deb’s root-owned copy; copy-check-run for a user-owned one', () => {
    const app = '/home/u/Kriya/app/desktop-0.5.1';
    const body = Buffer.from('#!/bin/sh\necho kriya\n');
    const sum = crypto.createHash('sha256').update(body).digest('hex');
    assert.equal(ls.sandboxEnableCommand('/opt/kriya-one/resources/kriya', { stat: chain({}) }), "sudo sh '/opt/kriya-one/resources/kriya/deploy/one/kriya-native.sh' sandbox-enable");
    const cmd = ls.sandboxEnableCommand(app, { stat: chain({ '/home/u': st(1000, 0o40755) }), read: () => body });
    assert.equal(cmd, `sudo sh -c '${ls.VERIFIED_SUDO_SH}' kriya '${app}/deploy/one/kriya-native.sh' ${sum} sandbox-enable`);
    assert.doesNotMatch(ls.VERIFIED_SUDO_SH, /'/, 'fits in single quotes as it is');
  });

  test('kriya-native.sh has the same copy-check-run text and shows the same command', { skip: linux }, () => {
    const src = fs.readFileSync(NATIVE_SH, 'utf8');
    assert.equal(/^SB_VERIFIED='(.*)'$/m.exec(src)?.[1], ls.VERIFIED_SUDO_SH);
    const r = spawnSync('sh', [NATIVE_SH, 'sandbox-enable'], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: ROOT } });
    if (process.getuid?.() !== 0) {
      assert.notEqual(r.status, 0);
      assert.ok(r.stderr.includes(`Run: ${ls.sandboxEnableCommand(REPO)}`), r.stderr);
    }
  });

  test('for real: the copy runs when its SHA-256 matches; a changed script never runs', { skip: linux }, () => {
    const dir = path.join(ROOT, 'userapp');
    fs.mkdirSync(dir, { recursive: true });
    const script = path.join(dir, 'kriya-native.sh');
    const mark = path.join(ROOT, 'ran');
    fs.writeFileSync(script, `#!/bin/sh\necho "ran $1 from $0" > '${mark}'\n`);
    const run = (sum: string) => spawnSync('sh', ['-c', ls.VERIFIED_SUDO_SH, 'kriya', script, sum, 'sandbox-enable'], { encoding: 'utf8' });
    const ok = run(sha(script));
    assert.equal(ok.status, 0, ok.stderr);
    const ran = fs.readFileSync(mark, 'utf8');
    assert.match(ran, /^ran sandbox-enable from \//);
    assert.ok(!ran.includes(dir), 'the copy ran, not the file in the user’s folder');
    fs.rmSync(mark);
    const shown = sha(script);
    fs.appendFileSync(script, 'echo swapped\n'); // changed after the command was shown
    const bad = run(shown);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /changed after Kriya showed this command, so it was not run/);
    assert.equal(fs.existsSync(mark), false);
  });
});

describe('NAT-LNX3 D2: the .deb’s menu entry and icon are 0644 whatever the umask', { skip: linux || (spawnSync('sh', ['-c', 'command -v dpkg-deb'], { encoding: 'utf8' }).status !== 0 && 'no dpkg-deb') }, () => {
  test('build_deb under umask 002 → 0644 .desktop and icon', () => {
    const root = path.join(ROOT, 'app-root');
    fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(root, 'kriya-one'), '#!/bin/sh\n', { mode: 0o755 });
    const out = path.join(ROOT, 'kriya-one_test.deb');
    const pkg = path.join(REPO, 'scripts', 'package-linux-native.sh');
    // The script's functions without its main (it runs `main "$@"` last), from a shell whose umask is 002.
    const sh = `umask 002; source <(sed '$d' '${pkg}'); REPO='${REPO}'; VERSION=0.5.2-dev.1; ARCH=arm64; build_deb '${root}' '${out}'`;
    const b = spawnSync('bash', ['-c', sh], { encoding: 'utf8', env: { ...process.env, TMPDIR: ROOT } });
    assert.equal(b.status, 0, b.stderr + b.stdout);
    const list = spawnSync('dpkg-deb', ['-c', out], { encoding: 'utf8' }).stdout;
    for (const f of ['./usr/share/applications/kriya-one.desktop', './usr/share/icons/hicolor/512x512/apps/kriya-one.png']) {
      const line = list.split('\n').find((l) => l.endsWith(f)) ?? '';
      assert.match(line, /^-rw-r--r-- root\/root/, `${f}: ${line}`);
    }
    // the package's own ./ (mktemp -d makes the stage 0700): 0755, as dpkg expects of / (Desk gate, 0.5.7 RC)
    const top = list.split('\n').find((l) => / \.\/$/.test(l)) ?? '';
    assert.match(top, /^drwxr-xr-x root\/root/, `./: ${top}`);
  });

  test('the AppImage’s own menu entry and icon (desktop/lib.mjs) are 0644 even over an older 0664 copy', async () => {
    // @ts-expect-error: a plain .mjs module, no types
    const lib = await import('../desktop/lib.mjs');
    const home = path.join(ROOT, 'aihome');
    const entry = path.join(home, '.local', 'share', 'applications', 'kriya-one.desktop');
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, '[Desktop Entry]\nX-Kriya-AppImage=1\n', { mode: 0o664 });
    fs.chmodSync(entry, 0o664);
    const icon = path.join(ROOT, 'icon-src.png');
    fs.writeFileSync(icon, 'png');
    fs.chmodSync(icon, 0o664);
    assert.equal(lib.integrateAppImage({ appImage: '/home/u/Kriya-One.AppImage', iconSrc: icon, version: '0.5.2', env: {}, home, systemDirs: [] }), 'written');
    assert.equal(fs.statSync(entry).mode & 0o777, 0o644);
    assert.equal(fs.statSync(path.join(home, '.local', 'share', 'icons', 'hicolor', '512x512', 'apps', 'kriya-one.png')).mode & 0o777, 0o644);
  });
});
