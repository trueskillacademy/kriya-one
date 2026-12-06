import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// SEC2 (0.4.14): code-server 4.146.0 (the newest release) bundles cross-spawn 7.0.6 (CVE-2026-137198, High; fixed in
// 7.1.0). The image build replaces it with the pinned, sha512-checked 7.1.0 (docker/vscode/deps.mjs patch) and then
// refuses to go on if any bundled copy is still below its minimum (deps.mjs check). This file checks the checker on
// fake code-server trees (7.0.6 fails, 7.1.0 passes, a nested old copy fails too) and that the Dockerfile runs both.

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

test('the pins: cross-spawn at least 7.1.0, with a sha512 and the registry tarball', () => {
  const p = PINS['cross-spawn'];
  assert.ok(p, 'cross-spawn is pinned');
  assert.equal(p.min, '7.1.0');
  assert.equal(p.version, '7.1.0');
  assert.match(p.sha512, /^[0-9a-f]{128}$/);
  assert.match(p.why, /CVE-2026-137198/);
});

test('check fails on code-server with the vulnerable cross-spawn 7.0.6', () => {
  const dir = tree({ 'node_modules/cross-spawn': '7.0.6', 'node_modules/which': '2.0.2' });
  const r = check(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /cross-spawn 7\.0\.6 .*node_modules\/cross-spawn.*below 7\.1\.0/);
});

test('check passes with cross-spawn 7.1.0 (and a newer one)', () => {
  for (const v of ['7.1.0', '7.2.3', '8.0.0']) {
    const r = check(tree({ 'node_modules/cross-spawn': v }));
    assert.equal(r.status, 0, `${v}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, new RegExp(`cross-spawn ${v.replace(/\./g, '\\.')}`));
  }
});

test('check finds an old copy nested anywhere (lib/vscode, a scoped package\'s own node_modules)', () => {
  const r = check(tree({ 'node_modules/cross-spawn': '7.1.0', 'lib/vscode/node_modules/@x/y/node_modules/cross-spawn': '6.0.5' }));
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
