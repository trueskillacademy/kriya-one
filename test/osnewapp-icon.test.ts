import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readPng, resize, writePng } from '../server/osnewappicon.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// "Let Kriya make one": the worker's drawing becomes the icon of all three kinds, a bad or missing one never fails the
// app, and a finished app gets another icon without being built again. Only the worker is played.

const png = `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}`;
const icon = { glyph: 'box', colour: 'sea', png, make: true };
const APP = { kind: 'desk', name: 'Packing list', want: 'A list for each order, with a tick when it is packed.', icon };
const drawing = (tile: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${tile}"/><circle cx="32" cy="32" r="20" fill="#ffffff"/></svg>`;
const [GREEN, RED, BLUE] = ['#157A4A', '#C02020', '#2030C0'].map(drawing) as [string, string, string];

describe('an icon that Kriya makes', () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let workerHooks: typeof import('../server/workers.ts').workerHooks;
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('newapp-icon'), system: 'linux' });
    ({ workerHooks } = await import('../server/workers.ts')); // after the folder is set: an import at the top took the real home
    await f.call('parts/get', { id: 'base' });
    for (const t = Date.now(); !f.parts.have() && Date.now() - t < 10_000; ) await new Promise((r) => setTimeout(r, 20));
  });
  after(() => f?.close());
  const until = async (id: string, ok: (a: any) => unknown) => {
    for (const t = Date.now(); Date.now() - t < 15_000; await new Promise((r) => setTimeout(r, 20))) {
      const a = await f.app(id);
      if (ok(a)) return a;
    }
    throw new Error(`never: ${JSON.stringify(await f.app(id))}`);
  };
  const draw = (svg: string) => fs.writeFileSync(path.join(f.job.last().a.folder, 'icon.svg'), svg);
  const build = async (o: object, svg: string | null) => {
    const r = await f.call('create', { ...APP, ...o });
    assert.equal(r.status, 200, JSON.stringify(r));
    await f.until(r.app.id, 'building');
    f.job.good();
    if (svg) draw(svg);
    f.job.end('done');
    return f.until(r.app.id, 'ready', 'failed');
  };
  /** The tile's colour in a PNG: which icon is it? */
  const tile = (b: Buffer) => {
    const p = resize(readPng(b), 64);
    const [r, g, u] = p.data.subarray(4 * (45 * 64 + 57));
    return r! > g! + 40 && r! > u! + 40 ? 'red' : g! > r! + 40 && g! > u! + 20 ? 'green' : u! > r! + 40 && u! > g! + 40 ? 'blue' : 'ready-made';
  };
  const shown = async (id: string) => {
    const r = await f.call('icon/get', { id });
    return r.status === 200 ? tile(Buffer.from(r.png.split(',')[1], 'base64')) : 'ready-made';
  };
  const ended = (r: any) => assert.equal(r.status, 200, JSON.stringify(r));

  test('desktop app: a neutral picture until then, the worker is told how, then its drawing', async () => {
    const r = await f.call('create', APP);
    const a = await f.until(r.app.id, 'building');
    assert.deepEqual([a.icon.waits, a.icon.made], [true, null]);
    assert.match(f.job.last().a.approach, /draw it as icon\.svg/);
    f.job.good();
    draw(GREEN);
    f.job.end('done');
    const b = await f.until(a.id, 'ready', 'failed');
    assert.deepEqual([b.state, b.icon.waits, b.icon.note], ['ready', false, null]);
    assert.ok(b.icon.made);
    assert.equal(await shown(a.id), 'green');
  });
  test('a ready-made icon: the worker hears nothing of a drawing, and one it leaves is not used', async () => {
    const a = await build({ name: 'Plain', icon: { ...icon, make: undefined } }, GREEN);
    assert.doesNotMatch(f.job.last().a.approach, /draw it as/);
    assert.deepEqual([a.state, a.icon.made, a.icon.waits], ['ready', null, false]);
    assert.equal((await f.call('icon/get', { id: a.id })).status, 404);
  });
  const WEB = { kind: 'web', name: 'Workshop', want: 'A public tip calculator, no sign-in, no data saved. Anyone with the link can use it.' };
  const web = async (o: object, svg: string | null) => {
    const r = await f.call('create', { ...APP, ...WEB, ...o });
    const a = await f.until(r.app.id, 'building', 'asking');
    assert.equal(a.state, 'building', 'the description leaves nothing open');
    f.job.good();
    const page = path.join(f.job.last().a.folder, 'index.html');
    fs.writeFileSync(page, '<!doctype html><html><head><title>W</title></head><body><h1>Workshop</h1></body></html>');
    if (svg) draw(svg);
    f.job.end('done');
    return { a: await f.until(a.id, 'ready', 'failed'), dir: path.dirname(page) };
  };
  test('web app: the page’s own icon too, also when it is changed later', async () => {
    const { a, dir } = await web({}, GREEN);
    assert.equal(a.state, 'ready', a.why);
    assert.equal(tile(fs.readFileSync(path.join(dir, 'app-icon.png'))), 'green');
    assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /<link rel="icon" type="image\/png" href="app-icon\.png">/);
    ended(await f.call('icon/pick', { id: a.id, icon: { glyph: 'star', colour: 'rose', png } }));
    const b = await f.app(a.id);
    assert.deepEqual([b.glyph, b.colour, b.icon.made], ['star', 'rose', null]);
    assert.equal(tile(fs.readFileSync(path.join(dir, 'app-icon.png'))), 'ready-made');
  });
  test('native app: in the program, and a new icon puts it together again without a new build', async () => {
    const a = await build({ kind: 'native', name: 'Timer', want: 'A large timer. It rings when a part is dry.' }, GREEN);
    assert.equal(a.state, 'ready', a.why);
    const find = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? find(path.join(d, e.name)) : e.name === 'icon.png' ? [path.join(d, e.name)] : []));
    const [file, more] = find(path.join(f.HOME, 'home'));
    assert.ok(file && !more);
    assert.equal(tile(fs.readFileSync(file)), 'green');
    const jobs = f.jobs.length;
    ended(await f.call('icon/make', { id: a.id, say: 'An hourglass' }));
    assert.equal(f.jobs.length, jobs + 1);
    assert.match(f.job.last().a.task, /Draw another icon[\s\S]*An hourglass/);
    assert.match((await f.app(a.id)).icon.drawing.worker, /^wfake/);
    assert.equal((await f.call('icon/pick', { id: a.id, icon })).status, 409, 'one at a time');
    assert.equal(tile(fs.readFileSync(file)), 'green', 'the old one stays until then');
    draw(RED);
    f.job.end('done');
    const b = await until(a.id, (x) => !x.icon.drawing);
    assert.deepEqual([b.state, b.icon.note], ['ready', null]);
    assert.equal(tile(fs.readFileSync(file)), 'red');
    assert.equal(await shown(a.id), 'red');
    assert.ok(fs.existsSync(path.join(path.dirname(file), 'web', 'index.html')));
  });
  test('no drawing, a harmful one, a link to another file: the app is ready all the same, with a ready-made icon, and says so', async () => {
    const none = await build({ name: 'None' }, null);
    assert.deepEqual([none.state, none.icon.made, none.icon.waits], ['ready', null, false]);
    assert.equal(none.icon.note, 'No icon was drawn. It has a ready-made icon.');
    assert.match((f.store as any).chat.at(-1).text, /None is ready\..*No icon was drawn/);
    const bad = await build({ name: 'Harmful' }, GREEN.replace('</svg>', '<script>alert(1)</script></svg>'));
    assert.deepEqual([bad.state, bad.icon.made], ['ready', null]);
    assert.match(bad.icon.note, /<script>, which an icon may not have/);
    const r = await f.call('create', { ...APP, name: 'Linked' });
    await f.until(r.app.id, 'building');
    f.job.good();
    const secret = path.join(f.HOME, 'other.svg');
    fs.writeFileSync(secret, GREEN);
    fs.symlinkSync(secret, path.join(f.job.last().a.folder, 'icon.svg'));
    f.job.end('done');
    const l = await f.until(r.app.id, 'ready', 'failed');
    assert.deepEqual([l.state, l.icon.made], ['ready', null]);
    assert.match(l.icon.note, /can’t be used/);
  });
  test('another icon that fails: the one it had stays, with the reason; the next try works', async () => {
    const a = await build({ name: 'Again' }, GREEN);
    for (const [svg, how, why] of [[null, 'done', /No new icon/], ['<svg', 'done', /broken/], [null, 'failed', /could not be drawn/]] as const) {
      ended(await f.call('icon/make', { id: a.id }));
      if (svg) draw(svg);
      f.job.end(how);
      const b = await until(a.id, (x) => !x.icon.drawing);
      assert.match(b.icon.note, why);
      assert.equal(await shown(a.id), 'green');
    }
    ended(await f.call('icon/make', { id: a.id }));
    draw(BLUE);
    f.job.end('done');
    assert.equal((await until(a.id, (x) => !x.icon.drawing)).icon.note, null);
    assert.equal(await shown(a.id), 'blue');
  });
  test('asked for in the chat: a worker in the app’s folder knows how, and its drawing is taken; other changes leave the icon alone', async () => {
    const a = await build({ name: 'By chat' }, GREEN);
    const { folder } = f.job.last().a;
    assert.match(workerHooks.folderNote!(folder)!, /only if the task asks for another one[\s\S]*icon\.svg/);
    assert.equal(workerHooks.folderNote!(path.join(f.HOME, 'workspaces')), null);
    const later = (id: string) => ({ ...f.store.state.workers.find((w) => w.id === f.job.last().id)!, id, folder, status: 'done', result: { status: 'done', summary: 'ok', verification: 'ok' } }) as any;
    const hear = (w: any) => workerHooks.end.some((h) => h(w, 'finished', 'ok'));
    assert.equal(hear(later('wother1')), false, 'the main Kriya hears of it as always');
    assert.equal((await f.app(a.id)).icon.made, a.icon.made);
    fs.writeFileSync(path.join(folder, 'icon.svg'), RED);
    assert.equal(hear(later('wother2')), false);
    await until(a.id, (x) => x.icon.made !== a.icon.made);
    assert.equal(await shown(a.id), 'red');
  });
  test('built again: the drawing is asked for once, and kept', async () => {
    const r = await f.call('create', { ...APP, name: 'Twice' });
    await f.until(r.app.id, 'building');
    draw(GREEN);
    f.job.end('done'); // nothing else: no proper app
    const a = await f.until(r.app.id, 'failed');
    assert.ok(a.icon.made);
    ended(await f.call('retry', { id: a.id }));
    await f.until(a.id, 'building');
    assert.doesNotMatch(f.job.last().a.approach, /draw it as/);
    f.job.good();
    f.job.end('done');
    assert.equal((await f.until(a.id, 'ready', 'failed')).icon.note, null);
    assert.equal(await shown(a.id), 'green');
  });
  test('what is asked is checked: only a finished app, a real picture, a short wish; nothing changes', async () => {
    const r = await f.call('create', { ...APP, name: 'Early' });
    await f.until(r.app.id, 'building');
    assert.equal((await f.call('icon/make', { id: r.app.id })).code, 'not_ready');
    f.job.good();
    f.job.end('done');
    await f.until(r.app.id, 'ready');
    assert.equal((await f.call('icon/make', { id: r.app.id, say: 'x'.repeat(301) })).status, 400);
    assert.equal((await f.call('icon/pick', { id: r.app.id, icon: { glyph: 'box', colour: 'sea', png: 'data:image/svg+xml,<svg/>' } })).status, 400);
    assert.equal((await f.call('icon/make', { id: 'nothing' })).status, 404);
  });
  test('after a restart: the picture is still there, and a drawing nobody is at any more is not waited for', async () => {
    const a = await build({ name: 'Restart' }, GREEN);
    ended(await f.call('icon/make', { id: a.id }));
    f.store.update((s) => void (s.workers = s.workers.filter((w) => w.id !== f.job.last().id)));
    f.newapp._reset();
    f.newapp._setDeps({ parts: () => f.parts });
    const b = await f.app(a.id);
    assert.deepEqual([b.state, b.icon.drawing, b.icon.made], ['ready', null, a.icon.made]);
    assert.match(b.icon.note, /Kriya ended/);
    assert.equal(await shown(a.id), 'green');
  });
});
