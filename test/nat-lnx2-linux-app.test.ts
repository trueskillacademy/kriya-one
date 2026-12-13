// NAT-LNX2: the Linux desktop app (AppImage + .deb). The shell's AppImage logic (desktop/lib.mjs: the app copied out of
// the changing mount, the menu entry, old copies pruned), kriya-native.sh finding the app for `open`, install.sh's
// --app offer, the packager's pins and layout, and release-no-test-hooks reading an AppImage without running it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
// @ts-expect-error: a plain .mjs module, no types
const lib = await import('../desktop/lib.mjs');
// @ts-expect-error: a plain .mjs script, no types
const hooks = await import('../scripts/release-no-test-hooks.mjs');

/** A fake AppImage mount: <mnt>/resources/{kriya (an app with BUILD_ID), node/bin/node}. */
function mount(build: string) {
  const d = tmpDir('kriya-lnx2-');
  const mnt = path.join(d, '.mount_KriyaX');
  const app = path.join(mnt, 'resources', 'kriya');
  fs.mkdirSync(path.join(app, 'server'), { recursive: true });
  fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// app\n');
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ version: '0.5.1' }));
  fs.writeFileSync(path.join(app, 'BUILD_ID'), `${build}\n`);
  fs.mkdirSync(path.join(mnt, 'resources', 'node', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(mnt, 'resources', 'node', 'bin', 'node'), '#!/bin/sh\n', { mode: 0o755 });
  const img = path.join(d, 'Kriya-One.AppImage');
  fs.writeFileSync(img, 'x', { mode: 0o755 });
  return { d, mnt, img, res: path.join(mnt, 'resources'), data: path.join(d, 'Kriya') };
}

test('appImagePath: only on Linux, only for the mount APPDIR names (not an env merely inherited)', () => {
  const m = mount('0.5.1+aaa.1');
  assert.equal(lib.appImagePath({ env: { APPIMAGE: m.img, APPDIR: m.mnt }, platform: 'linux', resourcesPath: m.res }), m.img);
  assert.equal(lib.appImagePath({ env: { APPIMAGE: m.img, APPDIR: m.mnt }, platform: 'darwin', resourcesPath: m.res }), '');
  assert.equal(lib.appImagePath({ env: { APPIMAGE: m.img, APPDIR: '/elsewhere' }, platform: 'linux', resourcesPath: m.res }), '');
  assert.equal(lib.appImagePath({ env: { APPIMAGE: 'relative.AppImage' }, platform: 'linux', resourcesPath: m.res }), '');
  assert.equal(lib.appImagePath({ env: {}, platform: 'linux', resourcesPath: m.res }), '');
});

test('stageAppImage: the app + node copied once per build to <data>/app/desktop-<id>; desktop-bin names the AppImage; a new build gets its own copy; old ones pruned', async () => {
  const m = mount('0.5.1+aaa.1');
  const a = await lib.stageAppImage({ resourcesPath: m.res, dataDir: m.data, appImage: m.img });
  assert.equal(a.staged, true);
  assert.match(path.basename(path.dirname(a.appRoot)), /^desktop-[0-9a-f]{16}$/);
  assert.equal(fs.readFileSync(path.join(a.appRoot, 'BUILD_ID'), 'utf8').trim(), '0.5.1+aaa.1');
  assert.equal(a.node!.bin, path.join(path.dirname(a.appRoot), 'node', 'bin', 'node'));
  assert.equal(fs.readFileSync(path.join(path.dirname(a.appRoot), 'desktop-bin'), 'utf8'), `${m.img}\n`);
  assert.equal(lib.stageOf(a.appRoot), path.dirname(a.appRoot));
  // The same build again: reused, not copied.
  const again = await lib.stageAppImage({ resourcesPath: m.res, dataDir: m.data, appImage: m.img });
  assert.equal(again.staged, false);
  assert.equal(again.appRoot, a.appRoot);
  // An update (a new AppImage build): a new folder; the old one goes when nothing runs from it.
  fs.writeFileSync(path.join(m.res, 'kriya', 'BUILD_ID'), '0.5.2+bbb.2\n');
  const b = await lib.stageAppImage({ resourcesPath: m.res, dataDir: m.data, appImage: m.img });
  assert.notEqual(b.appRoot, a.appRoot);
  fs.mkdirSync(path.join(m.data, 'app', '0.5.1'), { recursive: true }); // install.sh's copy: never pruned
  assert.deepEqual(lib.pruneAppImageStages({ dataDir: m.data, keep: [lib.stageOf(b.appRoot), lib.stageOf(a.appRoot)] }), []);
  assert.deepEqual(lib.pruneAppImageStages({ dataDir: m.data, keep: [lib.stageOf(b.appRoot), ''] }), [path.dirname(a.appRoot)]);
  assert.ok(fs.existsSync(path.join(m.data, 'app', '0.5.1')));
  assert.ok(fs.existsSync(b.appRoot));
});

test('integrateAppImage: menu entry + icon in ~/.local/share; rewritten when the AppImage moves; a system entry or the user\'s own is left alone', () => {
  const m = mount('0.5.1+aaa.1');
  const home = path.join(m.d, 'home');
  const icon = path.join(REPO, 'desktop', 'icons', 'icon.png');
  const env = {};
  assert.equal(lib.integrateAppImage({ appImage: m.img, iconSrc: icon, version: '0.5.1', env, home, systemDirs: [] }), 'written');
  const entry = path.join(home, '.local', 'share', 'applications', 'kriya-one.desktop');
  const text = fs.readFileSync(entry, 'utf8');
  assert.match(text, new RegExp(`^Exec=${m.img.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} %U$`, 'm'));
  assert.match(text, /^StartupWMClass=kriya-one$/m);
  assert.match(text, /^Icon=kriya-one$/m);
  assert.ok(fs.existsSync(path.join(home, '.local', 'share', 'icons', 'hicolor', '512x512', 'apps', 'kriya-one.png')));
  assert.equal(lib.integrateAppImage({ appImage: m.img, iconSrc: icon, version: '0.5.1', env, home, systemDirs: [] }), 'current');
  const moved = path.join(m.d, 'Downloads dir', 'Kriya One.AppImage');
  fs.mkdirSync(path.dirname(moved));
  fs.writeFileSync(moved, 'x');
  assert.equal(lib.integrateAppImage({ appImage: moved, iconSrc: icon, env, home, systemDirs: [] }), 'written');
  assert.match(fs.readFileSync(entry, 'utf8'), /^Exec="[^"]*Downloads dir\/Kriya One\.AppImage" %U$/m, 'quoted when the path has a space');
  // The .deb's system-wide entry wins; a user's own entry is never overwritten.
  const sys = path.join(m.d, 'sys');
  fs.mkdirSync(sys);
  fs.writeFileSync(path.join(sys, 'kriya-one.desktop'), '[Desktop Entry]\n');
  assert.equal(lib.integrateAppImage({ appImage: m.img, iconSrc: icon, env, home, systemDirs: [sys] }), 'skipped');
  fs.writeFileSync(entry, '[Desktop Entry]\nName=mine\n');
  assert.equal(lib.integrateAppImage({ appImage: m.img, iconSrc: icon, env, home, systemDirs: [] }), 'skipped');
  assert.equal(fs.readFileSync(entry, 'utf8'), '[Desktop Entry]\nName=mine\n');
});

test('the menu entry validates (desktop-file-validate, when installed)', (t) => {
  if (spawnSync('sh', ['-c', 'command -v desktop-file-validate']).status !== 0) return t.skip('desktop-file-validate not installed');
  const f = path.join(tmpDir('kriya-lnx2-de-'), 'kriya-one.desktop');
  fs.writeFileSync(f, lib.appImageDesktopEntry('/opt/x/Kriya-One.AppImage', '0.5.1'));
  const r = spawnSync('desktop-file-validate', [f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal((r.stdout + r.stderr).trim(), '', 'no hints either');
});

test('kriya-native.sh open finds the Linux app: the bundle it came in, the AppImage of a copy, the installed one', () => {
  const src = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'utf8');
  assert.match(src, /\*\/resources\/kriya\)\n\s+_lx=\$\{APP_ROOT%\/resources\/kriya\}\/kriya-one/);
  assert.match(src, /\$APP_ROOT\/\.\.\/desktop-bin/);
  assert.match(src, /"\$\{KRIYA_LINUX_APP_DIR:-\/opt\/kriya-one\}\/kriya-one" "\$\{XDG_DATA_HOME:-\$HOME\/\.local\/share\}\/kriya-one\/Kriya-One\.AppImage"/);
  // No display: no window, the app included.
  assert.match(src, /if \[ "\$OS_NAME" = Linux \] && \[ -z "\$\{DISPLAY:-\}" \] && \[ -z "\$\{WAYLAND_DISPLAY:-\}" \]; then _shell=""; fi/);
});

test('install.sh: --app / --no-app; the AppImage checked against SHA256SUMS; offered only on a terminal with a display', () => {
  const src = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'install.sh'), 'utf8');
  assert.match(src, /--app\) DESKTOP_APP=yes/);
  assert.match(src, /--no-app\) DESKTOP_APP=no/);
  assert.match(src, /_f="Kriya-One-\$REL-linux-\$ARCH\.AppImage"/);
  assert.match(src, /\[ "\$\(sha256 "\$TMP\/app\.AppImage"\)" = "\$_want" \] \|\| die/);
  assert.match(src, /read -r _ans <\/dev\/tty/);
  assert.match(src, /StartupWMClass=kriya-one\\nX-AppImage-Version=%s\\nX-Kriya-AppImage=1/, 'the same entry the app writes');
  assert.ok(src.indexOf('install_desktop_app() {') < src.indexOf('already installed and running'), 'defined before the early exit that uses it');
  assert.equal(spawnSync('sh', ['-n', path.join(REPO, 'deploy', 'one', 'install.sh')]).status, 0);
});

test('package-linux-native.sh: pinned Electron + AppImage runtime, the layout release-no-test-hooks knows, per-arch only', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts', 'package-linux-native.sh'), 'utf8');
  assert.match(src, /ELECTRON_SHA256_LINUX_ARM64="34f0aa414768e9703a00dc64fcd9e318ed4a65fa182e4ccac5e6b2e86c1121a8"/);
  assert.match(src, /ELECTRON_SHA256_LINUX_X64="12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d"/);
  assert.match(src, /APPIMAGE_RUNTIME_SHA256_AARCH64="[0-9a-f]{64}"/);
  assert.match(src, /mv "\$root\/electron" "\$root\/kriya-one"/);
  assert.match(src, /node "\$REPO\/scripts\/electron-fuses\.mjs" write --flavor release "\$root"/);
  assert.match(src, /node "\$REPO\/scripts\/release-no-test-hooks\.mjs" "\$root"/);
  assert.match(src, /write_build_id "\$app_root\/BUILD_ID"/);
  assert.match(src, /chmod 4755 \/opt\/kriya-one\/chrome-sandbox/);
  assert.match(src, /KRIYA_ALLOW_CROSS_ARCH/);
  // NAT-LNX1b: installing the .deb (root already) does the one-time sandbox step, only where Ubuntu restricts userns.
  assert.match(src, /apparmor_restrict_unprivileged_userns 2>\/dev\/null\)" = 1 \] && \[ -x \/usr\/bin\/bwrap \]; then\n\s+sh \/opt\/kriya-one\/resources\/kriya\/deploy\/one\/kriya-native\.sh sandbox-enable \|\|/);
  assert.equal(spawnSync('bash', ['-n', path.join(REPO, 'scripts', 'package-linux-native.sh')]).status, 0);
});

test('release-no-test-hooks: an AppImage\'s squashfs is found after its ELF runtime (nothing is run)', () => {
  // A minimal ELF64 header whose section headers end at 4096, then "hsqs".
  const buf = Buffer.alloc(4100);
  buf.writeUInt32BE(0x7f454c46, 0);
  buf[4] = 2;
  buf[5] = 1;
  buf.writeBigUInt64LE(4096n - 2n * 64n, 0x28);
  buf.writeUInt16LE(64, 0x3a);
  buf.writeUInt16LE(2, 0x3c);
  buf.write('hsqs', 4096, 'latin1');
  const f = path.join(tmpDir('kriya-lnx2-ai-'), 'x.AppImage');
  fs.writeFileSync(f, buf);
  assert.equal(hooks.appImageOffset(f), 4096);
  fs.writeFileSync(f, Buffer.from('not an elf'));
  assert.throws(() => hooks.appImageOffset(f), /not an AppImage/);
});

test('package-linux-native.sh ships host/install (Add machine) and runs the NAT-PKG1 package check on the app folder', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts', 'package-linux-native.sh'), 'utf8');
  assert.match(src, /cp -R "\$REPO\/host\/install" "\$app_root\/host\/install"/, '/host/install.sh would answer 500 (as 0.5.0 on Mac and Windows)');
  assert.match(src, /resources\/kriya\/host\/install\/install\.sh/, 'verify_root requires it');
  assert.match(src, /scripts\/package-check\.mjs" --boot "\$root\/resources\/kriya"/);
  assert.match(src, /--no-package-check\) PACKAGE_CHECK=0/);
});
