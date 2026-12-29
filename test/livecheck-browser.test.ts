import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { kriyaOne } from './universe-one.ts';

// canvas_check on apps (server/livecheck.ts): a new one has to be live both ways, an older one only gets a note, a page
// without data and without anything to press has nothing to prove. And it only looks: the data stays byte for byte.
const FIX = path.resolve(import.meta.dirname, 'fixtures/taskbook');
const page = fs.readFileSync(path.join(FIX, 'index.html'), 'utf8');
const DAYS = path.resolve(import.meta.dirname, 'fixtures/apploop');
const days = (how: string) => ({ html: fs.readFileSync(path.join(DAYS, 'index.html'), 'utf8').replace("HOW = 'right'", `HOW = '${how}'`), start: path.join(DAYS, 'start.mjs') });
const listens = page.replace("HOW = 'plain'", "HOW = 'listens'");
const APPS: Record<string, { html: string; old?: boolean; start?: string }> = {
  // APPLOOP1: pages that answer a state with a state, in one step or a longer way round, and some that only seem to.
  answers: { html: listens.replace('((filter = s.filter ?? filter), render())', '{ if (s.filter && s.filter !== filter) (filter = s.filter), render(), UPA.setState({ filter }); }') },
  calendar: days('answers'),
  around: days('around'),
  late: days('late'),
  // A busy machine: its answers to the first two states go out together, as one, and that round ends by itself.
  merged: { ...days('around'), html: days('around').html.replace('const keep = () => fetch(', 'let first = 0;\n  const keep = async () => (await new Promise((r) => setTimeout(r, Math.max(0, (first ||= Date.now()) + 500 - Date.now()))), save());\n  const save = () => fetch(') },
  right: days('right'),
  ticks: { html: listens + '<script>setInterval(() => UPA.setState({ at: Date.now() }), 200)</script>' },
  corrects: { html: listens.replace('((filter = s.filter ?? filter), render())', "{ if (['all', 'short'].includes(s.filter)) (filter = s.filter), render(); else UPA.setState({ filter }); }") },
  live: { html: page.replace("HOW = 'plain'", "HOW = 'listens'") + '<script>fetch("api/items", { method: "POST", body: JSON.stringify({ text: "written at every start" }) })</script>' },
  plain: { html: page },
  older: { html: page, old: true },
  deaf: { html: page.replace("HOW = 'plain'", "HOW = 'listens'").replace('UPA.onData(load)', "UPA.onData(() => fetch('api/items'))") },
  mute: { html: page.replace("HOW = 'plain'", "HOW = 'listens'").replace('UPA.setState({ filter });\n  }', '}') },
};

describe('canvas_check: is an app live both ways', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  const data = (s: string) => path.join(k.home, 'tools', s, 'state', 'items.json');
  const check = async (s: string) => {
    const item = await k.master('canvas_open_tool', { tool: s, focus: false });
    return k.master('canvas_check', { item_id: item.item_id, screenshot: false });
  };
  before(async () => {
    k = await kriyaOne({ engine: true, testApps: false, prepare: (home: string) => {
      for (const [slug, a] of Object.entries(APPS)) {
        const dir = path.join(home, 'tools', slug);
        fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
        fs.copyFileSync(a.start ?? path.join(FIX, 'start.mjs'), path.join(dir, 'start.mjs'));
        fs.writeFileSync(path.join(dir, 'index.html'), a.html);
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug, name: slug, description: 'A list.', summary: 'A list.', app: { start: 'start.mjs' }, secrets: [], workers: false }));
        fs.writeFileSync(path.join(dir, 'state', 'items.json'), JSON.stringify([{ id: 1, text: 'Water the plants' }]));
        // Older: Kriya knew it before this version.
        if (a.old) for (const x of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit', '-qm', 'Add']]) assert.equal(spawnSync('git', ['-C', dir, ...x]).status, 0);
      }
    } });
    const master = () => JSON.parse(fs.readFileSync(path.join(k.home, 'state', 'state.json'), 'utf8')).sessions.master?.token; // its session starts after the server
    for (let i = 0; i < 200 && !master(); i++) await new Promise((r) => setTimeout(r, 100));
    await k.master('reload_tools', {});
  });
  after(async () => void (await k?.close()));

  test('a new app that is live passes, one that is not is reported with the reason', async () => {
    const live = await check('live');
    assert.deepEqual([live.ok, live.live], [true, { data: 'ok', state: 'ok' }], JSON.stringify(live));
    const plain = await check('plain');
    assert.equal(plain.ok, false);
    assert.deepEqual([plain.live.data, plain.live.state], ['missing', 'missing']);
    assert.match(plain.problem, /^the app is not live: .*doesn’t listen.*UPA\.onData\(load\).*Also: Kriya can’t set or read/);
    const deaf = await check('deaf');
    assert.deepEqual([deaf.ok, deaf.live.data, deaf.live.state], [false, 'missing', 'ok']);
    assert.match(deaf.problem, /doesn’t show what changed/);
    const mute = await check('mute');
    assert.deepEqual([mute.ok, mute.live.data, mute.live.state], [false, 'ok', 'missing'], JSON.stringify(mute));
    assert.match(mute.problem, /can’t read what it shows/);
  });

  test('an older app opens as before and only gets a note', async () => {
    const r = await check('older');
    assert.equal(r.ok, true);
    assert.match(r.note, /older app that is not live/);
  });

  test('canvas pages: a page to look at has nothing to prove; an app with a server has', async () => {
    const still = path.join(k.home, 'workspaces', 'still');
    fs.mkdirSync(still, { recursive: true });
    fs.writeFileSync(path.join(still, 'index.html'), '<!doctype html><title>A page</title><h1>The year in one picture</h1>');
    const a = await k.master('canvas_show', { title: 'A page', folder: still });
    const r = await k.master('canvas_check', { item_id: a.item_id, screenshot: false });
    assert.deepEqual([r.ok, r.live], [true, { data: 'not applicable', state: 'not applicable' }], JSON.stringify(r));
    const app = path.join(k.home, 'workspaces', 'app');
    fs.mkdirSync(app, { recursive: true });
    fs.copyFileSync(path.join(FIX, 'start.mjs'), path.join(app, 'start.mjs'));
    fs.writeFileSync(path.join(app, 'index.html'), page);
    const b = await k.master('canvas_show', { title: 'An app', folder: app });
    const x = await k.master('canvas_check', { item_id: b.item_id, screenshot: false });
    assert.equal(x.ok, false);
    assert.match(x.problem, /not live/);
  });

  for (const s of ['answers', 'calendar', 'around', 'late', 'merged'])
    test(`a page that keeps answering states is reported, with how to put it right: ${s}`, async () => {
      const r = await check(s);
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.equal(r.live.rounds, 'endless', JSON.stringify(r.live));
      assert.match(r.problem, /goes round for ever.*UPA\.onState should only draw/);
    });

  for (const s of ['right', 'ticks', 'corrects'])
    test(`a page that does not go round passes: ${s}`, async () => {
      const r = await check(s);
      assert.deepEqual([r.ok, r.live.data, r.live.state, r.live.rounds], [true, 'ok', 'ok', undefined], JSON.stringify(r));
    });

  test('the state is as it was: nothing the look sends reaches Kriya or an open window', async () => {
    const { item_id } = await k.master('canvas_open_tool', { tool: 'live', focus: false });
    for (const s of ['live', 'calendar']) {
      const state = s === 'live' ? { filter: 'short', note: 'mine' } : { day: 7, note: 'mine' };
      await k.master('canvas_set_state', { tool: s, state, replace: true });
      const kept = () => fs.readFileSync(path.join(k.home, 'tools', s, 'state', 'items.json'), 'utf8');
      const before = s === 'calendar' ? kept() : '';
      await k.master('canvas_check', { item_id: s === 'live' ? item_id : (await k.master('canvas_get_state', { tool: s })).item_id, screenshot: false });
      assert.deepEqual((await k.master('canvas_get_state', { tool: s })).state, state, s);
      if (before) assert.equal(kept(), before);
    }
    assert.equal(fs.existsSync(path.join(k.home, 'tools', 'around', 'state', 'settings.json')), false, 'its settings were never written');
  });

  test('nothing was written by looking (only the check of blank pages loads an app as a person does)', async () => {
    for (const s of ['plain', 'older', 'deaf', 'mute']) assert.equal(fs.readFileSync(data(s), 'utf8'), '[{"id":1,"text":"Water the plants"}]', s);
    // This one writes at every start by itself: once for the ordinary look, never for the live one.
    assert.equal(JSON.parse(fs.readFileSync(data('live'), 'utf8')).length, 3); // looked at twice
    assert.deepEqual(k.errors, []);
  });
});
