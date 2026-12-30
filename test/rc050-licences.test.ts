import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.5.0 licence polish (RC report rc050-integrate §6 residual 4, from LICENCE-SCAN.md): the notices the shipped files
// need, and what the installers really put in the app. The notice texts are the upstream LICENSE files, verbatim:
// github.com/supertone-inc/supertonic LICENSE (MIT, Supertone Inc.) and github.com/cmusphinx/cmudict LICENSE (BSD-2).
const REPO = path.resolve(import.meta.dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(REPO, p), 'utf8');

test('web/vendor/voice/LICENSES.txt carries the Supertonic helper and CMUdict notice texts', () => {
  const t = read('web/vendor/voice/LICENSES.txt');
  const section = (name: string) => t.split(/\n\n(?=====\s)/).find((x) => x.startsWith(`==== ${name}`)) ?? '';
  const st = section('supertonic-helper.js');
  assert.match(st, /Copyright \(c\) 2025 Supertone Inc\./);
  assert.match(st, /Permission is hereby granted, free of charge/);
  assert.match(st, /THE SOFTWARE IS PROVIDED "AS IS"/);
  const cmu = section('kitten-g2p-en.tsv');
  assert.match(cmu, /Copyright \(C\) 1993-2015 Carnegie Mellon University\. All rights reserved\./);
  assert.match(cmu, /Redistributions in binary form must reproduce the above copyright/);
  assert.match(cmu, /misaki/i, 'the table is merged from misaki (Apache-2.0) too');
  // The vendored npm packages are still first, and the checksum the build records matches the file.
  assert.ok(t.startsWith('==== @huggingface/transformers '));
  const v = JSON.parse(read('web/vendor/voice/VERSIONS.json'));
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO, 'web/vendor/voice/LICENSES.txt'))).digest('hex'), v.sha256['LICENSES.txt']);
});

test('scripts/build-voice-vendor.mjs keeps the vendored (non-npm) notices when it rewrites LICENSES.txt', () => {
  const s = read('scripts/build-voice-vendor.mjs');
  assert.match(s, /supertonic-helper\.js/);
  assert.match(s, /kitten-g2p-en\.tsv/);
});

test('THIRD_PARTY_LICENSES.md discloses FFmpeg (LGPL-2.1-or-later) on its own, with where its notice is in each app', () => {
  const t = read('THIRD_PARTY_LICENSES.md');
  const ff = t.split(/\n(?=#{2,3} )/).find((x) => /^#{2,3} FFmpeg/.test(x)) ?? '';
  assert.ok(ff, 'an FFmpeg heading');
  assert.match(ff, /LGPL-2\.1-or-later/);
  assert.match(ff, /ffmpeg\.dll/);
  assert.match(ff, /libffmpeg\.dylib/);
  assert.match(ff, /Contents\/Resources\/licenses\/LICENSES\.chromium\.html/, 'macOS: where the packager puts the notice');
  assert.match(ff, /LICENSES\.chromium\.html/);
  assert.match(ff, /chromium\.googlesource\.com\/chromium\/third_party\/ffmpeg/, 'the source offer');
});

test('the Windows build pins Node 24.24.0 in CI, the same as the macOS packager', () => {
  const wf = read('.github/workflows/build-windows-native.yml');
  assert.match(wf, /node-version: '24\.24\.0'/);
  assert.doesNotMatch(wf, /node-version: 24\s*$/m);
  assert.match(read('scripts/package-macos-native.sh'), /DEFAULT_NODE_VERSION="24\.24\.0"/);
});

test('the macOS packager leaves the dev-only packages out of a dev checkout’s node_modules (as npm ci --omit=dev does on Windows)', () => {
  const lock = JSON.parse(read('package-lock.json'));
  const dev = Object.entries(lock.packages as Record<string, { dev?: boolean }>).filter(([k, v]) => k && v.dev).map(([k]) => k.replace(/^node_modules\//, ''));
  for (const p of ['fast-check', 'pure-rand', 'undici-types', 'typescript', '@types/node']) assert.ok(dev.includes(p), `${p} is dev-only in package-lock.json`);
  assert.ok(fs.existsSync(path.join(REPO, 'node_modules', 'fast-check')), 'this checkout is a dev checkout (npm ci with dev packages)');

  const out = tmpDir('rc050-macpkg-');
  const r = spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', out, '--no-electron', '--no-node-bundle', '--no-tar', '--no-dmg'], { encoding: 'utf8', env: { ...process.env, KRIYA_PACKAGE_OS: 'Linux' }, timeout: 180_000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const nm = path.join(out, 'Kriya One.app', 'Contents', 'Resources', 'kriya', 'node_modules');
  for (const p of dev) assert.ok(!fs.existsSync(path.join(nm, p)), `${p} must not be in the app`);
  for (const p of ['express', 'ajv']) assert.ok(fs.existsSync(path.join(nm, p, 'package.json')), `${p} (runtime) is in the app`);
  // No .bin link left pointing at a package that was left out (codesign --verify --deep --strict).
  const bin = path.join(nm, '.bin');
  if (fs.existsSync(bin)) for (const l of fs.readdirSync(bin)) assert.ok(fs.existsSync(path.join(bin, l)), `dangling .bin/${l}`);
  fs.rmSync(out, { recursive: true, force: true });
});


test('a package of the server for AI agents that names no licence in its lock file is in THIRD_PARTY_LICENSES.md', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(REPO, 'templates', 'webapp-agents', 'package-lock.json'), 'utf8'));
  const mute = Object.entries<any>(lock.packages).filter(([p, v]) => p && !v.license).map(([p, v]) => `\`${p.split('node_modules/').pop()}\` ${v.version}`);
  assert.deepEqual(mute, ['`limiter` 1.1.5']);
  const listed = fs.readFileSync(path.join(REPO, 'THIRD_PARTY_LICENSES.md'), 'utf8');
  for (const m of mute) assert.ok(listed.includes(m), m);
});
