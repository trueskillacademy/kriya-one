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
const APPS: Record<string, { html: string; old?: boolean }> = {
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
    k = await kriyaOne({ on: true, engine: true, testApps: false, prepare: (home: string) => {
      for (const [slug, a] of Object.entries(APPS)) {
        const dir = path.join(home, 'tools', slug);
        fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
        fs.copyFileSync(path.join(FIX, 'start.mjs'), path.join(dir, 'start.mjs'));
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

  test('nothing was written by looking (only the check of blank pages loads an app as a person does)', async () => {
    for (const s of ['plain', 'older', 'deaf', 'mute']) assert.equal(fs.readFileSync(data(s), 'utf8'), '[{"id":1,"text":"Water the plants"}]', s);
    // This one writes at every start by itself: once for the ordinary look, never for the live one.
    assert.equal(JSON.parse(fs.readFileSync(data('live'), 'utf8')).length, 2);
    assert.deepEqual(k.errors, []);
  });
});
