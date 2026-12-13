// NAT-INST1: the second way to install (a plain download), its notes, and the release files behind both ways.
//   - the one-time first-launch tip in the app (desktop/lib.mjs blockedReason / quarantineTip, desktop/main.mjs):
//     a Mac app still translocated, on its disk image or quarantined; a Windows KriyaOne.exe with its Mark-of-the-Web;
//   - docs/install.md: the one-liners exactly as on the website, and the steps past the OS warnings;
//   - scripts/download-snippet.mjs: each download link with its SHA-256 from the release's SHA256SUMS;
//   - the packager makes the .zip the one-liner takes, and the release lists it in SHA256SUMS with the .dmg and .exe.
// The installers themselves: nat-inst1-install-app.test.ts (macOS) and nat-inst1-install-app-windows.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = path.resolve(import.meta.dirname, '..');
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const { downloads, snippet } = await import(pathToFileURL(path.join(REPO, 'scripts', 'download-snippet.mjs')).href);
type Row = { os: string; file: string };

describe('NAT-INST1 the first-launch tip for an unsigned download', () => {
  test('macOS: translocated, on the disk image, or still quarantined → the Open Anyway steps; else nothing', () => {
    const root = '/Applications/Kriya One.app';
    const exe = `${root}/Contents/MacOS/KriyaOne`;
    assert.equal(lib.blockedReason({ platform: 'darwin', execPath: '/private/var/folders/x/T/AppTranslocation/ABC/d/Kriya One.app/Contents/MacOS/KriyaOne' }), 'translocated');
    assert.equal(lib.blockedReason({ platform: 'darwin', execPath: '/Volumes/Kriya One/Kriya One.app/Contents/MacOS/KriyaOne' }), 'disk-image');
    assert.equal(lib.blockedReason({ platform: 'darwin', execPath: exe, hasXattr: (p: string) => p === root }), 'quarantined', 'the flag on the .app itself');
    assert.equal(lib.blockedReason({ platform: 'darwin', execPath: exe, hasXattr: () => false }), '');
    assert.equal(lib.blockedReason({ platform: 'linux', execPath: '/opt/kriya/KriyaOne' }), '');
    const tip = lib.quarantineTip('quarantined', 'darwin')!;
    assert.match(tip.detail, /System Settings → Privacy & Security, scroll to “Kriya One was blocked…”, click Open Anyway, and confirm with your password or Touch ID/);
    assert.match(tip.detail, /xattr -dr com\.apple\.quarantine "\/Applications\/Kriya One\.app"/);
    assert.match(tip.detail, /curl -fsSL https:\/\/getkriya\.in\/install-app\.sh \| bash/);
    assert.match(lib.quarantineTip('translocated', 'darwin')!.detail, /^macOS is running Kriya One from a temporary, read-only copy/);
    assert.equal(lib.quarantineTip('', 'darwin'), null);
  });

  test('Windows: a KriyaOne.exe with its Mark-of-the-Web → More info → Run anyway, or Properties → Unblock', () => {
    const exe = 'C:\\Users\\u\\AppData\\Local\\Kriya\\One\\shell\\KriyaOne.exe';
    assert.equal(lib.blockedReason({ platform: 'win32', execPath: exe, exists: (p: string) => p === `${exe}:Zone.Identifier` }), 'mark-of-the-web');
    assert.equal(lib.blockedReason({ platform: 'win32', execPath: exe, exists: () => false }), '');
    const tip = lib.quarantineTip('mark-of-the-web', 'win32')!;
    assert.match(tip.detail, /“Windows protected your PC”: click More info, then Run anyway/);
    assert.match(tip.detail, /Properties → tick Unblock/);
    assert.match(tip.detail, /irm https:\/\/getkriya\.in\/install-app\.ps1 \| iex/);
  });

  test('main.mjs: shown once (a marker in userData), only in a packaged app, after the window is up', () => {
    const main = fs.readFileSync(path.join(REPO, 'desktop', 'main.mjs'), 'utf8');
    assert.match(main, /const marker = path\.join\(app\.getPath\('userData'\), 'unsigned-tip-shown'\);\n\s+if \(!app\.isPackaged \|\| fs\.existsSync\(marker\)\) return;/);
    assert.match(main, /const reason = lib\.blockedReason\(\{ hasXattr: \(p\) => spawnSync\('\/usr\/bin\/xattr', \['-p', 'com\.apple\.quarantine', p\]/);
    assert.match(main, /fs\.writeFileSync\(marker, `\$\{reason\}\\n`\);\n\s+await dialog\.showMessageBox\(mainWindow, \{ type: 'info', title: tip\.title, message: tip\.message, detail: tip\.detail/);
    const ready = main.slice(main.indexOf('app.whenReady().then(() => {'));
    assert.ok(ready.indexOf('tellUnsigned') > ready.indexOf('createWindow();'), 'after the window exists');
  });
});

describe('NAT-INST1 the website: docs/install.md and the download links', () => {
  const doc = fs.readFileSync(path.join(REPO, 'docs', 'install.md'), 'utf8');
  test('the one-liners, exactly as on the website, and the OS-warning steps', () => {
    for (const line of [
      'curl -fsSL https://getkriya.in/install-app.sh | bash',
      'irm https://getkriya.in/install-app.ps1 | iex',
      'curl.exe -fsSL https://getkriya.in/install-app.ps1 -o "%TEMP%\\install-kriya.ps1" && powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\\install-kriya.ps1"',
      'curl -fsSL https://getkriya.in/install.sh | sh',
      'xattr -dr com.apple.quarantine "/Applications/Kriya One.app"',
    ]) assert.ok(doc.includes(`\n${line}\n`), line);
    for (const b of ['Open Anyway', 'More info', 'Run anyway', 'Unblock']) assert.ok(doc.includes(`**${b}**`), b);
    assert.match(doc, /Kriya-One-0\.5\.0-arm64-unsigned\.dmg/, 'examples use 0.5.0');
    assert.match(doc, /TODO\(real-device capture\)/, 'no made-up screenshots of OS dialogs');
  });
  test('download-snippet: each link with its SHA-256 from SHA256SUMS (the files the one-liner checks)', () => {
    const sums = ['1'.repeat(64) + '  Kriya-One-0.5.0-arm64-unsigned.dmg', '2'.repeat(64) + '  Kriya-One-0.5.0-arm64-unsigned.zip', '3'.repeat(64) + '  KriyaOne-Setup-0.5.0-x64-unsigned.exe', '4'.repeat(64) + '  install.sh', '5'.repeat(64) + '  latest.json'].join('\n');
    assert.deepEqual(downloads(sums).map((r: Row) => [r.os, r.file]), [['mac', 'Kriya-One-0.5.0-arm64-unsigned.dmg'], ['win', 'KriyaOne-Setup-0.5.0-x64-unsigned.exe'], ['linux', 'install.sh']]);
    const html = snippet(sums, { base: 'https://github.com/trueskillacademy/kriya-one/releases/download/v0.5.0' });
    assert.match(html, /<a href="https:\/\/github\.com\/trueskillacademy\/kriya-one\/releases\/download\/v0\.5\.0\/KriyaOne-Setup-0\.5\.0-x64-unsigned\.exe" download>KriyaOne-Setup-0\.5\.0-x64-unsigned\.exe<\/a><\/td><td><code>3{64}<\/code>/);
    assert.match(html, /href="https:\/\/github\.com\/trueskillacademy\/kriya-one\/releases\/download\/v0\.5\.0\/SHA256SUMS"/);
    assert.throws(() => snippet(sums, { base: 'http://example.com' }), /https/);
    assert.throws(() => snippet('', { base: 'https://x' }), /no Kriya One download/);
  });
  test('the packager makes the .zip the one-liner takes; the release lists .dmg, .zip, .exe and the installers in SHA256SUMS', () => {
    const mac = fs.readFileSync(path.join(REPO, 'scripts', 'package-macos-native.sh'), 'utf8');
    assert.match(mac, /local zip_name="Kriya-One-\$\{VERSION\}-\$\{ARCH\}-unsigned\.zip"/);
    assert.match(mac, /ditto -c -k --sequesterRsrc --keepParent "\$app_dir" "\$OUT_DIR\/\$zip_name"/);
    const rel = fs.readFileSync(path.join(REPO, 'scripts', 'release.mjs'), 'utf8');
    assert.match(rel, /\\\.\(dmg\|zip\|app\\\.tar\\\.gz\|exe\|AppImage\|deb\)\$/); // + NAT-LNX2's Linux app
    assert.match(rel, /'install\.sh', 'install\.ps1', 'install-app\.sh', 'install-app\.ps1'/);
  });
});
