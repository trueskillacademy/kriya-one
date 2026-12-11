// The supply chain (docs/SECURITY-SUPPLY-CHAIN.md): the lock file stays off the versions with known advisories that
// 0.4.11 bumped past (all from @modelcontextprotocol/sdk), scripts/sbom.sh's arguments, and the severity counts of
// scripts/ci-local.mjs --security (scripts/security-counts.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: a plain .mjs script, no types
import { countSeverities, fmtCounts } from '../scripts/security-counts.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(REPO, 'package-lock.json'), 'utf8'));

const v = (s: string) => s.split('-')[0].split('.').map(Number);
const atLeast = (have: string, min: string) => {
  const [a, b] = [v(have), v(min)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};

// package → the first version without the advisories (OSV / GitHub advisory ids in docs/SECURITY-SUPPLY-CHAIN.md).
const FIXED: Record<string, string> = {
  'cross-spawn': '7.1.0', // GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh (Windows only)
  'body-parser': '2.4.0', // GHSA-27r3-jxmh-p828
  hono: '4.13.16', // GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v, GHSA-3gg2-335m-rxc6
  '@hono/node-server': '2.1.6', // GHSA-jpvv-r467-5p4w, GHSA-qv5m-9pm6-hqp3
  'fast-uri': '3.1.9', // GHSA-w74x-v6f9-j3xg, GHSA-xhq7-xmqj-769h, GHSA-wjr9-j795-jxcr, GHSA-333x-w4r6-6crp
};

test('the lock file has no copy of a package below the version that fixed its advisories', () => {
  const below: string[] = [];
  for (const [p, meta] of Object.entries(lock.packages as Record<string, { version?: string }>)) {
    const name = p.replace(/^.*node_modules\//, '');
    const min = FIXED[name];
    if (min && meta.version && !atLeast(meta.version, min)) below.push(`${p}@${meta.version} (< ${min})`);
  }
  assert.deepEqual(below, []);
});

test('scripts/sbom.sh: --help, an unknown argument, no image option', () => {
  const sh = (...args: string[]) => spawnSync('bash', [path.join(REPO, 'scripts/sbom.sh'), ...args], { encoding: 'utf8', env: { ...process.env, SYFT: process.execPath } });
  const help = sh('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /CycloneDX 1\.6 JSON and SPDX 2\.3 JSON/);
  assert.doesNotMatch(help.stdout, /--image|docker/i, 'no image SBOM: the release is native archives');
  const bad = sh('--nope');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown argument --nope/);
  assert.equal(sh('--image', 'x').status, 2, '--image is gone');
  const missing = spawnSync('bash', [path.join(REPO, 'scripts/sbom.sh')], { encoding: 'utf8', env: { ...process.env, SYFT: '/nonexistent/syft' } });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /syft not found/);
});

test('security-counts: OSV groups (aliases once), npm audit metadata, Trivy findings; most severe first', () => {
  const osv = {
    results: [{ packages: [
      { package: { name: 'cross-spawn' }, groups: [{ ids: ['GHSA-a', 'CVE-1'] }, { ids: ['GHSA-b'], max_severity: '7.5' }],
        vulnerabilities: [{ id: 'GHSA-a', database_specific: { severity: 'CRITICAL' } }, { id: 'CVE-1' }, { id: 'GHSA-b' }] },
      { package: { name: 'x' }, vulnerabilities: [{ id: 'GHSA-c', database_specific: { severity: 'MODERATE' } }] },
    ] }],
  };
  assert.deepEqual(countSeverities('osv', osv), { critical: 1, high: 1, moderate: 1 });
  assert.deepEqual(countSeverities('npm', { metadata: { vulnerabilities: { info: 0, low: 2, moderate: 0, high: 1, critical: 0, total: 3 } } }), { low: 2, high: 1 });
  const trivy = { Results: [{ Vulnerabilities: [{ Severity: 'HIGH' }, { Severity: 'MEDIUM' }] }, { Target: 'no findings' }] };
  assert.deepEqual(countSeverities('trivy', trivy), { high: 1, moderate: 1 });
  assert.equal(fmtCounts({ low: 2, critical: 1, high: 0 }), '1 critical, 2 low');
  assert.equal(fmtCounts({}), 'none');
  assert.throws(() => countSeverities('nope', {}), /unknown scanner/);
});
