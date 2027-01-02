import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { writePng } from '../server/osnewappicon.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// "Add New App" without a page: every state an app can be in (server/osnewapp.ts), with the real wizard rules, tool check,
// canvas and packing; only the worker is played.

const png = `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}`;
const icon = { glyph: 'box', colour: 'sea', png };
const LIST = { kind: 'desk', name: 'Packing list', want: 'A list for each order, with a tick when it is packed.', icon };

describe('Add New App: the server', () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  before(async () => void (f = await fakeNewApp({ home: tmpDir('newapp-flow') })));
  after(() => f?.close());
  const add = async (o: object) => {
    const r = await f.call('create', { ...LIST, ...o });
    assert.equal(r.status, 200, JSON.stringify(r));
    return r.app.id as string;
  };

  test('desktop app: the wizard’s own record, a worker, the icon fills by its steps, Kriya starts it itself, ready', async () => {
    const id = await add({});
    const a = await f.until(id, 'building');
    assert.deepEqual([a.tool, a.fill], ['packing-list', 0.1]);
    const rec = f.publish.getApp('packing-list')!;
    assert.deepEqual([rec.stack, rec.publishable, rec.title], ['kriya-tool', false, 'Packing list']);
    assert.equal(f.job.last().a.folder, path.join(f.HOME, 'tools', 'packing-list'));
    const seen = [0.1];
    for (const t of ['1/4 Two screens are enough', 'thinking', '2/4: the list works', '3/4 all built']) f.job.say(t), seen.push((await f.app(id)).fill);
    assert.deepEqual(seen, [...seen].sort((x, y) => x - y), 'never goes back');
    assert.equal((await f.app(id)).step, 'all built');
    f.job.good();
    f.job.end('done');
    const r = await f.until(id, 'ready', 'failed');
    assert.deepEqual([r.state, r.fill, r.open], ['ready', 1, { app: 'tool', tab: 'packing-list' }]);
    assert.equal(f.store.state.inbox.length, 0, 'the main Kriya has nothing left to do');
    assert.match(f.jobs.at(-1)!.a.approach, /"window":\{"width":480,"height":680\}/, 'the builder is told to decide the size');
    assert.match(f.jobs.at(-1)!.a.approach, /Never answer a state with a state/);
    assert.match(f.jobs.at(-1)!.a.approach, /keeps entries.*mcp\.mjs.*list, add, update.*share one storage module/, 'Kriya can save an entry in it');
    const m = JSON.parse(fs.readFileSync(path.join(f.HOME, 'tools', 'packing-list', 'manifest.json'), 'utf8'));
    assert.deepEqual(m.window, { width: 480, height: 680 }, 'the builder left it out: Kriya’s own first guess');
  });
  test('the window’s size: the builder’s own is kept, one that can’t be is replaced', async () => {
    for (const [name, wrote, want] of [['Sums', { width: 340, height: 500 }, { width: 340, height: 500 }], ['Wide sums', { width: 9, height: 'x', fill: true }, { width: 360, height: 560, fill: true }]] as const) {
      const id = await add({ name, want: 'A calculator with large keys.' });
      await f.until(id, 'building');
      f.job.good();
      const file = path.join(f.job.last().a.folder, 'manifest.json');
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), window: wrote }));
      f.job.end('done');
      await f.until(id, 'ready');
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).window, want);
    }
  });
  test('the worker says done but the app does not start: failed, with the reason; tried again it is told why', async () => {
    const id = await add({ name: 'Broken one' });
    await f.until(id, 'building');
    f.job.good();
    fs.writeFileSync(path.join(f.HOME, 'tools', 'broken-one', 'start.mjs'), 'throw new Error("no such thing")');
    f.job.end('done');
    const a = await f.until(id, 'failed');
    assert.match(a.why, /did not start/);
    assert.equal((await f.call('retry', { id })).status, 200);
    await f.until(id, 'building');
    assert.match(f.job.last().a.task, /earlier try did not work: ".*did not start/);
    f.job.good();
    f.job.end('done');
    await f.until(id, 'ready');
  });
  test('the worker gives up, or ends: failed, and the text is short', async () => {
    const id = await add({ name: 'Hard one' });
    await f.until(id, 'building');
    f.job.end('failed', `It can’t be done. ${'x'.repeat(900)}`);
    const a = await f.until(id, 'failed');
    assert.ok(a.why.startsWith('It can’t be done.') && a.why.length <= 400);
    assert.equal((await f.call('remove', { id })).status, 200);
    assert.equal(await f.app(id), undefined);
  });
  test('stopped by the person, here or in the list of workers', async () => {
    const id = await add({ name: 'Stop me' });
    await f.until(id, 'building');
    assert.equal((await f.call('stop', { id })).app.state, 'stopped');
    assert.equal(f.store.state.workers.at(-1)!.status, 'stopped');
    assert.equal((await f.call('stop', { id })).code, 'late');
    await f.call('retry', { id });
    await f.until(id, 'building');
    await f.workers.stopWorker(f.job.last().id);
    assert.equal((await f.app(id)).state, 'stopped');
  });
  test('two of the same name: two apps', async () => {
    const id = await add({});
    assert.equal((await f.until(id, 'building')).tool, 'packing-list-2');
    await f.call('stop', { id });
  });

  test('web app, all said: goes on at once, stays publishable, nothing is put online', async () => {
    const id = await add({ kind: 'web', name: 'Tip helper', want: 'A public tip calculator, no sign-in, no data saved. Anyone with the link can use it.' });
    await f.until(id, 'building');
    const rec = f.publish.getApp('tip-helper')!;
    assert.deepEqual([rec.publishable, rec.tier, rec.liveUrl], [true, 'T1', null]);
    assert.match(f.job.last().a.approach, /DON'T publish/);
    assert.match(f.job.last().a.approach, /Never answer a state with a state/);
    assert.doesNotMatch(f.job.last().a.approach, /mcp\.mjs/, 'a web app has no verbs');
    f.job.good();
    f.job.end('done');
    const a = await f.until(id, 'ready', 'failed');
    assert.equal(a.open?.app, 'whiteboard');
    const item = f.canvas.getItem(a.open.tab);
    assert.equal(f.publish.appForCanvasItem(item)?.id, 'tip-helper', 'its tab has the Publish panel');
    assert.equal(f.publish.getApp('tip-helper')!.liveUrl, null);
  });
  test('web app, something open: the wizard’s page asks; accepted there, it is built once, not twice', async () => {
    const id = await add({ kind: 'web', name: 'Workshop sign-up', want: 'Pick a date, leave a name, and get a short answer.' });
    const a = await f.until(id, 'asking');
    const item = f.canvas.getItem(a.open.tab);
    assert.equal(item.state.kind, 'app-wizard');
    const n = f.jobs.length;
    // as web page and server do it: the choice, then the message to the main Kriya
    f.canvas.setState(item.id, { kind: 'app-wizard', phase: 'accepted', appId: 'workshop-sign-up', title: 'Workshop sign-up', answers: { audience: 'anyone', data: 'shared', signIn: 'google', offlineKriya: true, device: 'phone' }, chosenStack: 'web-firestore-auth' }, 'ui');
    f.canvas.sendFromCanvas(item.id, 'App setup accepted for "Workshop sign-up" (app_id: workshop-sign-up): … Proceed to build it.');
    assert.equal((await f.until(id, 'building')).state, 'building');
    assert.deepEqual([f.jobs.length - n, f.store.state.inbox.length, item.closed], [1, 0, true]);
    assert.match(f.job.last().a.approach, /strict firestore\.rules/);
    f.canvas.sendFromCanvas(item.id, 'something else');
    assert.equal(f.store.state.inbox.length, 1, 'other messages still arrive');
    f.store.update((s) => void (s.inbox = []));
    await f.call('stop', { id });
  });

  test('native app: first the parts; then downloaded, built, packed, started', async () => {
    const N = { kind: 'native', name: 'Glue timer', want: 'A large timer for glue and paint.' };
    assert.equal((await f.call('create', { ...LIST, ...N })).code, 'no_parts');
    let go = () => {};
    f.down.gate = new Promise((ok) => (go = ok));
    assert.equal((await f.call('parts/get', { id: 'base' })).parts[0].state, 'loading');
    const id = await add(N); // described while they arrive
    const w = await f.until(id, 'waiting');
    assert.equal(w.workerId, null);
    go();
    f.down.gate = null;
    await f.until(id, 'building');
    f.job.good();
    f.job.end('done');
    const a = await f.until(id, 'ready', 'failed');
    assert.deepEqual([a.state, a.why], ['ready', null]);
    const at = path.join(f.HOME, 'home', 'Applications', 'Glue timer.app');
    assert.ok(fs.existsSync(path.join(at, 'Contents', 'Info.plist')));
    assert.equal((await f.call('open', { id })).status, 200);
    assert.deepEqual(f.started, [['/usr/bin/open', [at]]]);
    const asked = f.down.asked;
    const next = await add({ ...N, name: 'Second timer' });
    await f.until(next, 'building');
    assert.equal(f.down.asked, asked, 'the second time nothing is downloaded');
    await f.call('stop', { id: next });
  });
  test('native app: a list with something it can’t have, or code from the internet, never becomes a program', async () => {
    for (const [name, spoil, why] of [
      ['Cam', { 'native.json': '{"permissions":["camera"]}' }, /can’t do: camera/], ['No list', { 'native.json': 'x' }, /missing or can’t be read/], ['Outside', { 'web/index.html': '<script src="https://cdn.x/a.js"></script>' }, /from the internet/],
    ] as [string, Record<string, string>, RegExp][]) {
      const id = await add({ kind: 'native', name, want: 'A large timer.' });
      await f.until(id, 'building');
      f.job.good();
      for (const [k, v] of Object.entries(spoil)) fs.writeFileSync(path.join(f.job.last().a.folder, k), v);
      f.job.end('done');
      assert.match((await f.until(id, 'failed', 'ready')).why, why);
      assert.ok(!fs.existsSync(path.join(f.HOME, 'home', 'Applications', `${name}.app`)));
    }
  });
  test('native app that needs more: asked before anything is built, and by the worker', async () => {
    const id = await add({ kind: 'native', name: 'Label printer', want: 'Talk to my USB label printer.' });
    const a = await f.until(id, 'question');
    assert.deepEqual([a.more, a.workerId], ['USB', null]);
    assert.equal((await f.call('answer', { id, how: 'tools' })).code, 'unavailable');
    assert.equal((await f.call('answer', { id, how: 'without' })).status, 200);
    await f.until(id, 'building');
    assert.match(f.job.last().a.task, /Leave out what needs USB/);
    await f.call('stop', { id });
    const b = await add({ kind: 'native', name: 'Fan', want: 'Turn the fan of this computer up and down.' });
    await f.until(b, 'building');
    f.job.end('blocked', 'NEEDS MORE: control of the fan. The page has no way to it.');
    assert.equal((await f.until(b, 'question')).more, 'control of the fan');
  });
  test('parts removed: a finished app stays, the next one asks again', async () => {
    assert.equal((await f.call('parts/remove', { id: 'base' })).parts[0].state, 'none');
    assert.ok(fs.existsSync(path.join(f.HOME, 'home', 'Applications', 'Glue timer.app')));
    assert.equal((await f.call('create', { ...LIST, kind: 'native', name: 'Third' })).code, 'no_parts');
    f.down.status = 404;
    await f.call('parts/get', { id: 'base' });
    await new Promise((r) => setTimeout(r, 100));
    const p = (await f.call('list')).parts[0];
    assert.deepEqual([p.state, /not available yet/.test(p.note)], ['failed', true]);
    f.down.status = 200;
  });

  test('wrong input is refused in plain words', async () => {
    for (const [o, code] of [[{ kind: 'phone' }, 'bad_request'], [{ name: '' }, 'name'], [{ want: '' }, 'want'], [{ icon: { ...icon, glyph: 'x' } }, 'icon'], [{ icon: { ...icon, png: 'data:image/svg+xml;base64,AAAA' } }, 'icon'], [{ icon: { ...icon, png: 'data:image/png;base64,AAAA' } }, 'icon']] as [object, string][]) {
      const r = await f.call('create', { ...LIST, ...o });
      assert.deepEqual([r.status, r.code], [400, code]);
    }
    assert.equal((await f.call('retry', { id: 'nope' })).status, 404);
    assert.equal((await f.call('__proto__', {})).status, 404);
    const json = (r: any, s: number) => (r.s = s);
    for (const [who, s] of [[{ owner: false, panel: true }, 401], [{ owner: true, panel: false }, 403]] as const) {
      const r: any = { setHeader() {} };
      await f.newapp.route({ method: 'GET' } as any, r, new URL('http://x/api/os/newapp/list'), who, json, async () => ({}));
      assert.equal(r.s, s);
    }
  });
  test('Kriya is started again: a build goes on, one whose worker is gone says so', async () => {
    const id = await add({ name: 'Goes on' });
    await f.until(id, 'building');
    const gone = await add({ name: 'Gone' });
    await f.until(gone, 'building');
    f.store.update((s) => void s.workers.pop());
    f.newapp._reset();
    assert.equal((await f.app(id)).state, 'building');
    assert.equal((await f.app(gone)).state, 'failed');
  });
});

test('nothing published for this system (an Intel Mac): said so, and no download is tried', async () => {
  const { createParts, PINS } = await import('../server/osshellparts.ts');
  const { route, _setDeps } = await import('../server/osnewapp.ts');
  _setDeps({ parts: () => p });
  const p = createParts({ dir: tmpDir('newapp-none'), platform: 'darwin', arch: 'x64', pins: PINS });
  const out: any = {};
  for (const [n, body] of [['create', { ...LIST, kind: 'native' }], ['parts/get', { id: 'base' }]] as const) {
    await route({ method: 'POST' } as any, { setHeader() {} } as any, new URL(`http://x/api/os/newapp/${n}`), { owner: true, panel: true }, (_r, s, b) => Object.assign(out, { s, b }), async () => body);
    assert.deepEqual([out.s, out.b.code], [503, 'unavailable']);
    assert.match(out.b.error, /Mac apps is not available yet/);
  }
});
