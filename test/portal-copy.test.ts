import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// scripts/portal-copy.sh puts dist/portal/ (npm run stage:portal) into the portal's release/kriya-host/. A Kriya One
// updates its machines' Kriya Host to its own version from <portal>/host/<its version>/ (KH1), so the portal must keep
// serving the host versions of the Kriya Ones still in use, not only the newest: portal-copy keeps the last 3
// host/<version>/ folders already in the portal next to the one it copies (KRIYA_HOST_KEEP changes the count).

const SCRIPT = path.resolve(import.meta.dirname, '..', 'scripts', 'portal-copy.sh');
const sha = (b: string) => crypto.createHash('sha256').update(b).digest('hex');

function hostDir(root: string, v: string, opts: { corrupt?: boolean } = {}) {
  const d = path.join(root, 'host', v);
  fs.mkdirSync(d, { recursive: true });
  const bin = `kriya-host ${v}\n`;
  fs.writeFileSync(path.join(d, 'kriya-host-linux-arm64'), opts.corrupt ? 'tampered\n' : bin);
  fs.writeFileSync(path.join(d, 'SHA256SUMS'), `${sha(bin)}  kriya-host-linux-arm64\n`);
}

function setup(stageV: string, portalVs: string[]) {
  const repo = tmpDir('portal-copy-repo-');
  fs.mkdirSync(path.join(repo, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(repo, 'scripts', 'portal-copy.sh'));
  const src = path.join(repo, 'dist', 'portal');
  hostDir(src, stageV);
  fs.writeFileSync(path.join(src, 'host', 'latest.json'), JSON.stringify({ version: stageV }) + '\n');
  fs.writeFileSync(path.join(src, 'kriya-host.tgz'), 'tgz\n');
  fs.writeFileSync(path.join(src, 'SHA256SUMS'), `${sha('tgz\n')}  kriya-host.tgz\n`);
  const portal = tmpDir('portal-copy-portal-');
  fs.writeFileSync(path.join(portal, 'build.sh'), '#!/bin/sh\n');
  const kh = path.join(portal, 'release', 'kriya-host');
  for (const v of portalVs) hostDir(kh, v);
  if (portalVs.length) fs.writeFileSync(path.join(kh, 'host', 'latest.json'), JSON.stringify({ version: portalVs.at(-1) }) + '\n');
  return { repo, portal, kh };
}

function run(repo: string, portal: string, env: Record<string, string> = {}) {
  return spawnSync('sh', [path.join(repo, 'scripts', 'portal-copy.sh'), portal], { encoding: 'utf8', env: { ...process.env, ...env } });
}
const versions = (kh: string) =>
  fs
    .readdirSync(path.join(kh, 'host'))
    .filter((n) => n !== 'latest.json')
    .sort();

test('keeps the newest 3 host versions: the copied one and the 2 newest already in the portal', () => {
  const { repo, portal, kh } = setup('0.4.15', ['0.4.11', '0.4.12', '0.4.13', '0.4.14']);
  const r = run(repo, portal);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(versions(kh), ['0.4.13', '0.4.14', '0.4.15']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(kh, 'host', 'latest.json'), 'utf8')), { version: '0.4.15' });
  // the kept folders are intact, the launchers are the staged ones
  assert.equal(fs.readFileSync(path.join(kh, 'host', '0.4.13', 'kriya-host-linux-arm64'), 'utf8'), 'kriya-host 0.4.13\n');
  assert.equal(fs.readFileSync(path.join(kh, 'kriya-host.tgz'), 'utf8'), 'tgz\n');
  assert.match(r.stdout, /kept host\/0\.4\.14 host\/0\.4\.13;/);
  assert.match(r.stdout, /dropped host\/0\.4\.12 host\/0\.4\.11;/);
});

test('versions sort as versions (0.4.9 < 0.4.10), a pre-release before its release', () => {
  const { repo, portal, kh } = setup('0.4.10', ['0.4.8', '0.4.9', '0.4.10-rc.1']);
  assert.equal(run(repo, portal).status, 0);
  assert.deepEqual(versions(kh), ['0.4.10', '0.4.10-rc.1', '0.4.9']);
});

test('copying the same version again replaces it with the staged one and keeps the others', () => {
  const { repo, portal, kh } = setup('0.4.14', ['0.4.12', '0.4.13', '0.4.14']);
  fs.writeFileSync(path.join(kh, 'host', '0.4.14', 'stale-file'), 'x');
  assert.equal(run(repo, portal).status, 0);
  assert.deepEqual(versions(kh), ['0.4.12', '0.4.13', '0.4.14']);
  assert.ok(!fs.existsSync(path.join(kh, 'host', '0.4.14', 'stale-file')));
});

test('an older version copied (a fix release) is kept, with the 2 newest', () => {
  const { repo, portal, kh } = setup('0.4.13', ['0.4.12', '0.4.14', '0.4.15']);
  assert.equal(run(repo, portal).status, 0);
  assert.deepEqual(versions(kh), ['0.4.13', '0.4.14', '0.4.15']);
});

test('KRIYA_HOST_KEEP sets the count; 1 keeps only the copied version', () => {
  const a = setup('0.4.15', ['0.4.11', '0.4.12', '0.4.13', '0.4.14']);
  assert.equal(run(a.repo, a.portal, { KRIYA_HOST_KEEP: '5' }).status, 0);
  assert.deepEqual(versions(a.kh), ['0.4.11', '0.4.12', '0.4.13', '0.4.14', '0.4.15']);
  const b = setup('0.4.15', ['0.4.13', '0.4.14']);
  assert.equal(run(b.repo, b.portal, { KRIYA_HOST_KEEP: '1' }).status, 0);
  assert.deepEqual(versions(b.kh), ['0.4.15']);
  const c = setup('0.4.15', ['0.4.14']);
  const r = run(c.repo, c.portal, { KRIYA_HOST_KEEP: 'x' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /KRIYA_HOST_KEEP/);
});

test('a kept folder that fails its SHA256SUMS stops the copy and changes nothing', () => {
  const { repo, portal, kh } = setup('0.4.15', ['0.4.13']);
  hostDir(path.join(portal, 'release', 'kriya-host'), '0.4.14', { corrupt: true });
  const r = run(repo, portal);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /0\.4\.14/);
  assert.deepEqual(versions(kh), ['0.4.13', '0.4.14']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(kh, 'host', 'latest.json'), 'utf8')), { version: '0.4.13' });
  assert.ok(!fs.existsSync(path.join(portal, 'release', '.kriya-host.next')));
});

test('a portal without release/kriya-host/ yet gets just the staged version', () => {
  const { repo, portal, kh } = setup('0.4.15', []);
  assert.equal(run(repo, portal).status, 0);
  assert.deepEqual(versions(kh), ['0.4.15']);
});
