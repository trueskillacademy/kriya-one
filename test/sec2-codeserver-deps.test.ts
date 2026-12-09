import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// 0.4.16 (the master's decision of 9 Dec): CVE-2026-140118/140119 (High, 7 Dec) and the other tar < 8 advisories are
// fixed only in tar 8 (CVE-2026-140240 in 8.0.2). code-server's one use of tar (the agent host's `tar.x({file, cwd})`)
// works on tar 8, so code-server's copy goes to 8.1.5 (at least 8.0.2). npm 11's pacote, node-gyp and libnpmdiff use
// tar 7's stream API (`stream.pipe(tar.x())`), and npm install fails with tar 8: npm's copy stays at 7.5.24 until npm
// ships tar 8 (pacote PRs #549/#550). A pin has a part per target ("npm": {...}) that overrides it there.
test('the pins: tar at least 8.0.2 in code-server (8.1.5, sha512), at least 7.5.24 in npm (7.5.24)', () => {
  const p = PINS.tar;
  assert.ok(p, 'tar is pinned');
  assert.equal(p.min, '8.0.2');
  assert.equal(p.version, '8.1.5');
  // npm's dist.integrity of tar-8.1.5.tgz (sha512-59kJNNa8…), in hex
  assert.equal(p.sha512, 'e7d90934d6bc82a1b307f47ea858a3c59c7a1d8d08b43a04bad9041bd058d346f8bdb27d17741d3f88cb83d2e43fab06d1f3d204bf705520ab1211511c46e368');
  assert.ok(p.major, 'the jump from 7 to 8 is allowed in code-server, with the reason');
  assert.match(p.why, /CVE-2026-140118/);
  assert.match(p.why, /CVE-2026-140119/);
  assert.match(p.why, /CVE-2026-140240/);
  assert.equal(p.npm.min, '7.5.24');
  assert.equal(p.npm.version, '7.5.24');
  assert.match(p.npm.sha512, /^[0-9a-f]{128}$/);
  assert.equal(p.npm.major, undefined, 'npm\'s copy never jumps a major version');
  assert.match(p.npm.why, /npm/);
});

test('check fails on tar 7.x and 8.0.1 in code-server, and passes on 8.0.2 and 8.1.5', () => {
  for (const v of ['7.5.22', '7.5.24', '8.0.0', '8.0.1']) {
    const bad = check(tree({ 'lib/vscode/node_modules/tar': v }));
    assert.equal(bad.status, 1, `${v}: ${bad.stdout}${bad.stderr}`);
    assert.match(bad.stderr, new RegExp(`tar ${v.replace(/\./g, '\\.')} .*lib/vscode/node_modules/tar.*below 8\\.0\\.2`));
  }
  for (const v of ['8.0.2', '8.1.5']) {
    const ok = check(tree({ 'lib/vscode/node_modules/tar': v, 'node_modules/tar-fs': '2.1.4' }));
    assert.equal(ok.status, 0, `${v}: ${ok.stdout}${ok.stderr}`);
    assert.match(ok.stdout, /at least 8\.0\.2/);
  }
});

test('check on npm: tar 7.5.22 fails, 7.5.24 passes (npm\'s own minimum, not code-server\'s)', () => {
  const bad = check(npmTree({ 'node_modules/tar': '7.5.22' }));
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /tar 7\.5\.22 .*node_modules\/tar.*below 7\.5\.24/);
  const ok = check(npmTree({ 'node_modules/tar': '7.5.24', 'node_modules/tar-stream': '3.1.7' }));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /tar 7\.5\.24 in node_modules\/tar \(at least 7\.5\.24\)/);
});

test('patch replaces a copy across a major version only where the pin allows it (code-server\'s tar, not npm\'s)', async () => {
  const { pinFor, replaceable } = await import(pathToFileURL(DEPS).href);
  const cs = pinFor('tar', 'code-server');
  const npm = pinFor('tar', 'npm');
  assert.equal(cs.version, '8.1.5');
  assert.equal(npm.version, '7.5.24');
  assert.equal(replaceable('7.5.24', cs), true, 'code-server: 7.5.24 → 8.1.5');
  assert.equal(replaceable('8.0.1', cs), true);
  assert.equal(replaceable('8.1.5', cs), false, 'already fixed: left alone');
  assert.equal(replaceable('7.5.22', npm), true, 'npm: 7.5.22 → 7.5.24');
  assert.equal(replaceable('7.5.24', npm), false);
  assert.throws(() => replaceable('6.2.1', npm), /not the major version of the pin/);
  // A pin without `major` keeps refusing to jump (cross-spawn 6 → 7).
  assert.throws(() => replaceable('6.0.5', pinFor('cross-spawn', 'code-server')), /not the major version of the pin/);
});

test('the agent Dockerfile patches the image\'s npm and then checks it', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'agent.Dockerfile'), 'utf8');
  const copy = df.indexOf('COPY . /opt/upa');
  const patch = df.indexOf('node /opt/upa/docker/vscode/deps.mjs patch /usr/local/lib/node_modules/npm');
  const chk = df.indexOf('node /opt/upa/docker/vscode/deps.mjs check /usr/local/lib/node_modules/npm');
  assert.ok(copy > 0 && patch > copy && chk > patch, 'after the repo is copied: patch, then check');
});

test('a pin applies only where it is meant to: npm\'s and firebase-tools\'s own undici 6.x is left alone, code-server\'s is not', () => {
  assert.deepEqual(PINS.tar.in, ['code-server', 'npm', 'firebase-tools']);
  const r = check(npmTree({ 'node_modules/tar': '7.5.24', 'node_modules/undici': '6.29.1', 'node_modules/cross-spawn': '7.0.6' }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(check(tree({ 'node_modules/undici': '6.29.1' })).status, 1);
});

const fbTree = (pkgs: Record<string, string>) => {
  const dir = tree(pkgs);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'firebase-tools', version: '15.38.1' }));
  return dir;
};

test('check on firebase-tools: tar < 8.0.2 fails, tar 8.1.5 + cross-spawn 7.1.2 + ws 8.23.1 pass, undici 6.x left alone', () => {
  assert.ok(PINS['cross-spawn'].in.includes('firebase-tools'));
  assert.ok(PINS.ws.in.includes('firebase-tools'));
  assert.ok(!PINS.undici.in.includes('firebase-tools'));
  const bad = check(fbTree({ 'node_modules/tar': '7.5.24', 'node_modules/cross-spawn': '7.1.2', 'node_modules/ws': '8.23.1', 'node_modules/undici': '6.29.2' }));
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /tar 7\.5\.24 .*node_modules\/tar.*below 8\.0\.2/);
  const ok = check(fbTree({ 'node_modules/tar': '8.1.5', 'node_modules/cross-spawn': '7.1.2', 'node_modules/ws': '8.23.1', 'node_modules/undici': '6.29.2' }));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /tar 8\.1\.5 in node_modules\/tar \(at least 8\.0\.2\)/);
});

test('the Kriya One Dockerfile patches firebase-tools and then checks it, before the image is done', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'one.Dockerfile'), 'utf8');
  const start = df.indexOf('ARG FIREBASE_TOOLS_VERSION');
  assert.ok(start > 0, 'ARG FIREBASE_TOOLS_VERSION in docker/one.Dockerfile');
  const end = df.indexOf('ARG CODE_SERVER_VERSION', start);
  const step = df.slice(start, end > start ? end : undefined);
  const patch = step.indexOf('node /opt/upa/docker/vscode/deps.mjs patch /usr/local/lib/node_modules/firebase-tools');
  const chk = step.indexOf('node /opt/upa/docker/vscode/deps.mjs check /usr/local/lib/node_modules/firebase-tools');
  assert.ok(patch > 0 && chk > patch, 'patch, then check, in the firebase-tools step');
  assert.ok(step.indexOf('npm install -g') < patch, 'after installing firebase-tools');
});
