import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import * as ks from '../web/shared/kriya-start.js';

// The one start screen (web/shared/kriya-start.js), its rules without a page. In Chromium: kriyastart-browser.test.ts.

const ENGINES = [
  { id: 'claude', label: 'Claude Code', ready: true, models: [{ id: '', label: 'Default' }, { id: 'haiku', label: 'Haiku' }], efforts: ['low', 'medium', 'high'] },
  { id: 'agy', label: 'Antigravity', ready: false, why: 'Not signed in.', models: [], efforts: [] },
  { id: 'local', label: 'Local model', ready: true, models: [{ id: 'qwen', label: 'Qwen' }], efforts: [] },
];
const last = (o = {}) => ({ engine: 'claude', model: 'haiku', effort: 'high', auto: true, ...o });
const from = (l: unknown, engines: unknown[] = ENGINES) => ks.beginWith({ engines, last: l } as any);

describe('kriya-start: what it begins with', () => {
  test('the first time it waits; the last choice counts down, also with the model id ""', () => {
    assert.deepEqual(from(null), { mode: 'first', engine: 'claude', model: '', effort: 'medium', auto: true, why: '' });
    assert.deepEqual(from(last()), { mode: 'soon', engine: 'claude', model: 'haiku', effort: 'high', auto: true, why: '' });
    assert.equal(from(last({ model: '' })).mode, 'soon');
    assert.deepEqual(from(last({ engine: 'local', model: 'qwen', effort: '' })), { mode: 'soon', engine: 'local', model: 'qwen', effort: '', auto: true, why: '' });
  });
  test('auto off, or never said: chosen already, but it waits', () => {
    assert.deepEqual([from(last({ auto: false })).mode, from(last({ auto: false })).auto], ['hold', false]);
    assert.deepEqual([from(last({ auto: undefined })).mode, from(last({ auto: undefined })).auto], ['hold', true]);
  });
  test('the saved engine or model is gone, or not ready: never a countdown, and why', () => {
    const gone = from(last({ engine: 'codex' }));
    assert.deepEqual([gone.mode, gone.engine], ['gone', 'claude']);
    assert.match(gone.why, /codex/);
    const off = from(last({ engine: 'agy' }));
    assert.deepEqual([off.mode, off.engine, off.why], ['gone', 'claude', 'Antigravity: Not signed in.']);
    assert.equal(from(last({ model: 'old' })).mode, 'gone');
    assert.equal(from(last({ model: 'old' })).engine, 'claude', 'the engine is still there');
    assert.equal(from(last({ model: 'old', why: 'Told by Kriya.' })).why, 'Told by Kriya.');
    assert.equal(from(last(), [ENGINES[1]]).mode, 'none');
    assert.equal(from(null, []).mode, 'none');
  });
  test('ready has to be said: anything else is not ready', () => {
    for (const ready of [undefined, 'yes', 1, null]) assert.equal(from(last(), [{ ...ENGINES[0], ready }]).mode, 'none');
  });
  test('Live Captions, which is copied out of the repo as a folder, has the very same files', () => {
    const at = (f: string) => fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8');
    assert.ok(at('sdk/examples/live-captions/web/kriya-start.js') === at('web/shared/kriya-start.js'), 'copy web/shared/kriya-start.js to sdk/examples/live-captions/web/ again');
    assert.ok(at('sdk/examples/live-captions/lib/kriya.mjs') === at('sdk/js/kriya.mjs'), 'copy sdk/js/kriya.mjs to sdk/examples/live-captions/lib/ again');
  });
  test('it needs nothing: no import, no address of its own', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'shared', 'kriya-start.js'), 'utf8');
    assert.doesNotMatch(src, /^\s*import\b|\bimport\(|fetch\(|https?:\/\/(?!www\.w3\.org)|innerHTML/m);
  });
});
