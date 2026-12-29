import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { writePng } from '../server/osnewappicon.ts';
import { drawing, OLDER, olderApp } from './fixtures/osnewapp/older.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// Another icon for an app that an older Kriya made (d48f75b3), after the update. Only the worker is played.

const png = `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 90) }).toString('base64')}`;
const LEFT = drawing('#157A4A');
let f: Awaited<ReturnType<typeof fakeNewApp>>;
let dir: string;
before(async () => {
  const home = tmpDir('newapp-older');
  dir = olderApp(home, LEFT);
  f = await fakeNewApp({ home, system: 'linux' });
});
after(() => f?.close());
const app = () => f.app(OLDER);
const draw = (tile: string) => fs.writeFileSync(path.join(dir, 'icon.svg'), drawing(tile));
const until = async (ok: (a: any) => unknown) => {
  for (const t = Date.now(); Date.now() - t < 5000; await new Promise((r) => setTimeout(r, 20))) if (ok(await app())) return app();
  throw new Error(`never: ${JSON.stringify(await app())}`);
};
/** A worker that the main Kriya started in the app's folder, as spawn_worker does. */
const chat = (id: string, change: () => void) => {
  const note = f.workers.workerHooks.folderNote!(dir);
  assert.match(note!, /only if the task asks for another one[\s\S]*icon\.svg/);
  change();
  const w = { id, folder: dir, status: 'done', result: { status: 'done', summary: 'ok', verification: 'ok' } } as any;
  assert.equal(f.workers.workerHooks.end.some((h) => h(w, 'finished', 'ok')), false, 'the main Kriya hears of it');
};
const settle = () => new Promise((r) => setTimeout(r, 150));

test('it is there after the update, with the icon it had', async () => {
  const a = await app();
  assert.deepEqual([a.name, a.state, a.glyph, a.colour, a.icon.made, a.icon.waits, a.icon.drawing, a.icon.note], ['Calendar', 'ready', 'star', 'sea', null, false, null, null]);
});
test('changed in the chat, but not its icon: a drawing that lay there is not taken for a new one', async () => {
  chat('wchat1', () => fs.writeFileSync(path.join(dir, 'more.css'), 'h1 { color: red }'));
  await settle();
  const a = await app();
  assert.deepEqual([a.icon.made, a.icon.note], [null, null]);
});
test('a ready-made icon', async () => {
  const r = await f.call('icon/pick', { id: OLDER, icon: { glyph: 'leaf', colour: 'rose', png } });
  assert.equal(r.status, 200, JSON.stringify(r));
  const a = await app();
  assert.deepEqual([a.glyph, a.colour, a.icon.made], ['leaf', 'rose', null]);
});
test('Kriya makes one: nothing new drawn is said, and the next try works', async () => {
  let r = await f.call('icon/make', { id: OLDER, say: 'A page with a ring' });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(f.job.last().a.folder, dir);
  f.job.end('done');
  let a = await until((x) => !x.icon.drawing);
  assert.equal(a.icon.made, null);
  assert.match(a.icon.note, /No new icon was drawn/);
  r = await f.call('icon/make', { id: OLDER });
  draw('#C02020');
  f.job.end('done');
  a = await until((x) => !x.icon.drawing);
  assert.ok(a.icon.made);
  assert.equal(a.icon.note, null);
  assert.equal((await f.call('icon/get', { id: OLDER })).status, 200);
});
test('asked for in the chat, also right after an update', async () => {
  olderApp(f.HOME, LEFT);
  f.newapp._reset();
  assert.equal((await app()).icon.made, null);
  chat('wchat2', () => draw('#2030C0'));
  const a = await until((x) => x.icon.made);
  assert.equal(a.icon.note, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.HOME, '.one', 'osnewapps.json'), 'utf8'))[0].made, true, 'kept');
});
