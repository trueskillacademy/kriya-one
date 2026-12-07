// JAIL3 (b): browser_screenshot for a worker. The browser's own folder (tool-data/web-browser: the profile with the
// user's logins) is denied to workers, so a path there was useless to them. A worker (UPA_CALLER=worker) gets the
// image inline (MCP image content) and a copy in its own folder (UPA_WORKER_FOLDER/.screenshots/), never a path in
// the browser's folder; the master keeps the path as before. Red team: a worker folder that is (or links into) the
// browser's folder is refused, so nothing is written there and no path into it is returned.
//   node tools/web-browser/test/shots-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-shots-'));
const STATE = path.join(ROOT, 'tool-data', 'web-browser');
fs.mkdirSync(path.join(STATE, 'profile', 'Default'), { recursive: true });
fs.writeFileSync(path.join(STATE, 'profile', 'Default', 'Cookies'), 'SECRET-COOKIES');
process.env.WEB_BROWSER_STATE = STATE;
const { callerOf, shotPlan, shotResult, saveShot } = await import('../lib/shots.mjs');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'); // enough of a PNG for these tests
const WORKER = path.join(ROOT, 'workspaces', 'three-page');
fs.mkdirSync(WORKER, { recursive: true });
const stamp = '2026-12-07T10-00-00-000Z';

test('who calls: the master by default, a worker when the server says so (with its folder)', () => {
  assert.deepEqual(callerOf({}), { worker: false, folder: null });
  assert.deepEqual(callerOf({ UPA_CALLER: 'worker', UPA_WORKER_FOLDER: WORKER }), { worker: true, folder: WORKER });
  assert.deepEqual(callerOf({ UPA_CALLER: 'worker' }), { worker: true, folder: null }, 'a worker without a folder is still a worker');
});

test('the master: a path in the browser folder, as before, no inline image unless asked', () => {
  const p = shotPlan({ env: {}, state: STATE, session: 'main', stamp });
  assert.equal(p.file, path.join(STATE, 'screenshots', `shot-${stamp}.png`));
  assert.equal(p.inline, false);
  assert.equal(shotPlan({ env: {}, state: STATE, session: 'main', stamp, inline: true }).inline, true);
});

test('a worker: the copy goes to its own folder, inline by default (not for a full page)', () => {
  const env = { UPA_CALLER: 'worker', UPA_WORKER_FOLDER: WORKER };
  const p = shotPlan({ env, state: STATE, session: 'w-three', stamp });
  assert.equal(p.file, path.join(WORKER, '.screenshots', `shot-${stamp}-w-three.png`));
  assert.ok(!p.file.startsWith(STATE), 'never in the browser folder');
  assert.equal(p.inline, true);
  assert.equal(shotPlan({ env, state: STATE, session: 'w-three', stamp, fullPage: true }).inline, false, 'a full page is long: the file only');
  assert.equal(shotPlan({ env, state: STATE, session: 'w-three', stamp, fullPage: true, inline: true }).inline, true, 'unless asked');
  assert.equal(shotPlan({ env, state: STATE, session: 'w-three', stamp, inline: false }).inline, false);
});

test('a worker with no usable folder: inline only, no file at all', () => {
  const p = shotPlan({ env: { UPA_CALLER: 'worker' }, state: STATE, session: 'w-x', stamp, fullPage: true });
  assert.equal(p.file, null);
  assert.equal(p.inline, true, 'the only way the worker sees it');
  assert.equal(shotPlan({ env: { UPA_CALLER: 'worker', UPA_WORKER_FOLDER: 'relative/dir' }, state: STATE, session: 'w-x', stamp }).file, null, 'a relative folder');
});

test('red team: a worker folder in (or linking into) the browser folder is refused', () => {
  for (const folder of [STATE, path.join(STATE, 'profile'), path.join(STATE, 'profile', 'Default'), path.join(ROOT, 'tool-data')]) {
    const p = shotPlan({ env: { UPA_CALLER: 'worker', UPA_WORKER_FOLDER: folder }, state: STATE, session: 'w-evil', stamp });
    assert.equal(p.file, null, `${folder}: no file`);
    assert.match(p.note, /browser/);
  }
  const link = path.join(ROOT, 'workspaces', 'sneaky');
  fs.symlinkSync(path.join(STATE, 'profile'), link);
  assert.equal(shotPlan({ env: { UPA_CALLER: 'worker', UPA_WORKER_FOLDER: link }, state: STATE, session: 'w-evil', stamp }).file, null, 'a symlink into the profile');
  // A .screenshots link planted in the worker folder that points into the profile: refused too (saveShot checks).
  const w2 = path.join(ROOT, 'workspaces', 'planted');
  fs.mkdirSync(w2, { recursive: true });
  fs.symlinkSync(path.join(STATE, 'profile'), path.join(w2, '.screenshots'));
  const p = shotPlan({ env: { UPA_CALLER: 'worker', UPA_WORKER_FOLDER: w2 }, state: STATE, session: 'w-evil', stamp });
  const saved = saveShot(p, PNG, STATE);
  assert.equal(saved, null, 'nothing written through the link');
  assert.deepEqual(fs.readdirSync(path.join(STATE, 'profile')).sort(), ['Default']);
});

test('the result: a worker gets the image inline and its own path; the master the path only', () => {
  const env = { UPA_CALLER: 'worker', UPA_WORKER_FOLDER: WORKER };
  const p = shotPlan({ env, state: STATE, session: 'w-three', stamp });
  const file = saveShot(p, PNG, STATE);
  assert.equal(file, p.file);
  assert.deepEqual(fs.readFileSync(file), PNG);
  const r = shotResult(PNG, { ...p, file });
  assert.equal(r.content[0].type, 'text');
  assert.match(r.content[0].text, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(r.content[0].text, /tool-data/);
  assert.deepEqual(r.content[1], { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' });
  const m = shotPlan({ env: {}, state: STATE, session: 'main', stamp });
  const mr = shotResult(PNG, { ...m, file: saveShot(m, PNG, STATE) });
  assert.equal(mr.content.length, 1);
  assert.equal(mr.content[0].text, m.file);
});

test('only the last 50 are kept in a folder', () => {
  const env = { UPA_CALLER: 'worker', UPA_WORKER_FOLDER: path.join(ROOT, 'workspaces', 'many') };
  fs.mkdirSync(env.UPA_WORKER_FOLDER);
  for (let i = 0; i < 55; i++) saveShot(shotPlan({ env, state: STATE, session: 'w-m', stamp: `2026-12-07T10-00-${String(i).padStart(2, '0')}-000Z` }), PNG, STATE);
  const left = fs.readdirSync(path.join(env.UPA_WORKER_FOLDER, '.screenshots')).sort();
  assert.equal(left.length, 50);
  assert.match(left[0], /10-00-05/);
});
