import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

const HOME = tmpDir('appmic');
process.env.UPA_HOME = HOME;
process.env.UPA_TOOLS = 'none';
const tool = (slug: string, name: string) => {
  const d = path.join(HOME, 'tools', slug);
  fs.mkdirSync(path.join(d, 'app'), { recursive: true });
  fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ slug, name, description: name, app: { static: 'app' } }));
};
tool('ear', 'Ear');
tool('calc', 'Calculator');
const appMic = await import('../server/appmic.ts');
const { loadTools } = await import('../server/tools.ts');
const { bus } = await import('../server/bus.ts');

const kept: { now: any } = { now: null };
const start = () => appMic.init({ read: () => kept.now, write: (_n, d) => void (kept.now = structuredClone(d)) });
const call = async (method: string, slug = '', body: unknown = undefined, user = () => {}) => {
  let out: any = null;
  const took = await appMic.route({ method } as any, { setHeader() {} } as any, `/api/one/mic-apps${slug && `/${slug}`}`, user, (_r, status, b) => (out = { status, body: b }), async () => body);
  return took ? out : null;
};

test('one app at a time gets a yes; it stays over a restart and can be taken back', async () => {
  start();
  loadTools();
  assert.deepEqual((await call('GET')).body.apps, []);
  assert.equal((await call('POST', '', { slug: 'nothing-like-it' })).status, 404);
  assert.equal((await call('POST', '', { slug: 'ear' })).body.apps[0].name, 'Ear');
  start();
  assert.deepEqual(appMic.allowed(), ['ear'], 'and not Calculator');
  let told = 0;
  const f = (e: any) => e.type === 'settings' && told++;
  bus.on('event', f);
  assert.deepEqual((await call('DELETE', 'ear')).body.apps, []);
  assert.equal(told, 1, 'the page where it listens hears of it');
  bus.off('event', f);
  start();
  assert.deepEqual(appMic.allowed(), []);
  assert.equal((await call('DELETE', 'ear')).status, 404);
});

test('only the signed-in person, from Kriya’s own page', async () => {
  const not = () => {
    throw new Error('not you');
  };
  for (const [m, s] of [['GET', ''], ['POST', ''], ['DELETE', 'ear']] as const) await assert.rejects(call(m, s, { slug: 'ear' }, not), /not you/);
  assert.deepEqual(appMic.allowed(), []);
});

test('an app that was removed took its yes with it', async () => {
  await call('POST', '', { slug: 'ear' });
  await call('POST', '', { slug: 'calc' });
  fs.rmSync(path.join(HOME, 'tools', 'ear'), { recursive: true });
  loadTools();
  tool('ear', 'Another Ear');
  loadTools();
  assert.deepEqual(appMic.allowed(), ['calc']);
});

test('what is kept is read with care', () => {
  kept.now = { apps: { ear: 1, '../x': '2026-12-28T10:00:00.000Z', calc: '2026-12-28T10:00:00.000Z' } };
  start();
  assert.deepEqual(appMic.allowed(), ['calc']);
});
