// Where the tool keeps its state (lib/device.mjs STATE): ANDROID_DEVICE_STATE when set, else $UPA_HOME/tool-data/
// android-device (the tool folder is read-only in the agent image: batch 9's server died at import making state/
// there), else <tool dir>/state for a standalone run. Each case imports lib/device.mjs in a fresh node.
// Usage: node test/state-test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = path.resolve(import.meta.dirname, '..');
let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); }
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-state-'));

function stateWith(env) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ANDROID_DEVICE_STATE' && k !== 'UPA_HOME'));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const D = await import(${JSON.stringify(path.join(DIR, 'lib/device.mjs'))}); console.log(D.STATE);`], { env: { ...clean, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

await check('UPA_HOME set, no ANDROID_DEVICE_STATE: $UPA_HOME/tool-data/android-device, made on import', () => {
  const home = path.join(tmp, 'home');
  const s = stateWith({ UPA_HOME: home });
  assert.equal(s, path.join(home, 'tool-data', 'android-device'));
  assert.ok(fs.statSync(s).isDirectory());
});

await check('ANDROID_DEVICE_STATE wins over UPA_HOME (relative to the tool folder, as before)', () => {
  const own = path.join(tmp, 'own');
  assert.equal(stateWith({ UPA_HOME: path.join(tmp, 'home2'), ANDROID_DEVICE_STATE: own }), own);
  assert.ok(!fs.existsSync(path.join(tmp, 'home2')));
});

if (process.getuid?.() !== 0) await check('the tool folder read-only and UPA_HOME set: the import does not write there', () => {
  // A copy of the tool with its folder read-only (as /opt/upa/tools is for the agent user).
  const copy = path.join(tmp, 'ro-tool');
  fs.cpSync(DIR, copy, { recursive: true, filter: (f) => !f.includes(`${path.sep}state`) && !f.includes(`${path.sep}test${path.sep}`) });
  fs.chmodSync(copy, 0o555);
  try {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ANDROID_DEVICE_STATE'));
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const D = await import(${JSON.stringify(path.join(copy, 'lib/device.mjs'))}); console.log(D.STATE);`], { env: { ...clean, UPA_HOME: path.join(tmp, 'home3') }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), path.join(tmp, 'home3', 'tool-data', 'android-device'));
    assert.ok(!fs.existsSync(path.join(copy, 'state')));
  } finally {
    fs.chmodSync(copy, 0o755);
  }
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
