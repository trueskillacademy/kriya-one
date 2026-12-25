// NAT-UPG3 Part 1: the app is replaced while its shell still runs. NAT-UPG2 restarts an old BACKEND when a shell starts;
// it did not cover a shell that is STILL RUNNING from the replaced copy (window closed, or open, no Cmd+Q). Opening the
// app again then only focuses that old shell (macOS activates the running app by its bundle id; a second launch only
// reaches it through the single-instance lock), so no check ran and the person stayed on the old version.
//
// The fix (desktop/lib.mjs installRoot / installStamp / replaceWatcher / relaunchPlan / waitForTurn, wired in
// desktop/main.mjs): the shell watches the install it runs from (the .app's inode, Info.plist, Resources/kriya/BUILD_ID;
// on Windows {app}\app\BUILD_ID), on activate / second-instance / focus and every minute. A complete, settled other copy
// → "Kriya One was updated to <v> · restarting…", a reply in progress is waited for, app.relaunch + app.exit from the
// new copy. The fixtures are the packaged layout: Info.plist is written by the packager's own write_info_plist.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const ROOT = tmpDir('kriya-upg3-p1-');
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

/** Info.plist exactly as scripts/package-macos-native.sh writes it (its xml_escape + write_info_plist, run by bash). */
function realInfoPlist(version: string, arch = 'arm64'): string {
  const src = read('scripts', 'package-macos-native.sh');
  const fn = (name: string) => {
    const m = src.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'));
    assert.ok(m, `package-macos-native.sh has ${name}()`);
    return m[0];
  };
  const out = path.join(ROOT, `Info-${version}-${Math.random().toString(36).slice(2)}.plist`);
  const r = spawnSync('bash', ['-c', `${fn('xml_escape')}\n${fn('write_info_plist')}\nwrite_info_plist "$1"`, 'x', out], { encoding: 'utf8', env: { ...process.env, VERSION: version, ARCH: arch, APP_NAME: 'Kriya One', BUNDLE_ID: 'in.getkriya.one' } }); // the release flavour's names (NAT-TEST1 --flavor)
  assert.equal(r.status, 0, r.stderr);
  return fs.readFileSync(out, 'utf8');
}

/** A Kriya One.app with the files the shell needs, in the packaged layout. */
function fakeBundle(app: string, { version, build, partial = false }: { version: string; build: string; partial?: boolean }) {
  const c = path.join(app, 'Contents');
  fs.mkdirSync(path.join(c, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(c, 'Resources', 'app'), { recursive: true });
  fs.mkdirSync(path.join(c, 'Resources', 'kriya', 'server'), { recursive: true });
  fs.writeFileSync(path.join(c, 'Info.plist'), realInfoPlist(version));
  fs.writeFileSync(path.join(c, 'MacOS', 'KriyaOne'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(c, 'Resources', 'app', 'main.mjs'), '');
  fs.writeFileSync(path.join(c, 'Resources', 'kriya', 'package.json'), JSON.stringify({ version }));
  if (partial) return app; // Finder is still copying: no server, no BUILD_ID yet
  fs.writeFileSync(path.join(c, 'Resources', 'kriya', 'server', 'main.ts'), '');
  fs.writeFileSync(path.join(c, 'Resources', 'kriya', 'BUILD_ID'), `${build}\n`);
  return app;
}

function clock() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), tick: (ms: number) => void (t += ms) };
}

const B1 = '0.5.0+4cf8402a1b2c.20261212T101500Z';
const B2 = '0.5.1+9f00c0ffee12.20261212T121500Z';

describe('NAT-UPG3 where the shell runs from', () => {
  test('installRoot: the .app (macOS, from the executable), {app} (Windows), the app folder (Linux)', () => {
    assert.equal(lib.installRoot({ platform: 'darwin', execPath: '/Applications/Kriya One.app/Contents/MacOS/KriyaOne', appRoot: '' }), '/Applications/Kriya One.app');
    assert.equal(lib.installRoot({ platform: 'darwin', execPath: '/usr/local/bin/electron', appRoot: '/Users/a/Applications/Kriya One.app/Contents/Resources/kriya' }), '/Users/a/Applications/Kriya One.app');
    assert.equal(lib.installRoot({ platform: 'win32', appRoot: 'C:\\Users\\a\\AppData\\Local\\Kriya\\One\\app' }), 'C:\\Users\\a\\AppData\\Local\\Kriya\\One');
    assert.equal(lib.installRoot({ platform: 'linux', appRoot: '/opt/kriya-one' }), '/opt/kriya-one');
  });

  test('plistString reads the packager\'s real Info.plist', () => {
    const xml = realInfoPlist('0.5.1');
    assert.equal(lib.plistString(xml, 'CFBundleShortVersionString'), '0.5.1');
    assert.equal(lib.plistString(xml, 'CFBundleVersion'), '0.5.1');
    assert.equal(lib.plistString(xml, 'CFBundleExecutable'), 'KriyaOne');
    assert.equal(lib.plistString(xml, 'CFBundleIdentifier'), 'in.getkriya.one');
    assert.equal(lib.plistString(xml, 'NoSuchKey'), '');
  });

  test('installStamp of a packaged-layout bundle: version, build, inode, complete', () => {
    const app = fakeBundle(path.join(ROOT, 'stamp', 'Kriya One.app'), { version: '0.5.0', build: B1 });
    const s = lib.installStamp(app, { platform: 'darwin' });
    assert.equal(s.version, '0.5.0');
    assert.equal(s.build, B1);
    assert.equal(s.complete, true);
    assert.equal(s.busy, false);
    assert.equal(s.exec, path.join(app, 'Contents', 'MacOS', 'KriyaOne'));
    assert.equal(s.ino, String(fs.statSync(app, { bigint: true }).ino));
    assert.equal(lib.installStamp(path.join(ROOT, 'nothing-here.app'), { platform: 'darwin' }), null);
  });
});

describe('NAT-UPG3 the running shell sees its app replaced', () => {
  test('Finder Replace: old app to the Trash, new copy arriving, then settled → replaced (build, inode)', () => {
    const apps = path.join(ROOT, 'finder', 'Applications');
    const trash = path.join(ROOT, 'finder', '.Trash');
    fs.mkdirSync(trash, { recursive: true });
    const app = fakeBundle(path.join(apps, 'Kriya One.app'), { version: '0.5.0', build: B1 });
    const c = clock();
    const w = lib.replaceWatcher({ root: app, platform: 'darwin', now: c.now });
    assert.equal(w.boot.build, B1);
    assert.equal(w.check().state, 'same');

    fs.renameSync(app, path.join(trash, 'Kriya One.app')); // Finder moves the running app to the Trash first
    const gone = w.check();
    assert.equal(gone.state, 'missing', 'nothing at the path yet: keep running, look again');

    fakeBundle(app, { version: '0.5.1', build: B2, partial: true }); // Finder copying: half there
    const half = w.check();
    assert.equal(half.state, 'settling');
    assert.equal(half.stamp.complete, false);

    fakeBundle(app, { version: '0.5.1', build: B2 }); // the copy is complete
    assert.equal(w.check().state, 'settling', 'changed since the last look: not trusted yet');
    c.tick(lib.REPLACE_LIMITS.settleMs - 1);
    assert.equal(w.check().state, 'settling');
    c.tick(1);
    const r = w.check();
    assert.equal(r.state, 'replaced');
    assert.match(r.reason, new RegExp(`build ${B1.replace(/[.+]/g, '\\$&')} → ${B2.replace(/[.+]/g, '\\$&')}`));
    assert.match(r.reason, /version 0\.5\.0 → 0\.5\.1/);
    assert.match(r.reason, /is a new copy \(inode \d+ → \d+\)/);
    assert.equal(r.stamp.version, '0.5.1');
    assert.equal(lib.updatedStatus(r.stamp.version), 'Kriya One was updated to 0.5.1 · restarting…');
  });

  test('rm -rf + ditto (the drill\'s way), same version, new build → replaced', () => {
    const app = fakeBundle(path.join(ROOT, 'ditto', 'Kriya One.app'), { version: '0.5.0', build: B1 });
    const c = clock();
    const w = lib.replaceWatcher({ root: app, platform: 'darwin', now: c.now });
    fs.rmSync(app, { recursive: true });
    fakeBundle(app, { version: '0.5.0', build: '0.5.0+4cf8402a1b2c.20261212T120000Z' });
    assert.equal(w.check().state, 'settling');
    c.tick(lib.REPLACE_LIMITS.settleMs);
    const r = w.check();
    assert.equal(r.state, 'replaced');
    assert.doesNotMatch(r.reason, /version 0\.5\.0 →/, 'same version: only the build and the inode differ');
  });

  test('the same copy, touched (a file rewritten with the same content) → same; never a relaunch loop', () => {
    const app = fakeBundle(path.join(ROOT, 'same', 'Kriya One.app'), { version: '0.5.0', build: B1 });
    const c = clock();
    const w = lib.replaceWatcher({ root: app, platform: 'darwin', now: c.now });
    fs.writeFileSync(path.join(app, 'Contents', 'Resources', 'kriya', 'BUILD_ID'), `${B1}\n`);
    c.tick(60_000);
    assert.equal(w.check().state, 'same');
  });

  test('Finder still copying (its 1984-01-24 creation date) is never trusted', () => {
    const boot = { root: '/A/Kriya One.app', ino: '1', version: '0.5.0', bundleVersion: '0.5.0', build: B1, complete: true, busy: false };
    let cur: any = { ...boot, ino: '2', version: '0.5.1', bundleVersion: '0.5.1', build: B2, busy: true };
    const c = clock();
    let started = false;
    const w = lib.replaceWatcher({ root: '/A/Kriya One.app', platform: 'darwin', stamp: () => (started ? cur : ((started = true), boot)), now: c.now });
    c.tick(10 * 60_000);
    assert.equal(w.check().state, 'settling');
    c.tick(10 * 60_000);
    assert.equal(w.check().state, 'settling', 'busy for as long as Finder copies');
    cur = { ...cur, busy: false };
    assert.equal(w.check().state, 'settling');
    c.tick(lib.REPLACE_LIMITS.settleMs);
    assert.equal(w.check().state, 'replaced');
  });

  test('Windows: Setup rewrote {app}\\app\\BUILD_ID in place (same folder) → replaced', () => {
    const appDir = path.join(ROOT, 'win', 'One');
    fs.mkdirSync(path.join(appDir, 'app', 'server'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'shell'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'shell', 'KriyaOne.exe'), 'MZ');
    fs.writeFileSync(path.join(appDir, 'app', 'server', 'main.ts'), '');
    fs.writeFileSync(path.join(appDir, 'app', 'package.json'), JSON.stringify({ version: '0.5.0' }));
    fs.writeFileSync(path.join(appDir, 'app', 'BUILD_ID'), `${B1}\r\n`);
    const c = clock();
    const w = lib.replaceWatcher({ root: lib.installRoot({ platform: 'win32', appRoot: path.join(appDir, 'app') }), platform: 'win32', now: c.now });
    assert.equal(w.boot.build, B1);
    assert.equal(w.check().state, 'same');
    fs.writeFileSync(path.join(appDir, 'app', 'package.json'), JSON.stringify({ version: '0.5.1' }));
    fs.writeFileSync(path.join(appDir, 'app', 'BUILD_ID'), `${B2}\r\n`);
    w.check();
    c.tick(lib.REPLACE_LIMITS.settleMs);
    const r = w.check();
    assert.equal(r.state, 'replaced');
    assert.equal(r.stamp.exec, path.join(appDir, 'shell', 'KriyaOne.exe'));
    assert.doesNotMatch(r.reason, /inode/, 'Setup overwrites in place: the folder is the same');
  });

  test('a dev run (no BUILD_ID anywhere) never relaunches on its own', () => {
    const w = lib.replaceWatcher({ root: '', platform: 'linux' });
    assert.equal(w.check().state, 'same');
  });
});

describe('NAT-UPG3 relaunch from the new copy', () => {
  test('relaunchPlan: the new copy\'s executable, the old args, and whether the window shows', () => {
    const stamp = { exec: '/Applications/Kriya One.app/Contents/MacOS/KriyaOne' };
    assert.deepEqual(lib.relaunchPlan({ stamp, platform: 'darwin', execPath: '/x', argv: ['/x', '--foo', '--kriya-relaunch=hidden'], visible: true }), {
      execPath: '/Applications/Kriya One.app/Contents/MacOS/KriyaOne',
      args: ['--foo', '--kriya-relaunch=shown'],
    });
    assert.deepEqual(lib.relaunchPlan({ stamp, platform: 'linux', execPath: '/usr/bin/electron', argv: ['/usr/bin/electron', 'desktop'], visible: false }), {
      execPath: '/usr/bin/electron',
      args: ['desktop', '--kriya-relaunch=hidden'],
    });
    assert.equal(lib.startHidden(['/x', '--kriya-relaunch=hidden']), true);
    assert.equal(lib.startHidden(['/x', '--kriya-relaunch=shown']), false);
  });

  test('waitForTurn: a reply in progress holds the relaunch until the master is idle twice in a row', async () => {
    const c = clock();
    const seq = [{ master: 'working' }, { master: 'working' }, { master: 'idle' }, { master: 'working' }, { master: 'idle' }, { master: 'idle' }];
    const statuses: string[] = [];
    const r = await lib.waitForTurn({
      health: { master: 'working' },
      getHealth: async () => seq.shift() ?? { master: 'idle' },
      onStatus: (s: string, d: string) => statuses.push(`${s} | ${d}`),
      now: c.now,
      sleep: c.sleep,
      status: lib.updatedStatus('0.5.1'),
      turnStatus: lib.updatedStatus('0.5.1'),
      tag: 'NAT-UPG3',
    });
    assert.deepEqual([r.stopped, r.turnTimedOut], [false, false]);
    assert.ok(r.waitedMs >= 5 * lib.UPGRADE_LIMITS.intervalMs);
    assert.ok(statuses.some((s) => /^Kriya One was updated to 0\.5\.1 · restarting… \| It is in the middle of a reply · 0:0\d \(at most 10 min\)$/.test(s)), statuses.join('\n'));
  });

  test('waitForTurn with no cap (Infinity) never cuts a reply short; a stop ends it', async () => {
    const c = clock();
    let reads = 0;
    let stop = false;
    const r = await lib.waitForTurn({
      health: { master: 'working' },
      getHealth: async () => (++reads > 500 && (stop = true), { master: 'working' }),
      now: c.now,
      sleep: c.sleep,
      shouldStop: () => stop,
      limits: { ...lib.UPGRADE_LIMITS, turnWaitMs: Infinity },
    });
    assert.deepEqual([r.stopped, r.turnTimedOut], [true, false]);
    assert.ok(c.now() - 1_000_000 > lib.UPGRADE_LIMITS.turnWaitMs, 'it waited past 10 min and still did not go ahead');
  });
});

describe('NAT-UPG3 main.mjs wiring', () => {
  const main = read('desktop', 'main.mjs');
  test('the single-instance lock carries the build; a second launch and the Dock icon check for a replaced app first', () => {
    assert.match(main, /app\.requestSingleInstanceLock\(\{ build: lib\.appIdentity\(paths\.appRoot\)\?\.build \|\| '', version: app\.getVersion\(\) \}\)/);
    assert.match(main, /app\.on\('second-instance', \(_ev, _argv, _cwd, data\) => \{[\s\S]*?checkReplaced\('second-instance', \{ show: true \}\)\.then\(\(relaunching\) => relaunching \|\| showMain\(\)\)/);
    assert.match(main, /app\.on\('activate', \(\) => checkReplaced\('activate', \{ show: true \}\)\.then\(\(relaunching\) => relaunching \|\| \(universe\?\.shown \? universe\.open\(\) : showMain\(\)\)\)\)/, 'Universe while it is on the screen, else the main window');
    assert.match(main, /setInterval\(\(\) => checkReplaced\('timer'\), lib\.REPLACE_LIMITS\.checkMs\)/);
    assert.match(main, /app\.on\('browser-window-focus', \(\) => checkReplaced\('focus', \{ show: true \}\)\)/);
  });
  test('the relaunch: says so, waits for a reply, then app.relaunch(plan) + releases the lock + app.exit(0)', () => {
    const fn = main.slice(main.indexOf('async function checkReplaced'), main.indexOf('// ---------------------------------------------------------------- backend lifecycle'));
    const order = ['lib.updatedStatus(r.stamp.version)', 'loadFile(SPLASH_FILE', 'lib.waitForTurn(', 'lib.relaunchPlan(', 'app.relaunch(plan)', 'app.releaseSingleInstanceLock()', 'app.exit(0)'].map((s) => fn.indexOf(s));
    assert.ok(order.every((i) => i > 0), `all steps there: ${order}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'in this order');
    assert.match(fn, /if \(r\.state === 'settling'\) \{\s*setTimeout\(/);
    assert.match(main, /replaceWatcher\(\{ root: app\.isPackaged \|\| process\.env\.KRIYA_DESKTOP_WATCH_INSTALL === '1' \?/, 'a dev run is not watched');
  });
  test('a tray-only shell comes back in the tray', () => {
    assert.match(main, /show: !\(lib\.startHidden\(\) && tray\),/);
  });
});
