import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// SEC2 (0.4.14): code-server 4.146.0 (the newest release) bundles cross-spawn 7.0.6 (CVE-2026-137198, High; fixed in
// 7.1.0). The image build replaces it with the pinned, sha512-checked copy (docker/vscode/deps.mjs patch) and then
// refuses to go on if any bundled copy is still below its minimum (deps.mjs check). SEC3 (0.4.15): the pin is 7.1.1
// (7.1.0 has CVE-2026-137197, Windows only). This file checks the checker on fake code-server trees (7.0.6 and 7.1.0
// fail, 7.1.1 passes, a nested old copy fails too) and that the Dockerfile runs both.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEPS = path.join(REPO, 'docker', 'vscode', 'deps.mjs');
const PINS = JSON.parse(fs.readFileSync(path.join(REPO, 'docker', 'vscode', 'dep-pins.json'), 'utf8'));

function tree(pkgs: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-deps-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'code-server', version: '4.146.0' }));
  for (const [rel, version] of Object.entries(pkgs)) {
    const d = path.join(dir, rel);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: path.basename(rel), version }));
  }
  return dir;
}
const check = (dir: string) => spawnSync(process.execPath, [DEPS, 'check', dir], { encoding: 'utf8' });

test('the pins: cross-spawn at least 7.1.1, with a sha512 and the registry tarball', () => {
  // 0.4.15 (SEC3): 7.1.0 has CVE-2026-137197 (Windows only, not reachable in the Linux image); 7.1.1 fixes it.
  const p = PINS['cross-spawn'];
  assert.ok(p, 'cross-spawn is pinned');
  assert.equal(p.min, '7.1.1');
  assert.equal(p.version, '7.1.1');
  // npm's dist.integrity of cross-spawn-7.1.1.tgz (sha512-5C1f5EJP…), in hex
  assert.equal(p.sha512, 'e42d5fe4424f93a319709411996adfbfc4f9568fbd1ff38865338976b4c06659900de31d999c4c403e881c9324be6176e7749a8db0ef27c507272df18e3f6dc8');
  assert.match(p.why, /CVE-2026-137198/);
  assert.match(p.why, /CVE-2026-137197/);
});

test('check fails on code-server with cross-spawn 7.1.0 (CVE-2026-137197)', () => {
  const r = check(tree({ 'node_modules/cross-spawn': '7.1.0' }));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /cross-spawn 7\.1\.0 .*node_modules\/cross-spawn.*below 7\.1\.1/);
});

test('check fails on code-server with the vulnerable cross-spawn 7.0.6', () => {
  const dir = tree({ 'node_modules/cross-spawn': '7.0.6', 'node_modules/which': '2.0.2' });
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /cross-spawn 7\.0\.6 .*node_modules\/cross-spawn.*below 7\.1\.1/);
});

test('check passes with cross-spawn 7.1.1 (and a newer one)', () => {
  for (const v of ['7.1.1', '7.2.3', '8.0.0']) {
    const r = check(tree({ 'node_modules/cross-spawn': v }));
    assert.equal(r.status, 0, `${v}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, new RegExp(`cross-spawn ${v.replace(/\./g, '\\.')}`));
  }
});

test('check finds an old copy nested anywhere (lib/vscode, a scoped package\'s own node_modules)', () => {
  const r = check(tree({ 'node_modules/cross-spawn': '7.1.1', 'lib/vscode/node_modules/@x/y/node_modules/cross-spawn': '6.0.5' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cross-spawn 6\.0\.5 .*lib\/vscode\/node_modules\/@x\/y\/node_modules\/cross-spawn/);
});

test('check refuses a folder that is not code-server', () => {
  const r = check(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-empty-')));
  assert.equal(r.status, 2);
});

test('the Dockerfile patches code-server and then checks it, before the image is done', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'one.Dockerfile'), 'utf8');
  const step = df.slice(df.indexOf('ARG CODE_SERVER_VERSION'), df.indexOf('du -sh /opt/code-server'));
  const patch = step.indexOf('node /opt/upa/docker/vscode/deps.mjs patch /opt/code-server');
  const chk = step.indexOf('node /opt/upa/docker/vscode/deps.mjs check /opt/code-server');
  assert.ok(patch > 0 && chk > patch, 'patch, then check, in the code-server step');
  assert.ok(step.indexOf('tar -xzf /tmp/code-server.tgz') < patch, 'after unpacking the release');
});

// 0.4.14 (the master's decision of 6 Dec): tar 7.5.22 (19 High in the 0.4.13 image scan) in code-server's lib/vscode
// AND in the image's own npm (/usr/local/lib/node_modules/npm) is replaced by the pinned 7.5.24 the same way. npm's
// folder is accepted as a target too; the agent Dockerfile patches and checks it after the repo is copied in.
const npmTree = (pkgs: Record<string, string>) => {
  const dir = tree(pkgs);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'npm', version: '11.21.3' }));
  return dir;
};

test('the pins: tar at least 7.5.24, with a sha512', () => {
  const p = PINS.tar;
  assert.ok(p, 'tar is pinned');
  assert.equal(p.min, '7.5.24');
  assert.equal(p.version, '7.5.24');
  assert.match(p.sha512, /^[0-9a-f]{128}$/);
});

test('check fails on tar 7.5.22 in code-server and in npm, and passes on 7.5.24', () => {
  for (const mk of [tree, npmTree]) {
    const bad = check(mk({ 'lib/vscode/node_modules/tar': '7.5.22', 'node_modules/tar': '7.5.22' }));
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stderr, /tar 7\.5\.22 .*node_modules\/tar.*below 7\.5\.24/);
    const ok = check(mk({ 'node_modules/tar': '7.5.24', 'node_modules/tar-fs': '2.1.4', 'node_modules/tar-stream': '3.1.7' }));
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  }
});

test('the agent Dockerfile patches the image\'s npm and then checks it', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'agent.Dockerfile'), 'utf8');
  const copy = df.indexOf('COPY . /opt/upa');
  const patch = df.indexOf('node /opt/upa/docker/vscode/deps.mjs patch /usr/local/lib/node_modules/npm');
  const chk = df.indexOf('node /opt/upa/docker/vscode/deps.mjs check /usr/local/lib/node_modules/npm');
  assert.ok(copy > 0 && patch > copy && chk > patch, 'after the repo is copied: patch, then check');
});

test('a pin applies only where it is meant to: npm\'s own undici 6.x is left alone, code-server\'s is not', () => {
  assert.deepEqual(PINS.tar.in, ['code-server', 'npm']);
  const r = check(npmTree({ 'node_modules/tar': '7.5.24', 'node_modules/undici': '6.29.1', 'node_modules/cross-spawn': '7.0.6' }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(check(tree({ 'node_modules/undici': '6.29.1' })).status, 1);
});
