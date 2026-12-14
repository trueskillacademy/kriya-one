import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// NAT-MACX64 · the Intel macOS build (macOS 12 Monterey and later): scripts/package-macos-native.sh --arch x64 takes
// Electron 43 + Node.js 22 LTS (SHA-256 pinned), LSMinimumSystemVersion 12.0, writes SHA256SUMS; scripts/macho-check.mjs
// fails a bundle with a binary not x86_64 or built for a newer macOS.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO, 'scripts', 'package-macos-native.sh');
const tmp = tmpDir('nat-macx64-');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { checkBundle, machoSlices, packVersion, CPU } = await import(path.join(REPO, 'scripts', 'macho-check.mjs'));
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** A thin 64-bit Mach-O: header + one LC_BUILD_VERSION (macOS) with that minos. */
function thin(cpu: number, minos: string): Buffer {
  const b = Buffer.alloc(32 + 24);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(cpu, 4);
  b.writeUInt32LE(2, 12); // MH_EXECUTE
  b.writeUInt32LE(1, 16); // ncmds
  b.writeUInt32LE(24, 20); // sizeofcmds
  b.writeUInt32LE(0x32, 32);
  b.writeUInt32LE(24, 36);
  b.writeUInt32LE(1, 40); // PLATFORM_MACOS
  b.writeUInt32LE(packVersion(minos), 44);
  b.writeUInt32LE(packVersion('15.0'), 48);
  return b;
}

/** A universal binary of those thin slices (4 KiB aligned). */
function fat(slices: Buffer[]): Buffer {
  const parts: Buffer[] = [];
  const head = Buffer.alloc(8 + 20 * slices.length);
  head.writeUInt32BE(0xcafebabe, 0);
  head.writeUInt32BE(slices.length, 4);
  let off = 4096;
  slices.forEach((s, i) => {
    head.writeUInt32BE(s.readUInt32LE(4), 8 + 20 * i);
    head.writeUInt32BE(off, 8 + 20 * i + 8);
    head.writeUInt32BE(s.length, 8 + 20 * i + 12);
    head.writeUInt32BE(12, 8 + 20 * i + 16);
    off += 4096;
  });
  parts.push(head, Buffer.alloc(4096 - head.length));
  for (const s of slices) parts.push(s, Buffer.alloc(4096 - s.length));
  return Buffer.concat(parts);
}

describe('scripts/macho-check.mjs', () => {
  test('reads thin and universal Mach-O slices; non-Mach-O files (scripts, a Java .class) are skipped', () => {
    const d = path.join(tmp, 'parse');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'thin'), thin(CPU.x64, '12.0'));
    fs.writeFileSync(path.join(d, 'fat'), fat([thin(CPU.x64, '11.0'), thin(CPU.arm64, '11.0')]));
    fs.writeFileSync(path.join(d, 'script.sh'), '#!/bin/sh\necho not a Mach-O binary at all, padded to 32 bytes\n');
    const cls = Buffer.alloc(64);
    cls.writeUInt32BE(0xcafebabe, 0);
    cls.writeUInt32BE(0x00000034, 4); // a class file's version, not a slice count
    fs.writeFileSync(path.join(d, 'A.class'), cls);
    assert.deepEqual(machoSlices(path.join(d, 'thin')), [{ cpu: CPU.x64, minos: packVersion('12.0') }]);
    assert.deepEqual(
      machoSlices(path.join(d, 'fat')).map((s: { cpu: number }) => s.cpu),
      [CPU.x64, CPU.arm64],
    );
    assert.equal(machoSlices(path.join(d, 'script.sh')), null);
    assert.equal(machoSlices(path.join(d, 'A.class')), null);
    const r = checkBundle([d], { arch: 'x64', min: '12.0' });
    assert.equal(r.files.length, 2);
    assert.deepEqual(r.problems, []);
  });

  test('fails a binary built for a newer macOS (Node.js 24: 13.5, Electron 45: 13.0) and one without an x86_64 slice', () => {
    const d = path.join(tmp, 'bad', 'Kriya One.app', 'Contents');
    fs.mkdirSync(path.join(d, 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(d, 'Resources', 'node', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(d, 'MacOS', 'KriyaOne'), thin(CPU.x64, '13.0'));
    fs.writeFileSync(path.join(d, 'Resources', 'node', 'bin', 'node'), thin(CPU.x64, '13.5'));
    fs.writeFileSync(path.join(d, 'Resources', 'arm.dylib'), thin(CPU.arm64, '11.0'));
    const r = checkBundle([path.join(tmp, 'bad')], { arch: 'x64', min: '12.0' });
    assert.deepEqual(
      r.problems.map((p: { problem: string }) => p.problem).sort(),
      ['built for macOS 13.0.0 (> 12.0)', 'built for macOS 13.5.0 (> 12.0)', 'no x64 slice'],
    );
    const cli = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'macho-check.mjs'), '--arch', 'x64', '--min', '12.0', path.join(tmp, 'bad')], { encoding: 'utf8' });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /node\/bin\/node: built for macOS 13\.5\.0/);
    assert.equal(checkBundle([path.join(tmp, 'bad')], { arch: 'x64', min: '13.5' }).problems.length, 1, 'only the arm64-only dylib at 13.5');
    const empty = path.join(tmp, 'empty');
    fs.mkdirSync(empty);
    assert.equal(checkBundle([empty], { arch: 'x64', min: '12.0' }).problems[0].problem, 'no Mach-O file found');
    assert.equal(spawnSync(process.execPath, [path.join(REPO, 'scripts', 'macho-check.mjs'), '--arch', 'ppc', '--min', '12.0', empty]).status, 2);
  });
});

/** A nodejs.org-shaped dist folder (v<ver>/node-v<ver>-darwin-<arch>.tar.gz + SHASUMS256.txt) with a mock node. */
function mockNodeDist(ver: string, arch: string): string {
  const root = path.join(tmp, `dist-${ver}-${arch}`);
  const inner = `node-v${ver}-darwin-${arch}`;
  const stage = path.join(tmp, `stage-${inner}`);
  fs.mkdirSync(path.join(stage, inner, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(stage, inner, 'lib', 'node_modules', 'npm', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(stage, inner, 'bin', 'node'), `#!/bin/sh\n[ "$1" = -v ] && echo v${ver}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(stage, inner, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(stage, inner, 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'), '#!/bin/sh\n', { mode: 0o755 });
  fs.symlinkSync('../lib/node_modules/npm/bin/npm-cli.js', path.join(stage, inner, 'bin', 'npm'));
  fs.symlinkSync('../lib/node_modules/npm/bin/npx-cli.js', path.join(stage, inner, 'bin', 'npx'));
  fs.mkdirSync(path.join(root, `v${ver}`), { recursive: true });
  const tgz = path.join(root, `v${ver}`, `${inner}.tar.gz`);
  assert.equal(spawnSync('tar', ['-C', stage, '-czf', tgz, inner]).status, 0);
  fs.writeFileSync(path.join(root, `v${ver}`, 'SHASUMS256.txt'), `${sha(tgz)}  ${inner}.tar.gz\n`);
  return `file://${root}`;
}

const pack = (out: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync('bash', [SCRIPT, '--out', out, '--arch', 'x64', '--no-electron', '--no-node-modules', '--no-dmg', ...args], {
    encoding: 'utf8',
    env: { ...process.env, KRIYA_PACKAGE_OS: 'Linux', ...env },
    timeout: 60_000,
  });

describe('scripts/package-macos-native.sh --arch x64', () => {
  test('Intel, macOS 12+: LSMinimumSystemVersion 12.0, x86_64 first, Node.js 22 LTS by default, SHA256SUMS of the archive', () => {
    const out = path.join(tmp, 'x64');
    // 22.99.0: a version with no pin (the pinned 22.24.0 is the real nodejs.org archive, refused below).
    const r = pack(out, ['--node-version', '22.99.0'], { KRIYA_NODE_DIST_URL: mockNodeDist('22.99.0', 'x64') });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /x64, release, macOS 12\.0\+/);
    const plist = fs.readFileSync(path.join(out, 'Kriya One.app', 'Contents', 'Info.plist'), 'utf8');
    assert.match(plist, /<key>LSMinimumSystemVersion<\/key>\s*<string>12\.0<\/string>/);
    assert.match(plist, /<key>LSArchitecturePriority<\/key>\s*<array>\s*<string>x86_64<\/string>/);
    assert.ok(fs.existsSync(path.join(out, 'Kriya One.app', 'Contents', 'Resources', 'node', 'bin', 'node')));
    const tarName = `Kriya-One-${fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()}-x64-unsigned.app.tar.gz`;
    assert.equal(fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8'), `${sha(path.join(out, tarName))}  ${tarName}\n`);
    const check = spawnSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: out, encoding: 'utf8' });
    if (check.error == null) assert.equal(check.status, 0, check.stdout + check.stderr);
  });

  test('the defaults: x64 takes Node.js 22.24.0 and Electron 43.9.2 (macOS 12), arm64 keeps 24.24.0 and 45.7.0 (13.5, NAT-MACMIN1)', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    assert.match(src, /^X64_NODE_VERSION="22\.24\.0"$/m);
    assert.match(src, /^X64_ELECTRON_VERSION="43\.9\.2"$/m);
    assert.match(src, /^X64_MIN_MACOS="12\.0"$/m);
    assert.match(src, /^DEFAULT_NODE_VERSION="24\.24\.0"$/m);
    assert.match(src, /^DEFAULT_ELECTRON_VERSION="45\.7\.0"$/m);
    assert.match(src, /43\.9\.2-x64\) echo 14d55f2240fef60bb4afbd5570e86ae4a1c476c15e099b0fd981384fd6047a30/);
    assert.match(src, /22\.24\.0-x64\) echo c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741/);
    const arm = spawnSync('bash', [SCRIPT, '--out', path.join(tmp, 'arm'), '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'], {
      encoding: 'utf8',
      env: { ...process.env, KRIYA_PACKAGE_OS: 'Linux' },
    });
    assert.equal(arm.status, 0, arm.stdout + arm.stderr);
    assert.match(fs.readFileSync(path.join(tmp, 'arm', 'Kriya One.app', 'Contents', 'Info.plist'), 'utf8'), /<key>LSMinimumSystemVersion<\/key>\s*<string>13\.5<\/string>/);
    assert.equal(fs.existsSync(path.join(tmp, 'arm', 'SHA256SUMS')), false, 'no archive written, no SHA256SUMS');
  });

  test('the pinned Node.js 22.24.0 x64: an archive whose SHASUMS256.txt line is not the pin is refused, nothing bundled', () => {
    const out = path.join(tmp, 'x64-pin');
    const r = pack(out, ['--no-tar'], { KRIYA_NODE_DIST_URL: mockNodeDist('22.24.0', 'x64') });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /does not match the pinned SHA-256 \(c31d8e8e/);
    assert.equal(fs.existsSync(path.join(out, 'Kriya One.app', 'Contents', 'Resources', 'node', 'bin', 'node')), false);
  });
});
