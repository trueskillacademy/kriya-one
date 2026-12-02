import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Canvas versions: older version folders are pruned to UPA_CANVAS_VERSIONS (the newest N, plus
// every version with Point & say pins or a pending/approved approval), and a tool item has one live version: a new
// state updates it in place.

const HOME = tmpDir('upa-canvasversions-');
/** The setting (UPA_CANVAS_VERSIONS), read at every prune. */
const setKeep = (n: number) => void (process.env.UPA_CANVAS_VERSIONS = String(n));

let canvas: typeof import('../server/canvas.ts');
let prune: typeof import('../server/canvasprune.ts');
let store: typeof import('../server/store.ts').store;

before(async () => {
  Object.assign(process.env, { UPA_HOME: HOME });
  delete process.env.UPA_CANVAS_VERSIONS;
  // A tool with a static app, for the tool item.
  const tool = path.join(HOME, 'tools', 'demo-view');
  fs.mkdirSync(path.join(tool, 'app'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'manifest.json'), JSON.stringify({ slug: 'demo-view', name: 'Demo view', description: 'a view', app: { static: 'app' } }));
  fs.writeFileSync(path.join(tool, 'app', 'index.html'), '<p>demo</p>');
  canvas = await import('../server/canvas.ts');
  prune = await import('../server/canvasprune.ts');
  store = (await import('../server/store.ts')).store;
  store.load();
  (await import('../server/tools.ts')).loadTools();
});

const show = (item_id: string | undefined, n: number) => canvas.showPage({ title: 'Landing', item_id, html: `<p>version ${n}</p>` });
const versions = (id: string) => canvas.getItem(id).versions.map((v) => v.n);
const dirs = (id: string) => fs.readdirSync(path.join(HOME, 'canvas', id)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

test('the setting comes from UPA_CANVAS_VERSIONS (default 5)', async () => {
  assert.equal(prune.canvasKeep(), 5);
  setKeep(3);
  assert.equal(prune.canvasKeep(), 3);
});

test('a new version prunes the oldest ones beyond N; pinned and approved versions stay and do not count', async () => {
  const id = show(undefined, 1).item_id;
  for (let n = 2; n <= 3; n++) show(id, n);
  // v2 gets a Point & say review, v3 an approval that is then approved.
  const item = canvas.getItem(id);
  store.update(() => (item.versions.find((v) => v.n === 2)!.reviews = [{ id: 'r-1', ts: 'x', version: 2, pins: [], viewport: { w: 1, h: 1, dpr: 1, dark: false, sx: 0, sy: 0 }, mode: 'none', elements: false, image: null }]));
  const ap = canvas.requestApproval({ title: 'Ship v3?', item_id: id });
  canvas.decide(ap.approval_id, 'approve', null);
  for (let n = 4; n <= 8; n++) show(id, n);
  // Newest 3 unprotected (6, 7, 8) plus v2 (pins) and v3 (approved).
  assert.deepEqual(versions(id), [2, 3, 6, 7, 8]);
  assert.deepEqual(dirs(id), ['v2', 'v3', 'v6', 'v7', 'v8']);
  // A request for changes protects nothing; a pending one does.
  const ap2 = canvas.requestApproval({ title: 'Ship v8?', item_id: id });
  for (let n = 9; n <= 11; n++) show(id, n);
  assert.deepEqual(versions(id), [2, 3, 8, 9, 10, 11]);
  canvas.decide(ap2.approval_id, 'changes', 'no');
  show(id, 12);
  assert.deepEqual(versions(id), [2, 3, 10, 11, 12]);
});

test('a lower setting applies to every item at the next prune (and at boot)', async () => {
  const id = show(undefined, 1).item_id;
  for (let n = 2; n <= 3; n++) show(id, n);
  assert.deepEqual(versions(id), [1, 2, 3]);
  setKeep(1);
  prune.pruneAll();
  assert.deepEqual(versions(id), [3]);
  assert.deepEqual(dirs(id), ['v3']);
  // The version on screen is kept even when it is older.
  setKeep(2);
  show(id, 4);
  canvas.setVersion(id, 3);
  setKeep(1);
  prune.pruneAll();
  assert.deepEqual(versions(id), [3, 4]);
  setKeep(3);
});

test('a tool item has one live version: a new state updates it in place', () => {
  const r = canvas.openTool({ tool: 'demo-view', state: { step: 1 } });
  assert.equal(r.version, 1);
  const again = canvas.openTool({ tool: 'demo-view', item_id: r.item_id, state: { step: 2 } });
  assert.equal(again.version, 1);
  const item = canvas.getItem(r.item_id);
  assert.deepEqual(item.versions.map((v) => v.n), [1]);
  assert.deepEqual(item.state, { step: 2 });
  canvas.setState(r.item_id, { step: 3 }, 'agent');
  assert.deepEqual(canvas.getItem(r.item_id).versions.map((v) => v.n), [1]);
});
