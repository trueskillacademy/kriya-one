import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// NAT-MACX64 · kriya-native.sh (the CLI install's launcher, install.sh hands over to it) downloads Node.js when the
// app bundles none. Node.js 24's darwin-x64 build needs macOS 13.5: on an Intel Mac below 13.5 (the 2017 MacBook Air,
// macOS 12.7.6) it downloads Node.js 22 LTS (22.24.0, the bundle's), pinned by SHA-256 like the bundle; elsewhere 24.

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
const tmp = tmpDir('kriya-macx64-node22-');
const PIN_22_X64 = 'c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741';

/** A file:// Node.js dist with a mock node-v<ver>-darwin-x64.tar.gz and its SHASUMS256.txt. */
function mockDist(ver: string) {
  const root = fs.mkdtempSync(path.join(tmp, 'dist-'));
  const verDir = path.join(root, `v${ver}`);
  const inner = `node-v${ver}-darwin-x64`;
  const stage = fs.mkdtempSync(path.join(tmp, 'stage-'));
  fs.mkdirSync(path.join(stage, inner, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(stage, inner, 'bin', 'node'), `#!/bin/sh\n[ "$1" = -v ] && echo v${ver}\n`, { mode: 0o755 });
  fs.mkdirSync(verDir, { recursive: true });
  const tgz = path.join(verDir, `${inner}.tar.gz`);
  assert.equal(spawnSync('tar', ['-C', stage, '-czf', tgz, inner]).status, 0);
  fs.writeFileSync(path.join(verDir, 'SHASUMS256.txt'), `${crypto.createHash('sha256').update(fs.readFileSync(tgz)).digest('hex')}  ${inner}.tar.gz\n`);
  return `file://${root}`;
}

/** PATH without any node. */
function zeroNodePath() {
  const dir = fs.mkdtempSync(path.join(tmp, 'bin-'));
  for (const cmd of ['sh', 'bash', 'awk', 'sed', 'grep', 'cp', 'mv', 'rm', 'mkdir', 'chmod', 'mktemp', 'tar', 'gzip', 'cat', 'dirname', 'basename', 'tr', 'id', 'uname', 'sha256sum', 'shasum', 'openssl', 'env', 'printf']) {
    const found = ['/usr/bin', '/bin', '/usr/local/bin'].map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p));
    if (found) fs.symlinkSync(found, path.join(dir, cmd));
  }
  return dir;
}

const plist = (data: string, env: Record<string, string>) =>
  spawnSync('sh', [SCRIPT, 'plist', '--name', 'air', '--port', '19871', '--data', data], {
    encoding: 'utf8',
    env: { HOME: tmp, PATH: zeroNodePath(), KRIYA_NATIVE_OS: 'Darwin', KRIYA_NATIVE_ARCH: 'x86_64', ...env },
    timeout: 20_000,
  });

test('the pin is the one the Intel Mac app bundles (scripts/package-macos-native.sh)', () => {
  const pkg = fs.readFileSync(path.join(REPO, 'scripts', 'package-macos-native.sh'), 'utf8');
  assert.match(pkg, new RegExp(`22\\.24\\.0-x64\\) echo ${PIN_22_X64}`));
  assert.match(fs.readFileSync(SCRIPT, 'utf8'), new RegExp(`node-v22\\.24\\.0-darwin-x64\\.tar\\.gz\\) echo ${PIN_22_X64}`));
});

test('Intel Mac on macOS 12.7.6: Node.js 22.24.0 darwin-x64, and only the pinned bytes (a tarball that only matches SHASUMS256.txt is refused)', () => {
  const data = path.join(tmp, 'kdir-12');
  const r = plist(data, { KRIYA_MACOS_VERSION: '12.7.6', KRIYA_NODE_DIST_URL: mockDist('22.24.0') });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /downloading standalone Node\.js v22\.24\.0 \(darwin-x64\)/);
  assert.match(r.stderr, new RegExp(`SHA-256 of node-v22\\.24\\.0-darwin-x64\\.tar\\.gz is not Kriya's pinned one: expected ${PIN_22_X64}`));
  assert.equal(fs.existsSync(path.join(data, 'engine', 'node', 'bin', 'node')), false, 'nothing installed');
});

test('Intel Mac on macOS 13.5 and later, and Apple silicon on macOS 12: Node.js 24 as before', () => {
  for (const [arch, mac] of [['x86_64', '13.5'], ['x86_64', '14.7.1'], ['arm64', '12.7.6']]) {
    const r = plist(path.join(tmp, `kdir-${arch}-${mac}`), { KRIYA_NATIVE_ARCH: arch!, KRIYA_MACOS_VERSION: mac!, KRIYA_NODE_DIST_URL: 'file:///nonexistent-dist' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /downloading standalone Node\.js v24\.24\.0/, `${arch} ${mac}`);
  }
  const r134 = plist(path.join(tmp, 'kdir-134'), { KRIYA_MACOS_VERSION: '13.4.1', KRIYA_NODE_DIST_URL: 'file:///nonexistent-dist' });
  assert.match(r134.stderr, /downloading standalone Node\.js v22\.24\.0/, '13.4.1 is below 13.5');
});

test('Intel Mac below 13.5: a Node.js 22 already in ~/Kriya/engine/node is used (no download every start); 24-only Macs replace it', () => {
  const data = path.join(tmp, 'kdir-reuse');
  const bin = path.join(data, 'engine', 'node', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nif [ "$1" = -v ]; then echo v22.24.0; exit 0; fi\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const r = plist(data, { KRIYA_MACOS_VERSION: '12.7.6', KRIYA_NODE_DIST_URL: 'file:///nonexistent-dist' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /downloading standalone Node\.js/);
  assert.ok(r.stdout.includes(path.join(bin, 'node')) || r.stdout.startsWith('<?xml'), r.stdout.slice(0, 200));
  const newer = plist(data, { KRIYA_MACOS_VERSION: '14.7.1', KRIYA_NODE_DIST_URL: 'file:///nonexistent-dist' });
  assert.match(newer.stderr, /downloading standalone Node\.js v24\.24\.0/);
});

test('the Node 22 lane: pinned Node 22.24.0 per platform; only failed files off the known list fail it', async () => {
  const lane = await import(path.join(REPO, 'scripts', 'test-node22.mjs'));
  assert.equal(lane.NODE22, '22.24.0');
  assert.equal(lane.NODE22_PINS['darwin-x64'], PIN_22_X64, 'the same Node the Intel Mac app bundles');
  for (const k of ['darwin-arm64', 'linux-arm64', 'linux-x64']) assert.match(lane.NODE22_PINS[k], /^[0-9a-f]{64}$/);
  const known = lane.knownFailures('# header\n\ntest/a.test.ts  # a runner quirk\n');
  assert.deepEqual([...known], [['test/a.test.ts', 'a runner quirk']]);
  assert.deepEqual(lane.verdict(['test/a.test.ts', 'test/b.test.ts'], known), { fresh: ['test/b.test.ts'], knownFailed: ['test/a.test.ts'], knownPassed: [] });
  assert.deepEqual(lane.verdict([], known).knownPassed, ['test/a.test.ts']);
  assert.equal(lane.knownFailures(fs.readFileSync(path.join(REPO, 'scripts', 'node22-known-failures.txt'), 'utf8')).size, 0, 'none known now');
});
