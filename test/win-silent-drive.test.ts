// The OS view stayed empty (2 Jan 2027, Windows 11): a drive of that PC did not answer, PowerShell asks every drive when it
// starts, and Windows can't end a program that waits for such a drive. spawnSync's time limit waits for that end, so the
// whole server stood still. Played here with a program whose own child keeps its output open: spawnSync waits for that too.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { existingDrives } from '../server/osfiles.ts';
import { runInTime } from '../server/runintime.ts';

const node = process.execPath;
const STUCK = `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},9000)'],{stdio:['ignore','inherit','inherit']});process.stdout.write('half');setTimeout(()=>{},9000)`;

test('a program that can’t be ended: back in time, with what it said so far', () => {
  const t = Date.now();
  const r = runInTime(node, ['-e', STUCK], { timeout: 1000 });
  assert.ok(Date.now() - t < 4000, `${Date.now() - t} ms`);
  assert.equal(r.status, null);
  assert.equal(r.stdout, 'half');
  assert.match(String(r.error), /did not answer/);
});

test('after that it is not asked again for a while: one wait, not one for each page', () => {
  const t = Date.now();
  assert.match(String(runInTime(node, ['-e', '1'], { timeout: 1000 }, t + 1000).error), /did not answer/);
  assert.ok(Date.now() - t < 300);
  assert.equal(runInTime(node, ['-e', '1'], { timeout: 5000 }, t + 1000).status, 0, 'a call with more patience is: a slow PC is not a dead drive (the vault’s key after the graphics chip)');
  assert.equal(runInTime(node, ['-e', '1'], { timeout: 1000 }, t + 11 * 60_000).status, 0, 'later it is');
});

test('else as spawnSync: what it gets, what it says, how it ends; a program that is not there', () => {
  const later = Date.now() + 30 * 60_000;
  const r = runInTime(node, ['-e', `process.stdin.on('data',(d)=>{process.stdout.write('ü'+d);process.stderr.write('no');process.exitCode=3})`], { timeout: 5000, input: 'key', env: { ...process.env, A: '1' } }, later);
  assert.deepEqual([r.status, r.stdout, r.stderr, r.error], [3, 'ükey', 'no', undefined]);
  assert.match(String(runInTime(path.join(import.meta.dirname, 'no-such-program'), [], { timeout: 5000 }, later).error), /ENOENT/);
});

test('the drives in the folder picker: those that answer, and the server goes on meanwhile', async () => {
  let beats = 0;
  const beat = setInterval(() => beats++, 50);
  const t = Date.now();
  const got = await existingDrives(`const l=process.argv[1];for(const d of l)d==='E'?setTimeout(()=>{},9000):d==='F'&&process.stdout.write(d)`, 1000);
  clearInterval(beat);
  assert.deepEqual(got, ['F:\\']);
  assert.ok(Date.now() - t < 3000 && beats > 5, `${beats}`);
});

test('no PowerShell or wmic under spawnSync in the server on Windows', () => {
  for (const f of ['cpufeatures.ts', 'voicehost.ts', 'voicehw.ts', 'keychain.ts']) {
    const s = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', f), 'utf8');
    assert.doesNotMatch(s, /spawnSync\(\s*(?:'powershell|'wmic|file|cmd|ps)/, f);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'osfiles.ts'), 'utf8'), /existsSync\(`\$\{l\}/);
});
