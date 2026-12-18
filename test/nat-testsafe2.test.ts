// NAT-TESTSAFE2 (Mac test-only follow-ups, found by the 15 Dec Mac full suite):
//  1. updater-fault-injection F4 and nat-d1 ran kriya-native.sh with no KRIYA_LAUNCH_AGENTS_DIR of their own, so the
//     NAT-TESTSAFE1 guard (rightly) refused them on a plain Mac `npm test`. Each now passes a temp folder of its own.
//     Checked here on any OS: KRIYA_NATIVE_OS=Darwin makes kriya-native.sh take its macOS paths (and its guard).
//  2. scripts/test.mjs crashed on macOS with ENOTEMPTY in rmSync of a file's temp folder while a process the file
//     left behind still wrote into it (the runner's sweep of leaked processes is Linux-only): the removal now retries,
//     and a folder that still can't go is reported, never a crash (scripts/test-rmtree.mjs).
//  3. (0.5.7 Mac gate) nat-d1's "deb maintainer scripts" test failed on macOS: scripts/deb-user-units.sh runs
//     `timeout 30 systemctl …`, and macOS has no `timeout`. nat-d1's stub bin now has one (it runs its arguments).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..');
// A path, not a literal: the .mjs has no type declarations (as the other scripts/ imports in test/).
const RMTREE = path.join(REPO, 'scripts', 'test-rmtree.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nat-testsafe2-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Run a test file (optionally one test) as a plain `npm test` on a Mac would: no KRIYA_LAUNCH_AGENTS_DIR given. */
function runAsMac(file: string, pattern?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_NATIVE_OS: 'Darwin' };
  for (const k of ['KRIYA_LAUNCH_AGENTS_DIR', 'NODE_TEST_CONTEXT']) delete env[k];
  const args = ['--test', '--test-reporter=spec', ...(pattern ? [`--test-name-pattern=${pattern}`] : []), path.join(REPO, 'test', file)];
  return spawnSync(process.execPath, args, { cwd: REPO, env, encoding: 'utf8', timeout: 240_000 });
}

describe('NAT-TESTSAFE2: Mac-safe test runs', () => {
  test('updater-fault-injection F4 gives kriya-native.sh a KRIYA_LAUNCH_AGENTS_DIR of its own (macOS paths)', { timeout: 250_000 }, () => {
    const r = runAsMac('updater-fault-injection.test.ts', '^F4: kill -9 between the two renames');
    const out = `${r.stdout}${r.stderr}`;
    assert.doesNotMatch(out, /refused under node:test/, out);
    assert.equal(r.status, 0, out);
    assert.match(out, /ℹ pass [1-9]/);
  });

  test('nat-d1 gives kriya-native.sh a KRIYA_LAUNCH_AGENTS_DIR of its own and tests the Linux unit wherever it runs', { timeout: 250_000 }, () => {
    const r = runAsMac('nat-d1-deb-user-units.test.ts');
    const out = `${r.stdout}${r.stderr}`;
    assert.doesNotMatch(out, /refused under node:test/, out);
    assert.equal(r.status, 0, out);
  });

  test('rmTree retries ENOTEMPTY and never throws (scripts/test-rmtree.mjs)', async () => {
    const { rmTree } = await import(RMTREE);
    // A folder a leaked process keeps writing into: the first tries see ENOTEMPTY, then it goes.
    let calls = 0;
    const flaky = (_p: string) => {
      calls++;
      if (calls < 3) throw Object.assign(new Error('ENOTEMPTY: directory not empty, rmdir'), { code: 'ENOTEMPTY' });
    };
    assert.equal(rmTree('/x/flaky', { rm: flaky, tries: 5, delayMs: 1 }), true);
    assert.equal(calls, 3);
    // One that never goes: reported (false + a warning), not thrown.
    const warned: string[] = [];
    const never = () => {
      throw Object.assign(new Error('ENOTEMPTY: directory not empty'), { code: 'ENOTEMPTY' });
    };
    assert.equal(rmTree('/x/never', { rm: never, tries: 3, delayMs: 1, warn: (m: string) => warned.push(m) }), false);
    assert.match(warned.join('\n'), /could not remove \/x\/never.*ENOTEMPTY/);
    // Any other error is not retried and not thrown either.
    let n = 0;
    const denied = () => {
      n++;
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    };
    assert.equal(rmTree('/x/eacces', { rm: denied, tries: 5, delayMs: 1, warn: () => {} }), false);
    assert.equal(n, 1);
  });

  test('rmTree removes a real folder while a process still writes into it', async () => {
    const { rmTree } = await import(RMTREE);
    const dir = path.join(tmp, 'busy');
    fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(dir, 'a', 'b', `f${i}`), 'x');
    // The writer stops after ~300 ms (like a leaked server that dies a moment later).
    const w = spawn(process.execPath, ['-e', `const fs=require('fs');const p=require('path');const end=Date.now()+300;let i=0;while(Date.now()<end){try{fs.writeFileSync(p.join(${JSON.stringify(dir)},'a','b','w'+(i++)),'x')}catch{}}`], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 50));
    let ok = false;
    assert.doesNotThrow(() => { ok = rmTree(dir, { tries: 20, delayMs: 50, warn: () => {} }); });
    await new Promise((r) => w.once('exit', r));
    if (!ok) ok = rmTree(dir, { warn: () => {} });
    assert.equal(ok, true);
    assert.equal(fs.existsSync(dir), false);
  });

  test('nat-d1 stubs `timeout` whenever the deb user-units script uses it (macOS has no timeout)', () => {
    const units = fs.readFileSync(path.join(REPO, 'scripts', 'deb-user-units.sh'), 'utf8');
    const d1 = fs.readFileSync(path.join(REPO, 'test', 'nat-d1-deb-user-units.test.ts'), 'utf8');
    if (/(^|[\s|&;(])timeout\s/m.test(units)) assert.match(d1, /sh\('timeout', 'shift; exec "\$@"'\)/, 'stubBin must provide timeout');
    // The stub behaves like `timeout N cmd …` for the script: it drops N and runs the rest.
    const bin = path.join(tmp, 'tbin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'timeout'), '#!/bin/sh\nshift; exec "$@"\n', { mode: 0o755 });
    const r = spawnSync('sh', ['-c', 'timeout 30 echo ran "$1"', 'sh', 'ok'], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    assert.equal(r.stdout.trim(), 'ran ok');
  });

  test('scripts/test.mjs removes its temp folders only through rmTree', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts', 'test.mjs'), 'utf8');
    assert.match(src, /from '\.\/test-rmtree\.mjs'/);
    assert.doesNotMatch(src, /fs\.rmSync\((dir|RUN),/, 'a bare fs.rmSync of a run folder can crash the runner on macOS');
  });
});
