// REMOTENATIVE1, the app builder with a played Mac elsewhere: each choice leads to its kind, what goes to the Mac, what
// happens when it is away, says no, can't compile, or when the app is changed later.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { writePng } from '../server/osnewappicon.ts';
import { fakeNewApp } from './osnewapp-fake.ts';
import { playedMac } from './osnewapp-away.ts';

const icon = { glyph: 'box', colour: 'sea', png: `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}` };
describe('REMOTENATIVE1: apps for the Mac in front of the person', () => {
  const mac = playedMac();
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  before(async () => void (f = await fakeNewApp({ system: 'darwin', away: mac.deps })));
  after(() => f?.close());
  beforeEach(() => mac.reset());
  const make = (o: object = {}) => f.call('create', { kind: 'native', where: 'mac', name: 'Tea Timer', want: 'A tea timer', icon, ...o });
  const built = async (o: object = {}) => {
    const r = await make(o);
    assert.equal(r.status, 200, JSON.stringify(r));
    await f.until(r.app.id, 'building');
    f.job.good();
    f.job.end('done');
    return r.app.id as string;
  };

  test('the page hears of it only when it is looked at from elsewhere', async () => {
    assert.equal((await f.call('list')).mac.state, 'ready');
    mac.elsewhere = false;
    const l = await f.call('list');
    assert.ok(!('mac' in l) && !('server' in l));
    assert.equal((await make()).code, 'no_mac');
  });

  test('each choice leads to its kind, and only the Mac one goes to the Mac', async () => {
    const kinds: any = {};
    for (const o of [{ name: 'One' }, { name: 'Two', kind: 'desk' }, { name: 'Three', kind: 'web' }]) {
      const { app } = await make(o);
      kinds[app.name] = [app.kind, app.tool ?? null, app.on?.name ?? null];
      await f.call('stop', { id: app.id });
    }
    assert.deepEqual(kinds, { One: ['native', null, 'studio'], Two: ['desk', 'two', null], Three: ['web', null, null] });
  });

  test('web pages: laid out here with the ready-made program, built and opened there', async () => {
    const id = await built({ name: 'Notes' });
    const a = await f.until(id, 'ready');
    assert.deepEqual(a.on, { name: 'studio', here: true, waits: false });
    const p = mac.puts.at(-1)!;
    assert.deepEqual([p.to.id, p.a.kind, p.a.file, p.a.open], ['m1', 'web', 'Notes.app', true]);
    assert.ok(p.files.includes('Notes.app/Contents/Resources/app/web/index.html') && !p.files.some((x) => x.startsWith('src/')), p.files.join());
    assert.ok(!fs.existsSync(p.a.folder), 'nothing is left on the server');
    assert.ok(!fs.existsSync(path.join(f.HOME, 'home', 'Applications')), 'no program on the server');
    // It opens there, and not for somebody at another computer.
    assert.equal((await f.call('open', { id })).status, 200);
    assert.deepEqual(mac.opened.at(-1), ['m1', p.a.id, 'Notes.app']);
    mac.here = false;
    const no = await f.call('open', { id });
    assert.deepEqual([no.code, no.error], ['elsewhere', 'Notes is on studio. Open it there.']);
    assert.equal(mac.opened.length, 1);
    assert.equal(f.started.length, 0, 'nothing starts on the server');
  });

  test('Swift: the sources go along, and the worker is told that it can’t compile', async () => {
    mac.swift = 'ready';
    const id = await built({ name: 'Swifty', want: 'A tea timer in Swift' });
    await f.until(id, 'ready');
    assert.match(JSON.stringify(f.job.last().a), /You can NOT compile here/);
    const p = mac.puts.at(-1)!;
    assert.equal(p.a.kind, 'swift');
    assert.ok(p.files.includes('src/App.swift'), p.files.join());
    assert.equal(f.compiler.asked, 0);
  });

  test('a compiler error goes back to a worker, four times at most', async () => {
    mac.swift = 'ready';
    const { NewAppError } = await import('../server/osnewapprules.ts');
    mac.fail = () => new NewAppError(422, 'compile', 'App.swift:1: error: no such thing');
    const n = f.jobs.length;
    const id = await built({ name: 'Broken', want: 'In Swift' });
    for (let i = 1; i <= 4; i++) {
      for (const t = Date.now(); f.jobs.length < n + 1 + i && Date.now() - t < 5000; ) await new Promise((r) => setTimeout(r, 10));
      assert.match(JSON.stringify(f.job.last().a), /no such thing/);
      f.job.good();
      f.job.end('done');
    }
    assert.match((await f.until(id, 'failed')).why, /five tries/);
    assert.equal(f.jobs.length, n + 5);
  });

  test('the Mac sleeps: it waits, and goes on by itself', async () => {
    const { app } = await make({ name: 'Sleepy' });
    await f.until(app.id, 'building');
    mac.online = false;
    f.job.good();
    f.job.end('done');
    for (const t = Date.now(); !(await f.app(app.id)).on.waits && Date.now() - t < 5000; ) await new Promise((r) => setTimeout(r, 10));
    const w = await f.app(app.id);
    assert.deepEqual([w.state, w.step, w.on.waits], ['checking', 'Waits for studio', true]);
    assert.equal(mac.puts.length, 0);
    mac.online = true;
    await f.until(app.id, 'ready');
    assert.equal(mac.puts.length, 1);
  });

  test('while it waits: stop it, or make it in Kriya instead', async () => {
    for (const [name, call] of [['Halt', 'stop'], ['Instead', 'in-kriya']] as const) {
      mac.online = true;
      const { app } = await make({ name });
      await f.until(app.id, 'building');
      mac.online = false;
      f.job.good();
      f.job.end('done');
      for (const t = Date.now(); !(await f.app(app.id)).on.waits && Date.now() - t < 5000; ) await new Promise((r) => setTimeout(r, 10));
      assert.equal((await f.call(call, { id: app.id })).status, 200);
      const a = await f.until(app.id, call === 'stop' ? 'stopped' : 'building');
      if (call === 'in-kriya') {
        assert.deepEqual([a.kind, a.on], ['desk', undefined]);
        assert.match(f.job.last().a.task, /a Kriya tool/);
        await f.call('stop', { id: app.id });
      }
    }
    assert.equal(mac.puts.length, 0);
  });

  test('what the Mac refuses is said, and it stays there', async () => {
    const { NewAppError } = await import('../server/osnewapprules.ts');
    mac.fail = () => new NewAppError(409, 'name_taken', 'There is already a program called Mail on studio. Kriya leaves it alone. Give the app another name.');
    const a = await f.until(await built({ name: 'Mail' }), 'failed');
    assert.match(a.why, /already a program called Mail on studio/);
  });

  test('a later change goes to the same Mac, also when it was away; nothing opens by itself then', async () => {
    const id = await built({ name: 'Later' });
    await f.until(id, 'ready');
    const first = f.job.last();
    const worker = f.store.state.workers.find((w: any) => w.id === first.id)!;
    fs.writeFileSync(path.join(worker.folder, 'web', 'index.html'), '<!doctype html><h1>Blue</h1>');
    mac.online = false;
    for (const h of f.workers.workerHooks.end) h({ id: 'wother', folder: worker.folder, result: { status: 'done' } } as any, 'finished', '');
    for (const t = Date.now(); !(await f.app(id)).on.waits && Date.now() - t < 5000; ) await new Promise((r) => setTimeout(r, 10));
    assert.equal((await f.app(id)).state, 'ready');
    mac.online = true;
    for (const t = Date.now(); mac.puts.length < 2 && Date.now() - t < 5000; ) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(mac.puts.map((p) => [p.to.id, p.a.file, p.a.open]), [['m1', 'Later.app', true], ['m1', 'Later.app', false]]);
  });
});
