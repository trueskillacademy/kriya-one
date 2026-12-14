// NAT-LNX1 · Ubuntu 24.04+ blocks Kriya's Linux sandbox (kernel.apparmor_restrict_unprivileged_userns=1).
// Detection (the sysctl, an AppArmor profile that allows Kriya's bwrap, the real bwrap probe), the narrow profile
// Kriya installs for its own root-owned bwrap copy, and kriya-native.sh sandbox-enable / sandbox-disable /
// sandbox-setup (the install's one-time offer). Error texts are the REAL ones captured on an Ubuntu 24.04.5 machine
// (Ubuntu 24.04.5, bubblewrap 0.9.0-1ubuntu0.1, sysctl = 1, no profile):
//   bwrap --ro-bind / / true                 → "bwrap: setting up uid map: Permission denied"
//   bwrap --unshare-net --ro-bind / / true   → "bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted"
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NATIVE_SH = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
const ls = await import('../server/linuxsandbox.ts');
const ng = await import('../server/nativeguard.ts');

const REAL_UID_MAP = 'bwrap: setting up uid map: Permission denied';
// The sudo command: plain for a root-owned script, else the copy-and-check form (NAT-LNX3 D4; a checkout is user-owned).
const SUDO_RE = (action: string, anchored = false) => new RegExp(`${anchored ? '^' : ''}sudo sh (?:-c '[^\\n]*' kriya )?'[^'\\n]*kriya-native\\.sh'(?: [0-9a-f]{64})? ${action}${anchored ? '$' : ''}`);
const NATIVE_SUM = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'deploy', 'one', 'kriya-native.sh'))).digest('hex');
const REAL_RTM_NEWADDR = 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted';

const ROOT = tmpDir('kriya-nat-lnx1-');
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** A sandbox root (KRIYA_SANDBOX_ROOT) with the sysctl file, an apparmor.d folder and optional profiles. */
function sandboxRoot(name: string, opts: { sysctl?: string | null; profiles?: Record<string, string> } = {}): string {
  const r = path.join(ROOT, name);
  fs.mkdirSync(path.join(r, 'proc', 'sys', 'kernel'), { recursive: true });
  fs.mkdirSync(path.join(r, 'etc', 'apparmor.d', 'abstractions'), { recursive: true });
  if (opts.sysctl !== null) fs.writeFileSync(path.join(r, 'proc', 'sys', 'kernel', 'apparmor_restrict_unprivileged_userns'), opts.sysctl ?? '1\n');
  for (const [f, text] of Object.entries(opts.profiles ?? {})) fs.writeFileSync(path.join(r, 'etc', 'apparmor.d', f), text);
  return r;
}

/** A fake bwrap that fails exactly like that machine's (or succeeds once `<root>/fixed` exists). */
function fakeBwrap(name: string, error = REAL_UID_MAP): { bin: string; fixed: string } {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, 'bwrap');
  const fixed = path.join(dir, 'fixed');
  fs.writeFileSync(bin, `#!/bin/sh\nif [ -f '${fixed}' ]; then exit 0; fi\necho '${error}' >&2\nexit 1\n`, { mode: 0o755 });
  return { bin, fixed };
}

// Ubuntu's own profile for the system bwrap (apparmor 4.0.1 extra-profiles/bwrap-userns-restrict, abridged).
const UBUNTU_BWRAP_PROFILE = `abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(attach_disconnected,mediate_deleted) {
  allow capability,
  allow file rwlkm /{**,},
  allow userns,
  allow px /** -> unpriv_bwrap,
  include if exists <local/bwrap>
}
`;

describe('NAT-LNX1 detection', () => {
  test('the sysctl: 1, 0, and absent (not an AppArmor userns kernel)', () => {
    assert.equal(ls.readUsernsRestriction({ KRIYA_SANDBOX_ROOT: sandboxRoot('sys1', { sysctl: '1\n' }) }), 1);
    assert.equal(ls.readUsernsRestriction({ KRIYA_SANDBOX_ROOT: sandboxRoot('sys0', { sysctl: '0\n' }) }), 0);
    assert.equal(ls.readUsernsRestriction({ KRIYA_SANDBOX_ROOT: sandboxRoot('sysnone', { sysctl: null }) }), null);
  });

  test('the real bwrap errors from Ubuntu 24.04 read as a user-namespace denial; other failures do not', () => {
    assert.equal(ls.isUsernsDenied(REAL_UID_MAP), true);
    assert.equal(ls.isUsernsDenied(REAL_RTM_NEWADDR), true);
    assert.equal(ls.isUsernsDenied('bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces.'), true);
    assert.equal(ls.isUsernsDenied('bwrap: Creating new namespace failed: Operation not permitted'), true);
    assert.equal(ls.isUsernsDenied("bwrap: Can't find source path /nope: No such file or directory"), false);
    assert.equal(ls.isUsernsDenied(''), false);
  });

  test('an AppArmor profile that allows a bwrap: Kriya’s, Ubuntu’s, none, one without userns, comments', () => {
    const r = sandboxRoot('profiles', {
      profiles: {
        'kriya-bwrap': ls.apparmorProfileText(),
        'bwrap-userns-restrict': UBUNTU_BWRAP_PROFILE,
        'no-userns': 'abi <abi/4.0>,\nprofile other /opt/x/bwrap flags=(unconfined) {\n  network,\n}\n',
        commented: '# profile old /opt/old/bwrap flags=(unconfined) {\n#  userns,\n# }\n',
      },
    });
    const dir = path.join(r, 'etc', 'apparmor.d');
    assert.deepEqual(ls.findAllowingProfile(ls.KRIYA_BWRAP, dir), { file: path.join(dir, 'kriya-bwrap'), name: 'kriya-bwrap' });
    assert.deepEqual(ls.findAllowingProfile('/usr/bin/bwrap', dir), { file: path.join(dir, 'bwrap-userns-restrict'), name: 'bwrap' });
    assert.equal(ls.findAllowingProfile('/opt/x/bwrap', dir), null, 'a profile without userns does not allow it');
    assert.equal(ls.findAllowingProfile('/opt/old/bwrap', dir), null, 'commented-out profiles are ignored');
    assert.equal(ls.findAllowingProfile('/usr/local/bin/bwrap', dir), null);
    assert.equal(ls.findAllowingProfile('/usr/bin/bwrap', path.join(ROOT, 'no-such-dir')), null);
  });

  test('the diagnosis: restricted, profile written but not loaded, blocked otherwise, usable, missing', () => {
    const base = { bwrapPath: '/usr/bin/bwrap', kriyaBwrap: 'absent' as const, appRoot: '/home/u/Kriya/app/0.5.0' };
    const restricted = ls.diagnoseLinuxSandbox({ ...base, sysctl: 1, profile: null, probe: { state: 'blocked', detail: REAL_UID_MAP } });
    assert.equal(restricted.state, 'userns-restricted');
    assert.equal(restricted.command, "sudo sh '/home/u/Kriya/app/0.5.0/deploy/one/kriya-native.sh' sandbox-enable");
    assert.match(restricted.why, /Ubuntu 24\.04/);
    assert.match(restricted.why, /kernel\.apparmor_restrict_unprivileged_userns = 1/);
    assert.ok(restricted.stillWorks.length >= 2);
    assert.equal(restricted.probeError, REAL_UID_MAP);

    const notLoaded = ls.diagnoseLinuxSandbox({ ...base, bwrapPath: ls.KRIYA_BWRAP, kriyaBwrap: 'installed', sysctl: 1, profile: { file: '/etc/apparmor.d/kriya-bwrap', name: 'kriya-bwrap' }, probe: { state: 'blocked', detail: REAL_RTM_NEWADDR } });
    assert.equal(notLoaded.state, 'profile-not-loaded');
    assert.match(notLoaded.command, /sandbox-enable/);
    assert.match(notLoaded.why, /not loaded/);

    const other = ls.diagnoseLinuxSandbox({ ...base, sysctl: 0, profile: null, probe: { state: 'blocked', detail: "bwrap: Can't mount proc on /newroot/proc: Operation not permitted" } });
    assert.equal(other.state, 'blocked');
    assert.equal(other.command, '', 'no AppArmor command when the AppArmor restriction is not the cause');

    assert.equal(ls.diagnoseLinuxSandbox({ ...base, sysctl: 1, profile: null, probe: { state: 'usable', detail: '' } }).state, 'ok');
    assert.equal(ls.diagnoseLinuxSandbox({ ...base, bwrapPath: '', sysctl: 1, profile: null, probe: { state: 'missing', detail: 'bwrap not found on PATH' } }).state, 'missing');
  });

  test('Kriya’s bwrap copy is used only when root-owned and not writable by others (its profile attaches by path)', () => {
    const st = (uid: number, mode: number) => ({ uid, mode: 0o100000 | mode, isFile: () => true }) as unknown as fs.Stats;
    const dirSt = (uid: number, mode: number) => ({ uid, mode: 0o040000 | mode, isFile: () => false }) as unknown as fs.Stats;
    const statOf = (f: fs.Stats, d: fs.Stats) => (p: string) => (p === ls.KRIYA_BWRAP ? f : d);
    assert.equal(ls.kriyaBwrapState(ls.KRIYA_BWRAP, statOf(st(0, 0o755), dirSt(0, 0o755))), 'installed');
    assert.equal(ls.kriyaBwrapState(ls.KRIYA_BWRAP, statOf(st(1000, 0o755), dirSt(0, 0o755))), 'untrusted');
    assert.equal(ls.kriyaBwrapState(ls.KRIYA_BWRAP, statOf(st(0, 0o777), dirSt(0, 0o755))), 'untrusted');
    assert.equal(ls.kriyaBwrapState(ls.KRIYA_BWRAP, statOf(st(0, 0o755), dirSt(1000, 0o755))), 'untrusted', 'a user-owned folder could swap the file');
    assert.equal(ls.kriyaBwrapState(ls.KRIYA_BWRAP, () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }), 'absent');
  });
});

describe('NAT-LNX1 which bwrap Kriya runs', () => {
  test('a user-owned copy is ignored on the host; inside Kriya’s bwrap (root shows as nobody) the copy the outer guard ran is used', { skip: process.platform !== 'linux' && 'Linux only' }, () => {
    const r = sandboxRoot('which');
    const copy = path.join(r, 'usr', 'local', 'libexec', 'kriya-one', 'bwrap');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, '#!/bin/sh\n', { mode: 0o755 });
    const pathBwrap = fakeBwrap('which-path').bin;
    const env = { KRIYA_SANDBOX_ROOT: r, PATH: path.dirname(pathBwrap) };
    assert.equal(ng.bwrapBin(env), pathBwrap, 'host: not root-owned → not trusted');
    assert.equal(ng.bwrapBin({ ...env, KRIYA_NATIVE_GUARD: 'bwrap' }), copy, 'nested: the outer guard’s copy');
    assert.equal(ng.bwrapBin({ ...env, KRIYA_NATIVE_BWRAP: '/x/bwrap' }), '/x/bwrap', 'the explicit override wins');
  });
});

describe('NAT-LNX1 the AppArmor profile', () => {
  test('its content: abi 4.0, only Kriya’s bwrap, unconfined + userns, nothing else', () => {
    const t = ls.apparmorProfileText();
    assert.match(t, /^abi <abi\/4\.0>,$/m);
    assert.match(t, /^include <tunables\/global>$/m);
    assert.match(t, /^profile kriya-bwrap \/usr\/local\/libexec\/kriya-one\/bwrap flags=\(unconfined\) \{$/m);
    assert.match(t, /^ {2}userns,$/m);
    assert.match(t, /^ {2}include if exists <local\/kriya-bwrap>$/m);
    const rules = t.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
    assert.deepEqual(rules, ['abi <abi/4.0>,', 'include <tunables/global>', 'profile kriya-bwrap /usr/local/libexec/kriya-one/bwrap flags=(unconfined) {', '  userns,', '  include if exists <local/kriya-bwrap>', '}']);
    assert.doesNotMatch(t, /\/usr\/bin\/bwrap/, 'never the system bwrap');
  });

  test('apparmor_parser accepts it (parse and compile only, no kernel load)', { skip: !fs.existsSync('/usr/sbin/apparmor_parser') && 'no apparmor_parser here' }, () => {
    const f = path.join(ROOT, 'kriya-bwrap.parse');
    fs.writeFileSync(f, ls.apparmorProfileText());
    const r = spawnSync('/usr/sbin/apparmor_parser', ['-Q', '-K', '-T', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
});

describe('NAT-LNX1 the Linux guard reports it (fail closed, the exact step)', () => {
  test('sysctl 1 + no profile + Ubuntu 24.04’s bwrap error → unavailable, the sandbox-enable step, never unguarded', { skip: process.platform !== 'linux' && 'Linux only' }, () => {
    const r = sandboxRoot('guard', { sysctl: '1\n' });
    const fb = fakeBwrap('guard-bin');
    const env = { ...process.env, KRIYA_SANDBOX_ROOT: r, KRIYA_NATIVE_BWRAP: fb.bin, KRIYA_NATIVE_GUARD: '' };
    const caps = ng.nativeGuardStatus(true, env);
    assert.equal(caps.available, false);
    assert.equal(caps.bwrap, 'blocked');
    assert.equal(caps.linux?.state, 'userns-restricted');
    assert.equal(caps.linux?.sysctl, 1);
    assert.equal(caps.linux?.profile, null);
    assert.equal(caps.linux?.probeError, REAL_UID_MAP);
    assert.match(caps.hint, SUDO_RE('sandbox-enable', true));
    assert.match(caps.reason, /Ubuntu/);
    assert.throws(() => ng.requireNativeGuard(env, caps), (e: Error) => e.name === 'NativeGuardUnavailableError' && /sandbox-enable/.test(e.message));
    // Check again after the fix: the same probe now works.
    fs.writeFileSync(fb.fixed, '');
    const again = ng.nativeGuardStatus(true, env);
    assert.equal(again.available, true);
    assert.equal(again.linux?.state, 'ok');
  });

  test('a profile on disk that still does not let bwrap in → profile-not-loaded', { skip: process.platform !== 'linux' && 'Linux only' }, () => {
    const fb = fakeBwrap('notloaded-bin', REAL_RTM_NEWADDR);
    const r = sandboxRoot('notloaded', { sysctl: '1\n', profiles: { 'kriya-bwrap': ls.apparmorProfileText(fb.bin) } });
    const caps = ng.nativeGuardStatus(true, { ...process.env, KRIYA_SANDBOX_ROOT: r, KRIYA_NATIVE_BWRAP: fb.bin });
    assert.equal(caps.linux?.state, 'profile-not-loaded');
    assert.equal(caps.linux?.profile?.name, 'kriya-bwrap');
  });
});

// ---------------------------------------------------------------- kriya-native.sh: the installer's side

// setsid: no controlling terminal, so the script can never stop to ask (as under `curl | sh` with no terminal).
const SETSID = ['/usr/bin/setsid', '/bin/setsid'].find((f) => fs.existsSync(f));
function native(args: string[], env: Record<string, string> = {}) {
  const [cmd, pre] = SETSID ? [SETSID, ['-w', 'sh']] : ['sh', []];
  return spawnSync(cmd, [...pre, NATIVE_SH, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(ROOT, 'home'), ...env }, timeout: 30_000 });
}

describe('NAT-LNX1 kriya-native.sh sandbox-enable / sandbox-disable / sandbox-setup', { skip: process.platform !== 'linux' && 'Linux only' }, () => {
  test('sandbox-enable without root refuses and names the exact sudo command', () => {
    if (process.getuid?.() === 0) return;
    const r = native(['sandbox-enable']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /needs root once/);
    assert.match(r.stderr, SUDO_RE('sandbox-enable'));
  });

  test('sandbox-enable (staged root): Kriya’s bwrap copy + the same profile, parsed; idempotent; sandbox-disable removes both', () => {
    const r = sandboxRoot('stage', { sysctl: '1\n' });
    const src = fakeBwrap('stage-src').bin;
    const env = { KRIYA_SANDBOX_ROOT: r, KRIYA_SANDBOX_BWRAP_SRC: src };
    const profile = path.join(r, 'etc', 'apparmor.d', 'kriya-bwrap');
    const copy = path.join(r, 'usr', 'local', 'libexec', 'kriya-one', 'bwrap');

    const one = native(['sandbox-enable'], env);
    assert.equal(one.status, 0, one.stderr + one.stdout);
    assert.equal(fs.readFileSync(profile, 'utf8'), ls.apparmorProfileText(), 'the shell writes the profile the server expects');
    assert.deepEqual(fs.readFileSync(copy), fs.readFileSync(src));
    assert.equal(fs.statSync(copy).mode & 0o777, 0o755);
    assert.match(one.stdout, /apparmor_parser/);
    const m1 = fs.statSync(profile).mtimeMs;

    const two = native(['sandbox-enable'], env);
    assert.equal(two.status, 0, two.stderr);
    assert.match(two.stdout, /already/i);
    assert.equal(fs.statSync(profile).mtimeMs, m1, 'unchanged profile is not rewritten');

    const off = native(['sandbox-disable'], env);
    assert.equal(off.status, 0, off.stderr);
    assert.equal(fs.existsSync(profile), false);
    assert.equal(fs.existsSync(copy), false);
    assert.equal(native(['sandbox-disable'], env).status, 0, 'disable is idempotent');
  });

  test('sandbox-enable on a kernel without the restriction: nothing to do', () => {
    const r = sandboxRoot('nosysctl', { sysctl: null });
    const out = native(['sandbox-enable'], { KRIYA_SANDBOX_ROOT: r, KRIYA_SANDBOX_BWRAP_SRC: fakeBwrap('nosysctl-src').bin });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /nothing to do/i);
    assert.equal(fs.existsSync(path.join(r, 'etc', 'apparmor.d', 'kriya-bwrap')), false);
  });

  test('sandbox-setup (what install runs): blocked → explains why, shows the command; asks before sudo, never silently', () => {
    const r = sandboxRoot('offer', { sysctl: '1\n' });
    const fb = fakeBwrap('offer-bin');
    const sudoLog = path.join(ROOT, 'offer-sudo.log');
    const fakeSudoDir = path.join(ROOT, 'offer-sudo');
    fs.mkdirSync(fakeSudoDir, { recursive: true });
    fs.writeFileSync(path.join(fakeSudoDir, 'sudo'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${sudoLog}'\n`, { mode: 0o755 });
    const PATH = `${fakeSudoDir}:${process.env.PATH}`;
    const base = { KRIYA_SANDBOX_ROOT: r, KRIYA_NATIVE_BWRAP: fb.bin, PATH };

    const no = native(['sandbox-setup'], { ...base, KRIYA_SANDBOX_ENABLE: 'no' });
    assert.equal(no.status, 0, no.stderr);
    assert.match(no.stdout, /apparmor_restrict_unprivileged_userns/);
    assert.match(no.stdout, /setting up uid map: Permission denied/);
    assert.match(no.stdout, SUDO_RE('sandbox-enable'));
    assert.match(no.stdout, /\/usr\/local\/libexec\/kriya-one\/bwrap/);
    assert.equal(fs.existsSync(sudoLog), false, 'no answer → no sudo');

    const noTty = native(['sandbox-setup'], { ...base, KRIYA_SANDBOX_ENABLE: '' });
    assert.equal(noTty.status, 0);
    assert.equal(fs.existsSync(sudoLog), false, 'nobody to ask (no terminal) → no sudo');

    const yes = native(['sandbox-setup'], { ...base, KRIYA_SANDBOX_ENABLE: 'yes' });
    assert.equal(yes.status, 0, yes.stderr);
    const args = fs.readFileSync(sudoLog, 'utf8').trim().split('\n');
    assert.deepEqual(args.slice(-3), [NATIVE_SH, NATIVE_SUM, 'sandbox-enable'], 'a user-owned script: root runs a checked copy (NAT-LNX3 D4)');

    fs.writeFileSync(fb.fixed, '');
    fs.rmSync(sudoLog);
    const ok = native(['sandbox-setup'], { ...base, KRIYA_SANDBOX_ENABLE: 'yes' });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /sandbox works/i);
    assert.equal(fs.existsSync(sudoLog), false, 'nothing to fix → no sudo');
  });

  test('sandbox-status reports the sysctl, the bwrap in use, Kriya’s profile and the probe', () => {
    const r = sandboxRoot('status', { sysctl: '1\n' });
    const fb = fakeBwrap('status-bin', REAL_RTM_NEWADDR);
    const out = native(['sandbox-status'], { KRIYA_SANDBOX_ROOT: r, KRIYA_NATIVE_BWRAP: fb.bin });
    assert.equal(out.status, 1, 'blocked → exit 1');
    assert.match(out.stdout, /kernel\.apparmor_restrict_unprivileged_userns = 1/);
    assert.match(out.stdout, new RegExp(`bwrap: ${fb.bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(out.stdout, /profile: none/);
    assert.match(out.stdout, /Failed RTM_NEWADDR/);
  });

  test('uninstall: the last instance offers sandbox-disable (asked, never silent); another instance keeps it', () => {
    const r = sandboxRoot('uninst', { sysctl: '1\n', profiles: { 'kriya-bwrap': ls.apparmorProfileText() } });
    const kdir = path.join(ROOT, 'uninst-kriya');
    // A test-only instance name: uninstall stops tmux servers by name, never touch this computer's real "assistant".
    fs.mkdirSync(path.join(kdir, 'lnx1-uninst'), { recursive: true });
    fs.writeFileSync(path.join(kdir, 'lnx1-uninst', 'kriya-one.env'), 'KRIYA_ONE_PORT=18810\n');
    const env = { KRIYA_SANDBOX_ROOT: r, KRIYA_SANDBOX_DISABLE: 'no', KRIYA_DIR: kdir, KRIYA_NATIVE_OS: 'Linux' };
    fs.mkdirSync(path.join(kdir, 'other'), { recursive: true });
    fs.writeFileSync(path.join(kdir, 'other', 'kriya-one.env'), 'KRIYA_ONE_PORT=18811\n');
    const keep = native(['uninstall', '--no-systemd', '--name', 'lnx1-uninst', '--data', kdir, '--app-root', REPO], env);
    assert.equal(keep.status, 0, keep.stderr);
    assert.match(keep.stdout, /kept for your other Kriya One instances/);
    fs.rmSync(path.join(kdir, 'other'), { recursive: true });
    const last = native(['uninstall', '--no-systemd', '--name', 'lnx1-uninst', '--data', kdir, '--app-root', REPO], env);
    assert.equal(last.status, 0, last.stderr);
    assert.match(last.stdout, SUDO_RE('sandbox-disable'));
    assert.equal(fs.existsSync(path.join(r, 'etc', 'apparmor.d', 'kriya-bwrap')), true, 'not removed without the user saying yes');
  });
});
