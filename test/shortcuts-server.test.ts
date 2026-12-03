import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// server/shortcuts.ts (0.4.11 KB1): the keyboard shortcuts kept for every browser. Only clean maps are saved (the
// panel's own check, web/shortcuts-map.js cleanSaved); no file is "off". The routes (the panel only for PUT / DELETE)
// are driven by test/shortcuts-browser.test.ts.
const HOME = tmpDir('kriya-shortcuts-srv-');
process.env.UPA_HOME = HOME;
const S = await import('../server/shortcuts.ts');
const file = path.join(HOME, 'state', 'shortcuts.json');

test('no file: off', () => assert.deepEqual(S.read(), { overrides: null }));

test('a map is saved cleaned, read back, removed', () => {
  assert.deepEqual(S.write({ overrides: { talk: { key: 'F2' }, prev: null, evil: { key: 'x' }, repeat: { key: 'F4', ctrl: 'yes' } } }), { overrides: { talk: { key: 'F2' }, prev: null, repeat: { key: 'F4' } } });
  assert.ok(fs.existsSync(file));
  assert.deepEqual(S.read(), { overrides: { talk: { key: 'F2' }, prev: null, repeat: { key: 'F4' } } });
  assert.deepEqual(S.remove(), { overrides: null });
  assert.deepEqual(S.read(), { overrides: null });
});

test('a v1 file (0.4.10-dev.4) reads migrated: no talk key saved → Tab + F8; a custom one stays alone (KB5)', () => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ v: 1, overrides: { repeat: { key: 'F4' } } }));
  assert.deepEqual(S.read(), { overrides: { repeat: { key: 'F4' } } });
  fs.writeFileSync(file, JSON.stringify({ v: 1, overrides: { talk: { key: 'F2' } } }));
  assert.deepEqual(S.read(), { overrides: { talk: { key: 'F2' }, talk2: null } });
  S.write({ overrides: { talk: { key: 'F2' }, talk2: null } });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).v, 2);
  S.remove();
});

test('refused: not a map, too large; a broken file reads as off', () => {
  assert.throws(() => S.write({ overrides: [] }), /overrides/);
  assert.throws(() => S.write('x'), /overrides/);
  assert.throws(() => S.write({ overrides: { talk: { key: 'x'.repeat(9000) } } }), /too large/);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{nope');
  assert.deepEqual(S.read(), { overrides: null });
  fs.rmSync(HOME, { recursive: true, force: true });
});
