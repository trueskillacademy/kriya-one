// scripts/portal-stage.mjs with its temporary folder on another filesystem than --out: Ubuntu 26.04 mounts /tmp as
// tmpfs, and renameSync(<tmp>/x.tgz, <out>/x.tgz) failed there with EXDEV (Desk x86 gate, 0.5.7 RC). Real: the script,
// npm pack. Stand-ins: the kriya-host binaries (--bin-dir). The two filesystems: TMPDIR on /dev/shm (tmpfs), --out
// under the repo's dist/ (skipped where the two are the same filesystem, or there is no /dev/shm).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..');
const SHM = '/dev/shm';
const crossFs = (() => {
  try {
    fs.mkdirSync(path.join(REPO, 'dist'), { recursive: true });
    return fs.statSync(SHM).isDirectory() && fs.statSync(SHM).dev !== fs.statSync(path.join(REPO, 'dist')).dev;
  } catch {
    return false;
  }
})();
const made: string[] = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

test('portal-stage: the launchers are staged when the temporary folder is on another filesystem (tmpfs /tmp)', { skip: crossFs ? false : 'needs /dev/shm on another filesystem than the repo', timeout: 120_000 }, () => {
  const tmp = fs.mkdtempSync(path.join(SHM, 'kriya-portal-stage-test-'));
  const work = fs.mkdtempSync(path.join(REPO, 'dist', 'portal-stage-test-'));
  made.push(tmp, work);
  const bins = path.join(work, 'bins');
  fs.mkdirSync(bins);
  fs.writeFileSync(path.join(bins, 'kriya-host-linux-amd64'), '#!/bin/sh\necho stand-in\n');
  const out = path.join(work, 'out');
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'portal-stage.mjs'), '--bin-dir', bins, '--targets', 'linux/amd64', '--out', out], {
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: tmp },
    timeout: 110_000,
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const n of ['kriya-host.tgz', 'kriya-clicker.tgz']) assert.ok(fs.statSync(path.join(out, n)).size > 0, n);
  assert.match(fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8'), /^[0-9a-f]{64} {2}kriya-host\.tgz\n[0-9a-f]{64} {2}kriya-clicker\.tgz\n$/);
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.startsWith('kriya-portal-stage-')), [], 'no staging folder left in the temporary folder');
  assert.deepEqual(fs.readdirSync(out).filter((f) => f.startsWith('.')), [], 'no staging folder left in --out');
});
