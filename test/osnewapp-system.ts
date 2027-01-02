import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { writePng } from '../server/osnewappicon.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// Tests for osnewapp-onlinux.test.ts and osnewapp-onwindows.test.ts: native apps from web pages, the whole way through the server: what the computer lacks, made,
// changed (also while it is open), removed. The system is played; the real program on Linux: osnewapp-linux.test.ts.

const png = `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}`;
const want = { kind: 'native', name: 'Glue timer', want: 'A large timer for glue and paint.', icon: { glyph: 'box', colour: 'sea', png } };
export const soon = async (f: () => unknown) => {
  for (const t = Date.now(); Date.now() - t < 8000; await new Promise((r) => setTimeout(r, 20))) if (await f()) return;
  assert.fail(`never: ${f}`);
};

/** One system per test file: Kriya's folder is set once for a process. */
export const nativeOn = (system: 'linux' | 'win32') =>
  describe(`native apps on ${system}`, () => {
    let f: Awaited<ReturnType<typeof fakeNewApp>>;
    const lacks = { now: null as any };
    const open = { now: false };
    let id = '';
    let dir = '';
    let menu = '';
    const exe = () => path.join(dir, system === 'linux' ? 'glue-timer' : 'Glue timer.exe');
    const page = () => fs.readFileSync(path.join(dir, 'app', 'web', 'a.js'), 'utf8');
    /** As the chat does it: another worker changes the files of the finished app. */
    const change = (text: string) => {
      const folder = f.jobs[0]!.a.folder;
      fs.writeFileSync(path.join(folder, 'web', 'a.js'), text);
      const w = `wlater${Math.random()}`;
      f.store.update((s: any) => void s.workers.push({ ...s.workers[0], id: w, folder, status: 'working', result: null, finishedAt: null }));
      f.workers.finish(w, { status: 'done', summary: 'ok' } as any);
    };
    before(async () => {
      f = await fakeNewApp({ home: tmpDir(`newapp-${system}`), system, lacks });
      f.newapp._setDeps({ inUse: () => open.now });
      const home = path.join(f.HOME, 'home');
      dir = system === 'linux' ? path.join(home, '.local/share/kriya-apps/glue-timer') : path.join(home, 'AppData/Local/Programs/Kriya apps/Glue timer');
      menu = path.join(home, '.local/share/applications/one.kriya.app.glue-timer.desktop');
    });
    after(() => f?.close());

    test('something is missing on the computer: said before the download and before the app', async () => {
      lacks.now = { text: 'Native apps need X.', command: 'sudo apt install x', url: null };
      assert.equal((await f.call('list')).parts[0].needs.command, 'sudo apt install x');
      for (const [call, body] of [['parts/get', { id: 'base' }], ['create', want]] as const) {
        const r = await f.call(call, body);
        assert.deepEqual([r.status, r.code, r.error], [409, 'needs', 'Native apps need X. In a terminal: sudo apt install x']);
      }
      assert.deepEqual([f.down.asked, f.jobs.length, (await f.call('list')).apps.length], [0, 0, 0]);
      lacks.now = null;
    });
    test('made; opened; the part was taken away meanwhile; nobody at the screen', async () => {
      await f.call('parts/get', { id: 'base' });
      await soon(() => f.parts.have());
      id = (await f.call('create', want)).app.id;
      await f.until(id, 'building');
      assert.match(f.job.last().a.task, system === 'linux' ? /\(Linux\)/ : /\(Windows\)/);
      assert.equal(/"computer-sound"/.test(f.job.last().a.approach), system === 'win32', 'Linux has no way to record it');
      f.job.good();
      f.job.end('done');
      const a = await f.until(id, 'ready', 'failed');
      assert.deepEqual([a.state, a.why, a.removable], ['ready', null, true]);
      assert.ok(fs.existsSync(exe()));
      assert.equal((await f.call('open', { id })).status, 200);
      assert.deepEqual(f.started, [[exe(), []]]);
      lacks.now = { text: 'Gone.', command: null, url: 'https://x.y/' };
      assert.equal((await f.call('open', { id })).error, 'Gone. https://x.y/');
      lacks.now = null;
      f.newapp._setDeps({ env: () => null });
      assert.equal((await f.call('open', { id })).code, 'no_screen');
      f.newapp._setDeps({ env: () => ({}) });
      assert.equal(f.started.length, 1);
    });
    test('changed later: the program has it, by itself', async () => {
      assert.equal(page(), '1');
      change('2');
      await soon(() => page() === '2');
      const at = fs.statSync(exe()).mtimeMs;
      change('2');
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(fs.statSync(exe()).mtimeMs, at, 'nothing changed: not made again');
    });
    test('changed while it is open', async () => {
      if (system === 'linux') return; // the open one goes on, the next start has the change: as above
      const { NewAppError } = await import('../server/osnewapprules.ts');
      const { packApp, placesFor } = await import('../server/osshellpack.ts');
      let asked = 0;
      f.newapp._setDeps({ pack: async (a) => {
        asked++;
        if (open.now) throw new NewAppError(409, 'running', 'Close Glue timer first, then try again.');
        return packApp({ ...a, places: placesFor('win32', path.join(f.HOME, 'home'), {}), run: async () => ({ ok: true, out: '' }) });
      } });
      open.now = true;
      change('3');
      await soon(() => asked === 1);
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual([asked, page()], [1, '2'], 'it is not tried over and over while the app is open');
      open.now = false;
      await soon(() => page() === '3');
      assert.equal((await f.app(id)).state, 'ready');
      // Changed while open, and what it became can't be used: said once, not at every look.
      const told: string[] = [];
      const post = f.store.postChat.bind(f.store);
      f.store.postChat = ((...a: Parameters<typeof post>) => (told.push(a[1]), post(...a))) as typeof post;
      const said = () => told.filter((t) => /Glue timer was changed, but the program stays/.test(t)).length;
      open.now = true;
      change('4');
      await soon(() => asked === 3);
      fs.writeFileSync(path.join(f.jobs[0]!.a.folder, 'native.json'), '{"permissions":["camera"]}');
      open.now = false;
      await soon(() => said() > 0);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(said(), 1);
      // Put back as it was while it is open: nothing is left to do.
      fs.writeFileSync(path.join(f.jobs[0]!.a.folder, 'native.json'), '{"permissions":["files"],"why":{"files":"To save your notes."}}');
      open.now = true;
      const n = asked;
      change('5');
      await soon(() => asked === n + 1);
      change('3');
      open.now = false;
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(page(), '3');
      assert.deepEqual([asked, /"later":\s*true/.test(fs.readFileSync(path.join(f.HOME, '.one', 'osnewapps.json'), 'utf8'))], [n + 1, false], 'and it is not looked for any longer');
    });
    test('removed: the program and its entry go, what was saved stays; or goes too', async () => {
      const home = path.join(f.HOME, 'home');
      const data = path.join(home, system === 'linux' ? '.local/share' : 'AppData/Local', 'one.kriya.app.glue-timer');
      fs.mkdirSync(data, { recursive: true });
      fs.writeFileSync(path.join(data, 'notes'), 'mine');
      const own = f.jobs[0]!.a.folder;
      if (system === 'linux') assert.ok(fs.existsSync(menu));
      assert.equal((await f.call('uninstall', { id })).status, 200);
      assert.deepEqual([fs.existsSync(dir), fs.existsSync(menu), fs.existsSync(data), fs.existsSync(own)], [false, false, true, true]);
      assert.deepEqual(fs.readdirSync(path.dirname(dir)), []);
      assert.equal((await f.call('list')).apps.length, 0);
      fs.rmSync(own, { recursive: true }); // so that the same name is free again
      id = (await f.call('create', want)).app.id;
      await f.until(id, 'building');
      f.job.good();
      f.job.end('done');
      await f.until(id, 'ready');
      assert.equal(fs.readFileSync(path.join(data, 'notes'), 'utf8'), 'mine');
      assert.equal((await f.call('uninstall', { id, data: true })).status, 200);
      assert.equal(fs.existsSync(data), false);
    });
    test('recording what the computer plays: on Linux said before anything is built', async () => {
      const r = (await f.call('create', { ...want, name: 'Calls', want: 'Record my voice and the computer’s sound in a call.' })).app;
      const a = await f.until(r.id, system === 'linux' ? 'question' : 'building');
      if (system === 'win32') return void (await f.call('stop', { id: r.id }));
      assert.deepEqual([a.more, a.never], ['recording what this computer plays', true]);
      await f.call('answer', { id: r.id, how: 'without' });
      await f.until(r.id, 'building');
      assert.match(f.job.last().a.task, /Leave out what needs recording what this computer plays/);
      await f.call('stop', { id: r.id });
    });
  });
