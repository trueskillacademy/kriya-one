#!/usr/bin/env node
// NAT-MACX64 · the unit suite on Node.js 22 LTS too (npm run test:node22). The Intel Mac app bundles Node.js 22.24.0
// (Node 24's darwin-x64 build needs macOS 13.5) and kriya-native.sh downloads 22 on an Intel Mac below 13.5, so
// nothing in the server may silently need Node 24. This runs scripts/test.mjs under Node.js 22.24.0:
//   node scripts/test-node22.mjs [unit] [scripts/test.mjs options and files…]
// Node 22: KRIYA_NODE22 (a node binary), else node_modules/.cache/node22/ (downloaded once from nodejs.org, its
// SHA-256 pinned below AND checked against SHASUMS256.txt). Test files that fail on Node 22 for a reason outside the
// code (a Node 22 test-runner quirk) are listed in scripts/node22-known-failures.txt with why; any other failed file
// fails this run, and a listed one that passes is reported (take it off the list).
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const NODE22 = '22.24.0';
/** nodejs.org/dist/v22.24.0/SHASUMS256.txt, the .tar.gz of each platform this lane runs on. */
export const NODE22_PINS = {
  'darwin-arm64': '3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b',
  'darwin-x64': 'c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741',
  'linux-arm64': 'c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85',
  'linux-x64': '041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463',
};

/** scripts/node22-known-failures.txt → Map(file → why). */
export function knownFailures(text) {
  const out = new Map();
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [file, ...why] = line.split('#');
    out.set(file.trim(), why.join('#').trim());
  }
  return out;
}

/** The verdict on a run: the failed files not on the list fail it; listed ones that passed are reported. */
export function verdict(failed, known) {
  return { fresh: failed.filter((f) => !known.has(f)), knownFailed: failed.filter((f) => known.has(f)), knownPassed: [...known.keys()].filter((f) => !failed.includes(f)) };
}

async function node22() {
  if (process.env.KRIYA_NODE22) return process.env.KRIYA_NODE22;
  const key = `${process.platform}-${process.arch}`;
  const pin = NODE22_PINS[key];
  if (!pin) throw new Error(`no Node.js ${NODE22} pin for ${key}: set KRIYA_NODE22 to a Node 22 binary`);
  const name = `node-v${NODE22}-${key}`;
  const dir = path.join(REPO, 'node_modules', '.cache', 'node22');
  const bin = path.join(dir, name, 'bin', 'node');
  if (fs.existsSync(bin)) return bin;
  fs.mkdirSync(dir, { recursive: true });
  const base = `https://nodejs.org/dist/v${NODE22}`;
  console.log(`test-node22: downloading ${base}/${name}.tar.gz`);
  const [sums, tgz] = await Promise.all([`${base}/SHASUMS256.txt`, `${base}/${name}.tar.gz`].map(async (u) => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }));
  const got = crypto.createHash('sha256').update(tgz).digest('hex');
  const listed = sums.toString('utf8').match(new RegExp(`^([0-9a-f]{64})  ${name}\\.tar\\.gz$`, 'm'))?.[1];
  if (got !== pin || listed !== pin) throw new Error(`${name}.tar.gz: SHA-256 ${got}, pinned ${pin}, SHASUMS256.txt ${listed ?? 'none'}`);
  const file = path.join(dir, `${name}.tar.gz`);
  fs.writeFileSync(file, tgz);
  const x = spawnSync('tar', ['-xzf', file, '-C', dir], { stdio: 'inherit' });
  fs.rmSync(file, { force: true });
  if (x.status !== 0 || !fs.existsSync(bin)) throw new Error(`couldn't unpack ${name}.tar.gz`);
  return bin;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const bin = await node22();
  const v = spawnSync(bin, ['-v'], { encoding: 'utf8' }).stdout.trim();
  if (!v.startsWith('v22.')) throw new Error(`${bin} is ${v || 'not runnable'}, not Node.js 22`);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-test-node22-'));
  console.log(`test-node22: the unit suite on Node.js ${v} (${bin})`);
  const suite = args.some((a) => ['unit', 'browser', 'tools', 'all'].includes(a)) ? [] : ['unit'];
  const r = spawnSync(bin, [path.join(REPO, 'scripts', 'test.mjs'), ...suite, ...args], {
    cwd: REPO,
    stdio: 'inherit',
    // Node 22 first on PATH: what the tests spawn as `node` is 22 too.
    env: { ...process.env, PATH: `${path.dirname(bin)}${path.delimiter}${process.env.PATH}`, KRIYA_TEST_STATE: state },
  });
  let failed = [];
  try {
    failed = JSON.parse(fs.readFileSync(path.join(state, 'last-failed.json'), 'utf8'));
  } catch {}
  fs.rmSync(state, { recursive: true, force: true });
  const known = knownFailures(fs.readFileSync(path.join(REPO, 'scripts', 'node22-known-failures.txt'), 'utf8'));
  const res = verdict(failed, known);
  console.log(`\ntest-node22 (Node.js ${v}):`);
  for (const f of res.knownFailed) console.log(`  known on Node 22: ${f}  (${known.get(f)})`);
  if (args.every((a) => a.startsWith('-') || ['unit', 'all'].includes(a))) for (const f of res.knownPassed) console.log(`  known failure that passed (take it off scripts/node22-known-failures.txt?): ${f}`);
  if (res.fresh.length) console.log(`  FAILED on Node 22: ${res.fresh.join(' ')}`);
  console.log(res.fresh.length || (r.status !== 0 && !failed.length) ? 'test-node22: FAIL' : 'test-node22: ok');
  process.exit(res.fresh.length || (r.status !== 0 && !failed.length) ? 1 : 0);
}
