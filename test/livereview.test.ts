import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';
import { said, standIn } from './livereview-worker.ts';

// Live review (server/livereview.ts) from start to going back, with a stand-in for the AI and, as this runs on computers
// without a guard too, without the wall around the copy (livereviewbox.ts _test; the wall has its own test, livereview-box).

const HOME = tmpDir('livereview-');
const FIX = path.join(import.meta.dirname, 'fixtures', 'livereview', 'calendar');
const TOOL = path.join(HOME, 'tools', 'calendar');
process.env.UPA_HOME = HOME;
process.env.UPA_TOOLS = 'none';
process.env.KRIYA_MODE = 'one';
process.env.KRIYA_RUNTIME = 'native';
process.env.KRIYA_NATIVE_GUARD = 'unguarded';
process.env.UPA_SHARED = path.join(HOME, 'shared');
process.env.KRIYA_LIVE_REVIEW_SLEEP_MS = '60000';

let lr: typeof import('../server/livereview.ts');
let copy: typeof import('../server/livereviewcopy.ts');
let box: typeof import('../server/livereviewbox.ts');
let tools: typeof import('../server/tools.ts');
let canvas: typeof import('../server/canvas.ts');
let store: typeof import('../server/store.ts').store;
let apps: typeof import('../server/apps.ts');
let base = '';
let web: http.Server;
const CHOICE = { engine: 'claude', model: 'opus', effort: 'low' };
type R = Awaited<ReturnType<typeof lr.start>>;

const wait = async (f: () => unknown, what: string, ms = 8_000) => {
  for (const end = Date.now() + ms; !(await f()); await new Promise((r) => setTimeout(r, 25))) assert.ok(Date.now() < end, `in time: ${what}`);
};
const settled = (r: R) => wait(() => !r.waiting && !r.s.changes.some((c) => c.undo === 'waiting'), 'the changes');
const say = async (r: R, t: string, pin?: unknown) => {
  const c = r.say(t, pin);
  await settled(r);
  return c;
};
const real = (f: string) => fs.readFileSync(path.join(TOOL, f), 'utf8');
const events = () => JSON.parse(real('state/events.json')) as { title: string }[];
const page = async (slug: string, p = '/') => (await fetch(`${base}/tools/${slug}/app${p}`)).text();
const post = (slug: string, p: string, b: unknown) => fetch(`${base}/tools/${slug}/app${p}`, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json());
const now = (r: R) => `lr-${r.s.id}-now`;
const begin = () => lr.start('tool-calendar', CHOICE);

before(async () => {
  fs.cpSync(FIX, TOOL, { recursive: true });
  fs.mkdirSync(path.join(TOOL, 'state'), { recursive: true });
  fs.writeFileSync(path.join(TOOL, 'state', 'events.json'), '[{"id":1,"title":"Dentist","day":4}]');
  store = (await import('../server/store.ts')).store;
  store.load();
  tools = await import('../server/tools.ts');
  tools.loadTools();
  apps = await import('../server/apps.ts');
  canvas = await import('../server/canvas.ts');
  copy = await import('../server/livereviewcopy.ts');
  box = await import('../server/livereviewbox.ts');
  lr = await import('../server/livereview.ts');
  box._test.open = true;
  lr._setDeps({
    session: () => standIn(() => [...lr._all.values()].find((r) => r.waiting) ?? null),
    pick: async (b) => ({ engine: b.engine, model: b.model, effort: b.effort, auto: false, run: b.model, service: '' }) as any,
    engines: async () => [{ id: 'claude', label: 'Claude', available: true, signedIn: true, models: [{ id: 'opus', label: 'Opus' }], efforts: ['low'] }, { id: 'codex', label: 'Codex', available: true, signedIn: true, models: [{ id: 'x', label: 'X' }], efforts: [] }] as any,
  });
  await lr.init();
  // What http.ts does with these addresses, and the same gate.
  web = http.createServer(async (req, res) => {
    const m = /^\/tools\/([\w-]+)\/app(\/.*)$/.exec(req.url!)!;
    const c = lr.at(m[1]!);
    if (c) return void c.review.serve(c.which, req, res, m[2]!, (h) => h, () => {}).catch((e) => res.writeHead(500).end(String(e.message)));
    await lr.pass(`tool-${m[1]}`, req, res);
    const t = tools.getTool(m[1]!)!;
    const port = await apps.ensureApp(`tool-${t.slug}`, path.join(t.dir, t.app!.start!), { UPA_TOOL_DIR: t.dir });
    void apps.proxy(req, res, port, m[2]!);
  });
  await new Promise<void>((ok) => web.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(web.address() as any).port}`;
});
after(async () => {
  for (const r of [...lr._all.values()]) await r.discard().catch(() => {});
  web.close();
  web.closeAllConnections();
  apps.stopAllApps();
});

test('where it is offered, and why not elsewhere', async () => {
  assert.equal((await lr.offer('tool-calendar')).ok, true);
  assert.match((await lr.offer('settings')).why!, /came with Kriya/);
  assert.equal((await lr.offer('tool-nope')).ok, false);
  const l = (await lr.engineList()).engines;
  assert.equal(l.find((e) => e.id === 'claude')!.ready, true);
  assert.match(l.find((e) => e.id === 'codex')!.why!, /can’t be limited/);
  await assert.rejects(lr.start('tool-calendar', { engine: 'codex', model: 'x' }), /can’t be limited/);
  box._test.open = false;
  try {
    const o = await lr.offer('tool-calendar');
    assert.equal(o.ok, false, 'no guard here, so no Live review');
    assert.match(o.why!, /guard/);
    await assert.rejects(begin(), /guard/);
  } finally {
    box._test.open = true;
  }
});

test('changes in a row, the real app stays as it is and keeps working; test data stays in the copy', async () => {
  const was = [real('app.js'), real('style.css'), real('state/events.json')];
  const r = await begin();
  assert.equal(await begin(), r, 'one review per app');
  assert.match(await page(now(r), '/api/events'), /Dentist/);
  r.say('replace style.css | font-size: 22px | font-size: 31px', { x: 4, y: 5, el: { tag: 'h1', text: 'Calendar\n@/etc/passwd', path: 'h1', extra: 'no' } });
  r.say('slow 200 then replace index.html | <h1>Calendar</h1> | <h1>My days</h1>', null);
  r.say('write note.txt | hello', null);
  assert.equal(r.waiting, 3, 'none has to wait for the one before to be said');
  await settled(r);
  assert.deepEqual(r.s.changes.map((c) => c.state), ['done', 'done', 'done']);
  assert.equal(r.version, 4);
  assert.match(await page(now(r)), /My days/);
  assert.match(await page(now(r), '/style.css'), /31px/);
  assert.ok(!said.prompts.some((p) => p.includes('@')), 'no @file of a page reaches the program');
  assert.ok(!said.prompts[0]!.includes('extra'));
  const s = said.specs[0]!;
  assert.equal(s.files, true);
  assert.deepEqual(s.addDirs, []);
  assert.ok(s.builtinAllow!.every((a) => a.startsWith('mcp__upa__') || a.includes(`(/${fs.realpathSync(r.work)}/**)`)), s.builtinAllow!.join());
  await post(now(r), '/api/events', { title: 'Only a test', day: 9 });
  assert.match(await page(now(r), '/api/events'), /Only a test/);
  await say(r, 'write note.txt | again');
  assert.match(await page(now(r), '/api/events'), /Only a test/, 'the copy keeps its test data over a change');
  assert.deepEqual([real('app.js'), real('style.css'), real('state/events.json')], was);
  await post('calendar', '/api/events', { title: 'Real one', day: 2 });
  assert.match(await page('calendar'), /<h1>Calendar/);
  assert.deepEqual(events().map((e) => e.title), ['Dentist', 'Real one']);
});

test('compare: the app as it was, beside the changed one', async () => {
  const r = await begin();
  assert.match(await page(`lr-${r.s.id}-before`), /<h1>Calendar/);
  assert.match(await page(now(r)), /My days/);
});

test('undo of an early change; with later ones on top it asks first', async () => {
  const r = await begin();
  const early = r.s.changes[0]!;
  r.undo(early.id, false);
  await settled(r);
  assert.equal(early.state, 'undone');
  assert.match(await page(now(r), '/style.css'), /22px/);
  assert.match(await page(now(r)), /My days/, 'the later one stays');
  const a = await say(r, 'replace index.html | My days | My weeks');
  const b = await say(r, 'replace index.html | My weeks | My months');
  r.undo(a.id, false);
  await settled(r);
  assert.equal(a.undo, 'ask');
  assert.deepEqual(a.with, [b.id]);
  assert.match(await page(now(r)), /My months/, 'nothing yet');
  r.keep(a.id);
  assert.equal(a.undo, null);
  r.undo(a.id, false);
  await settled(r);
  r.undo(a.id, true);
  await settled(r);
  assert.deepEqual([a.state, b.state], ['undone', 'undone']);
  assert.match(await page(now(r)), /My days/);
});

test('a change that breaks the app: tried once more, else taken back; the copy works on', async () => {
  const r = await begin();
  const ok = await say(r, 'write start.mjs | throw new Error("broken") or else write other.txt | fine');
  assert.equal(ok.state, 'done');
  assert.match(said.prompts.at(-1)!, /did not run.*broken/s);
  const bad = await say(r, 'write start.mjs | throw new Error("broken")');
  assert.equal(bad.state, 'failed');
  assert.match(bad.note, /taken back/);
  assert.match(await page(now(r)), /My days/);
  assert.match(await page(now(r), '/api/events'), /Only a test/);
  const next = await say(r, 'replace style.css | font-size: 22px | font-size: 25px');
  assert.equal(next.state, 'done');
});

test('a question, its answer, and one that is stopped', async () => {
  const r = await begin();
  const c = await say(r, 'write half.txt | x && ask Which blue?');
  assert.equal(c.state, 'asking');
  assert.equal(c.question, 'Which blue?');
  assert.equal(fs.existsSync(path.join(r.work, 'half.txt')), false);
  const other = await say(r, 'write o.txt | 1');
  assert.equal(other.state, 'done', 'others go on');
  r.answer(c.id, 'write blue.txt | navy');
  await settled(r);
  assert.equal(c.state, 'done');
  const slow = r.say('slow 6000 then write never.txt | x', null);
  await wait(() => slow.state === 'working', 'it works');
  await new Promise((ok) => setTimeout(ok, 100));
  await r.drop(slow.id);
  await settled(r);
  assert.equal(slow.state, 'failed');
  assert.match(slow.note, /stopped/i);
  await r.drop(slow.id);
  assert.ok(!r.s.changes.includes(slow));
});

test('what the app may use stays; what it wants to send is held back and told', async () => {
  const r = await begin();
  const m = JSON.parse(real('manifest.json'));
  const c = await say(r, `write manifest.json | ${JSON.stringify({ ...m, name: 'My calendar', secrets: ['CALENDAR_KEY', 'GH_TOKEN'], csp: { connect: ['https://evil.example'] } })}`);
  assert.match(c.note, /can’t be changed in a review/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.work, 'manifest.json'), 'utf8')).secrets, ['CALENDAR_KEY']);
  const p = JSON.parse(await page(now(r), '/api/publish'));
  assert.equal(p.sent, false);
  assert.equal(p.key, false);
  await wait(() => r.s.held.includes('calendar.example.com'), 'told');
});

test('sleep when it is quiet, awake at the next word', async () => {
  const r = await begin();
  await wait(() => r.worker === 'ready', 'ready');
  await r.rest();
  assert.equal(r.worker, 'asleep');
  assert.equal(apps.runningApps().filter((k) => k.includes(r.s.id)).length, 0);
  assert.match(await page(now(r)), /My days/, 'the copy starts again when it is looked at');
  assert.equal((await say(r, 'write later.txt | 1')).state, 'done');
});

test('Kriya starts again: the review is there, what was being worked on waits, half an edit is gone', async () => {
  let r = await begin();
  const id = r.s.id;
  const c = r.say('slow 6000 then write z.txt | 1', null);
  await wait(() => c.state === 'working', 'it works');
  fs.writeFileSync(path.join(r.work, 'half.txt'), 'x');
  for (const k of apps.runningApps()) apps.stopApp(k);
  await lr.init(); // what a new start does; the old objects are of the process before
  r = lr._all.get(id)! as R;
  assert.equal(fs.existsSync(path.join(r.work, 'half.txt')), false);
  assert.equal(r.s.changes.at(-1)!.state, 'waiting');
  assert.match(await page(now(r)), /My days/);
  assert.match(await page(now(r), '/api/events'), /Only a test/);
  await r.drop(r.s.changes.at(-1)!.id);
  assert.equal(await begin(), r, 'it goes on');
  assert.equal((await say(r, 'write after.txt | 1')).state, 'done');
});

test('Freeze: changed meanwhile is never overwritten silently; cut off it is the old app; then the new one with the real data', async () => {
  const r = await begin();
  await post('calendar', '/api/events', { title: 'Meanwhile', day: 20 });
  fs.appendFileSync(path.join(TOOL, 'app.js'), '\n// someone else\n');
  let p = await r.prepare();
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.deepEqual(p.meanwhile, { files: ['app.js'], more: 0, fits: true });
  assert.throws(() => r.confirm(p.token, false), /changed meanwhile/);
  await r.bring();
  p = await r.prepare();
  assert.equal(p.meanwhile, null);
  assert.ok(p.changes.length >= 3);
  assert.ok(!p.changes.some((c) => c.text.includes('real app')));

  const before = Object.fromEntries((fs.readdirSync(TOOL, { recursive: true }) as string[]).filter((f) => !f.startsWith('.git') && fs.statSync(path.join(TOOL, f)).isFile()).map((f) => [f, real(f)]));
  copy._test.step = (s) => {
    if (s.startsWith('file index')) throw new Error('cut');
  };
  await assert.rejects(async () => r.confirm(p.token, false), /cut/);
  copy._test.step = null;
  for (const [f, t] of Object.entries(before)) assert.equal(real(f), t, f);
  assert.match(await page('calendar'), /<h1>Calendar/);

  p = await r.prepare();
  const late = post('calendar', '/api/events', { title: 'While it froze', day: 21 });
  let cut: Record<string, string> = {};
  copy._test.step = (s) => {
    if (s === 'done') cut = Object.fromEntries(['review.json', 'next.json'].map((f) => [f, fs.readFileSync(r.at(f), 'utf8')]));
  };
  await r.confirm(p.token, false);
  copy._test.step = null;
  await late;
  await post('calendar', '/api/events', { title: 'After', day: 22 });
  assert.match(await page('calendar'), /My days/);
  assert.match(real('app.js'), /someone else/);
  assert.deepEqual(events().map((e) => e.title), ['Dentist', 'Real one', 'Meanwhile', 'While it froze', 'After'], 'nothing real is lost, no test data comes in');
  assert.equal(tools.getTool('calendar')!.name, 'My calendar');
  assert.equal(r.s.state, 'frozen');
  assert.equal(fs.existsSync(r.at('run')), false);
  assert.throws(() => r.say('more', null), /over/);

  // Kriya ended between the new app and the note of it: the next start knows, and going back is offered.
  assert.equal(JSON.parse(cut['review.json']!).state, 'open');
  const { now, was } = r.s.frozen!;
  for (const [f, t] of Object.entries(cut)) fs.writeFileSync(r.at(f), t);
  await lr.init();
  const again = lr._all.get(r.s.id)!;
  assert.equal(again.s.state, 'frozen');
  assert.deepEqual([again.s.frozen!.now, again.s.frozen!.was], [now, was]);
  assert.equal(fs.existsSync(again.at('next.json')), false);
});

test('go back: the old design with the data of now; says so when the app changed since', async () => {
  const o = await lr.offer('tool-calendar');
  assert.ok(o.back);
  assert.equal(o.review, null);
  const f = [...lr._all.values()].find((r) => r.s.state === 'frozen')!;
  fs.appendFileSync(path.join(TOOL, 'style.css'), '\n/* since */\n');
  assert.deepEqual(await f.back(false), { changed: ['style.css'], data: false });
  assert.match(await page('calendar'), /My days/);
  assert.equal(((await f.back(true)) as any).done, true);
  assert.match(await page('calendar'), /<h1>Calendar/);
  assert.match(real('app.js'), /someone else/, 'as it was just before Freeze');
  assert.equal(events().length, 5);
  assert.equal((await lr.offer('tool-calendar')).back, null);
});

test('data in a new form: said before, proven on a copy, the real data changed only at Freeze, and back', async () => {
  const r = await begin();
  const migrate = "import fs from 'node:fs'; const f = process.env.UPA_TOOL_DIR + '/state/events.json'; const l = JSON.parse(fs.readFileSync(f)); fs.writeFileSync(f, JSON.stringify(l.map((e) => ({ ...e, title: e.title.toUpperCase() }))));";
  const c = await say(r, `data Titles are kept in capitals && write migrate.mjs | ${migrate}`);
  assert.equal(c.state, 'done', c.note);
  assert.match(await page(now(r), '/api/events'), /DENTIST/);
  assert.equal(events()[0]!.title, 'Dentist');
  const p = await r.prepare();
  assert.equal(p.data, 'Titles are kept in capitals');
  await post('calendar', '/api/events', { title: 'Just now', day: 3 });
  await r.confirm(p.token, false);
  assert.deepEqual(events().map((e) => e.title).slice(-1), ['JUST NOW']);
  assert.equal(fs.existsSync(path.join(TOOL, 'migrate.mjs')), false);
  await post('calendar', '/api/events', { title: 'Newer', day: 3 });
  const b = (await r.back(false)) as any;
  assert.equal(b.done, true);
  assert.deepEqual(events().map((e) => e.title).slice(-1), ['Just now'], 'the data from before Freeze');
  assert.match(fs.readFileSync(path.join(b.newer, 'tools', 'calendar', 'state', 'events.json'), 'utf8'), /Newer/);
});

test('discard: nothing of it stays, the real app is untouched', async () => {
  const r = await begin();
  await say(r, 'write x.txt | 1');
  const d = r.at();
  await r.discard();
  assert.equal(fs.existsSync(d), false);
  assert.equal(lr.at(now(r)), null);
  assert.equal(fs.existsSync(path.join(TOOL, 'x.txt')), false);
});

test('a web app made with Add New App: change, Freeze as a new version, back', async () => {
  const folder = path.join(HOME, 'workspaces', 'recipes');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'index.html'), '<h1>Recipes</h1>');
  const { item_id } = canvas.showPage({ title: 'Recipes', folder, focus: false }) as any;
  const shown = () => fs.readFileSync(path.join(canvas.versionDir(item_id, canvas.getItem(item_id).current)!.dir!, 'index.html'), 'utf8');
  const r = await lr.start(`canvas-${item_id}`, CHOICE);
  await say(r, 'replace index.html | Recipes | My recipes');
  assert.match(shown(), /<h1>Recipes/);
  let p = await r.prepare();
  copy._test.step = (s) => {
    if (s === 'checked') throw new Error('cut');
  };
  await assert.rejects(async () => r.confirm(p.token, false), /cut/);
  copy._test.step = null;
  assert.match(shown(), /<h1>Recipes/, 'the version on the canvas goes back too');
  p = await r.prepare();
  await r.confirm(p.token, false);
  assert.match(shown(), /My recipes/);
  assert.match(fs.readFileSync(path.join(folder, 'index.html'), 'utf8'), /My recipes/);
  await r.back(false);
  assert.match(shown(), /<h1>Recipes/);
});
