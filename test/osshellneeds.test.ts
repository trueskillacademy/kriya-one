import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { appEnv, needsOf, type NeedsLook } from '../server/osshellneeds.ts';

// What a native app needs from the computer itself (server/osshellneeds.ts): said before an app is made. Every computer
// here is played.

const LIBS = (arch: string, ...names: string[]) => `3 libs found in cache\n${names.map((n) => `\t${n} (libc6,${arch}) => /usr/lib/${n}`).join('\n')}\n`;
const ALL = ['libwebkit2gtk-4.1.so.0', 'libgtk-3.so.0', 'libasound.so.2'];
const linux = (o: Partial<NeedsLook>): NeedsLook => ({ platform: 'linux', arch: 'x64', glibc: () => '2.39', osRelease: () => 'ID=ubuntu\nVERSION_CODENAME=noble\n', run: () => LIBS('x86-64', ...ALL), ...o });

describe('Linux', () => {
  test('everything is there: nothing is said', () => {
    assert.equal(needsOf(linux({})), null);
    assert.equal(needsOf(linux({ arch: 'arm64', run: () => LIBS('AArch64', ...ALL) })), null);
  });
  test('no WebKitGTK 4.1: in plain words, with the package and the command of this Linux', () => {
    for (const [release, pkg, command] of [
      ['ID=ubuntu\nVERSION_CODENAME=noble', 'libwebkit2gtk-4.1-0', 'sudo apt install libwebkit2gtk-4.1-0'],
      ['ID=linuxmint\nID_LIKE="ubuntu debian"', 'libwebkit2gtk-4.1-0', 'sudo apt install libwebkit2gtk-4.1-0'],
      ['ID=fedora', 'webkit2gtk4.1', 'sudo dnf install webkit2gtk4.1'],
      ['ID=manjaro\nID_LIKE=arch', 'webkit2gtk-4.1', 'sudo pacman -S webkit2gtk-4.1'],
      ['ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"', 'libwebkit2gtk-4_1-0', 'sudo zypper install libwebkit2gtk-4_1-0'],
    ]) {
      const n = needsOf(linux({ osRelease: () => release!, run: () => LIBS('x86-64', 'libgtk-3.so.0', 'libasound.so.2') }))!;
      assert.match(n.text, /WebKitGTK 4\.1/);
      assert.ok(n.text.includes(pkg!), n.text);
      assert.deepEqual([n.command, n.url], [command, null]);
    }
  });
  test('a Linux Kriya does not know: no made-up command', () => {
    const n = needsOf(linux({ osRelease: () => 'ID=other', run: () => LIBS('x86-64', 'libgtk-3.so.0') }))!;
    assert.match(n.text, /WebKitGTK 4\.1 and ALSA/);
    assert.equal(n.command, null);
  });
  test('the sound library: its package has another name on newer Debian and Ubuntu', () => {
    const only = { run: () => LIBS('x86-64', 'libwebkit2gtk-4.1.so.0', 'libgtk-3.so.0') };
    assert.equal(needsOf(linux(only))!.command, 'sudo apt install libasound2t64');
    for (const c of ['jammy', 'bookworm']) assert.equal(needsOf(linux({ ...only, osRelease: () => `ID=x\nID_LIKE=debian\nVERSION_CODENAME=${c}` }))!.command, 'sudo apt install libasound2');
  });
  test('a library for another kind of processor does not count, nor one with a longer name', () => {
    assert.ok(needsOf(linux({ run: () => LIBS('i386', ...ALL) })));
    assert.ok(needsOf(linux({ run: () => LIBS('x86-64', 'libwebkit2gtk-4.1.so.0.19', 'libgtk-3.so.0', 'libasound.so.2') })));
  });
  test('an older Linux than the program is for, or one without glibc', () => {
    for (const v of ['2.31', undefined]) assert.match(needsOf(linux({ glibc: () => v }))!.text, /Ubuntu 22\.04/);
    assert.equal(needsOf(linux({ glibc: () => '2.35' })), null);
  });
  test('the list of libraries can’t be had: no app is refused for it', () => assert.equal(needsOf(linux({ run: () => null })), null));
});

describe('Windows', () => {
  const win = (run: NeedsLook['run']): NeedsLook => ({ platform: 'win32', arch: 'x64', run });
  const answer = (pv: string) => `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\X\r\n    pv    REG_SZ    ${pv}\r\n\r\n`;
  test('WebView2 for everybody or for this person only', () => {
    assert.equal(needsOf(win((_f, a) => (a[1]!.startsWith('HKLM') ? answer('143.0.1.2') : ''))), null);
    assert.equal(needsOf(win((_f, a) => (a[1]!.startsWith('HKCU') ? answer('143.0.1.2') : ''))), null);
  });
  test('missing, or taken away again: said, with Microsoft’s own page', () => {
    for (const a of ['', answer('0.0.0.0')]) {
      const n = needsOf(win(() => a))!;
      assert.match(n.text, /WebView2/);
      assert.match(n.url!, /^https:\/\/developer\.microsoft\.com\//);
    }
  });
  test('Windows does not say: no app is refused for it', () => assert.equal(needsOf(win(() => null)), null));
});
test('a Mac has all it needs', () => assert.equal(needsOf({ platform: 'darwin', arch: 'arm64', run: () => assert.fail('asked') }), null));

describe('what a started app is given', () => {
  const secret = { PATH: '/bin', HOME: '/home/a b', LANG: 'de_DE.UTF-8', UPA_TOKEN: 'x', ANTHROPIC_API_KEY: 'x', NODE_OPTIONS: 'x', XDG_DATA_HOME: '/d' };
  test('the person’s session, and nothing of Kriya’s own', () => {
    assert.deepEqual(appEnv({ platform: 'linux', env: { ...secret, DISPLAY: ':1' }, run: () => assert.fail('asked') }), { PATH: '/bin', HOME: '/home/a b', LANG: 'de_DE.UTF-8', XDG_DATA_HOME: '/d', DISPLAY: ':1' });
    assert.deepEqual(appEnv({ platform: 'win32', env: { Path: 'C:\\x', LocalAppData: 'C:\\Users\\A B\\AppData\\Local', UPA_TOKEN: 'x', SystemRoot: 'C:\\Windows' }, run: () => null }), { Path: 'C:\\x', LocalAppData: 'C:\\Users\\A B\\AppData\\Local', SystemRoot: 'C:\\Windows' });
  });
  test('Kriya runs as a service: the screen is the one of the person’s own session', () => {
    const e = appEnv({ platform: 'linux', env: secret, run: () => 'DISPLAY=:0\nWAYLAND_DISPLAY=wayland-0\nXAUTHORITY=/run/x\nSOME_TOKEN=x\n' })!;
    assert.deepEqual([e.DISPLAY, e.WAYLAND_DISPLAY, e.XAUTHORITY, e.SOME_TOKEN], [':0', 'wayland-0', '/run/x', undefined]);
  });
  test('no screen at all', () => {
    assert.equal(appEnv({ platform: 'linux', env: secret, run: () => 'LANG=C\n' }), null);
    assert.equal(appEnv({ platform: 'linux', env: secret, run: () => null }), null);
  });
});

test('asking this computer does not look up the server’s connections: that held Kriya up for 3 to 5 seconds', { skip: process.platform !== 'linux' && 'Linux only' }, async () => {
  const report = process.report as NodeJS.ProcessReport & { excludeNetwork: boolean };
  const get = report.getReport;
  const without: boolean[] = [];
  report.getReport = ((...a: []) => (without.push(report.excludeNetwork), get.apply(report, a))) as typeof get;
  const was = report.excludeNetwork;
  try {
    const fresh: typeof import('../server/osshellneeds.ts') = await import(`../server/osshellneeds.ts?${Date.now()}`);
    fresh.needsHere();
  } finally {
    report.getReport = get;
  }
  assert.deepEqual(without, [true]);
  assert.equal(report.excludeNetwork, was, 'Kriya’s own reports stay as they are');
});
