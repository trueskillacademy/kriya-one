import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as keys from '../server/sdkkeys.ts';

// The app keys of the Kriya SDK (server/sdkkeys.ts): made once, kept as a hash, checked, limited, removed.

let disk: Record<string, string> = {};
const io = { read: <T>(n: string): T | null => (disk[n] ? (JSON.parse(disk[n]!) as T) : null), write: (n: string, d: unknown) => void (disk[n] = JSON.stringify(d)) };
beforeEach(() => {
  disk = {};
  keys.init(io);
});
const refused = (f: () => unknown, code: string) => assert.throws(f, (e: any) => e instanceof keys.SdkError && e.code === code, code);

test('a key has the agreed form, is told once, and only its hash is kept', () => {
  const { key, app } = keys.create({ name: '  Live   Captions ', permissions: ['listen', 'worker'] });
  assert.match(key, /^ksk_[a-z0-9]{10}_[A-Za-z0-9_-]{43}$/);
  assert.equal(app.name, 'Live Captions');
  assert.deepEqual(app.permissions, ['listen', 'worker']);
  assert.equal(app.lastUsed, null);
  const secret = key.slice(15);
  assert.ok(!disk['sdk.json']!.includes(secret), 'the secret is not on disk');
  assert.ok(!JSON.stringify(keys.list()).includes(secret));
  assert.ok(!/hash/.test(JSON.stringify(keys.list())), 'the hash is not listed either');
});

test('the right key is known, also after a restart; every wrong one is not', () => {
  const { key, app } = keys.create({ name: 'A', permissions: ['listen'] });
  const other = keys.create({ name: 'B', permissions: ['listen'] }).key;
  keys.init(io);
  assert.equal(keys.check(key, '1.1.1.1').id, app.id);
  const last = key.at(-1) === 'A' ? 'B' : 'A';
  for (const bad of [key.slice(0, -2) + last + key.at(-1), key + 'A', key.slice(0, 15) + other.slice(15), 'ksk_', `ksk_${'a'.repeat(10)}_${'A'.repeat(43)}`, 'upad_x', ` ${key}`, `${key}\n`]) refused(() => keys.check(bad, '1.1.1.1'), 'bad_key');
  for (const none of ['', undefined, null]) refused(() => keys.check(none as any, '1.1.1.1'), 'no_key');
});

test('a removed key is unknown at once, and who listens hears of it', () => {
  const { key, app } = keys.create({ name: 'A', permissions: ['listen'] });
  const gone: string[] = [];
  const off = keys.onRemoved((id) => void gone.push(id));
  assert.equal(keys.remove(app.id), true);
  assert.deepEqual(gone, [app.id]);
  refused(() => keys.check(key, '1.1.1.1'), 'bad_key');
  assert.equal(keys.remove(app.id), false);
  off();
});

test('wrong tries are limited for each address; the right key still works from there', () => {
  const { key } = keys.create({ name: 'A', permissions: ['listen'] });
  for (let i = 0; i < 20; i++) refused(() => keys.check('ksk_wrong', '9.9.9.9'), 'bad_key');
  refused(() => keys.check('ksk_wrong', '9.9.9.9'), 'busy');
  refused(() => keys.check('ksk_wrong', '8.8.8.8'), 'bad_key');
  assert.ok(keys.check(key, '9.9.9.9'), 'another program cannot lock a good app out');
});

test('a name and at least one known permission are needed', () => {
  for (const b of [{}, { name: '', permissions: ['listen'] }, { name: 'x'.repeat(61), permissions: ['listen'] }, { name: 'A', permissions: [] }, { name: 'A', permissions: ['listen', 'shell'] }, { name: 'A', permissions: 'listen' }, null]) refused(() => keys.create(b as any), 'bad_request');
});

test('at most 50 apps; what an app chose is kept with it; damaged files give no access', () => {
  const a = keys.create({ name: 'A', permissions: ['worker'] });
  keys.setLast(a.app.id, { engine: 'claude', model: 'sonnet', effort: 'low', auto: true });
  keys.init(io);
  assert.deepEqual(keys.get(a.app.id)!.last, { engine: 'claude', model: 'sonnet', effort: 'low', auto: true });
  for (let i = 1; i < 50; i++) keys.create({ name: `A${i}`, permissions: ['worker'] });
  refused(() => keys.create({ name: 'one more', permissions: ['worker'] }), 'bad_request');
  disk['sdk.json'] = JSON.stringify({ apps: [{ id: a.app.id, name: 'A', permissions: ['worker'] }, null, 5] });
  keys.init(io);
  refused(() => keys.check(a.key, '1.1.1.1'), 'bad_key');
});

test('last used is noted, and not written to disk on every call', () => {
  const { key, app } = keys.create({ name: 'A', permissions: ['listen'] });
  let writes = 0;
  keys.init({ read: io.read, write: (n, d) => (writes++, io.write(n, d)) });
  for (let i = 0; i < 50; i++) keys.check(key, '1.1.1.1');
  assert.ok(keys.get(app.id)!.lastUsed);
  assert.equal(writes, 1);
});
