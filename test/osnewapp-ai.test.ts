import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, before, beforeEach, describe, test } from 'node:test';
import { writePng } from '../server/osnewappicon.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// Which AI builds a new app (server/osnewappai.ts): chosen on the form, checked by the server, handed to the worker, kept for
// another try and for a later change, never replaced silently.

const png = `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}`;
const APP = { kind: 'desk', name: 'Packing list', want: 'A list for each order, with a tick when it is packed.', icon: { glyph: 'box', colour: 'sea', png } };
const WEB = { kind: 'web', name: 'Tip helper', want: 'A public tip calculator, no sign-in, no data saved. Anyone with the link can use it.' };
const NATIVE = { kind: 'native', name: 'Glue timer', want: 'A large timer for glue and paint.' };
const HAIKU = { engine: 'claude', model: 'haiku', effort: 'high' };
const GEMINI = { engine: 'agy', model: 'gemini-3.8-pro', effort: 'low' };

describe('Add New App: which AI builds it', () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  before(async () => {
    process.env.UPA_CLAUDE_BIN = '/bin/false'; // the one real worker below never gets further than its start
    f = await fakeNewApp({ home: tmpDir('newapp-ai') });
    await f.call('parts/get', { id: 'base' });
    for (const t = Date.now(); Date.now() - t < 5000 && (await f.call('list')).parts[0].state !== 'have'; ) await new Promise((r) => setTimeout(r, 20));
  });
  after(async () => {
    f?.close();
    // Its terminal opens a moment after spawnWorker(), and once more when the engine ends at once: end it until it stays away.
    for (let gone = 0; gone < 5; await new Promise((r) => setTimeout(r, 200))) gone = spawnSync('tmux', ['-L', process.env.UPA_TMUX_SOCKET!, 'kill-server']).status ? gone + 1 : 0;
  });
  beforeEach(() => void (f.engines.find((e) => e.id === 'agy')!.signedIn = true));
  const make = async (o: object) => {
    const r = await f.call('create', { ...APP, ...o });
    assert.equal(r.status, 200, JSON.stringify(r));
    return r.app.id as string;
  };
  const given = () => {
    const { harness, engine, model, effort } = f.job.last().a;
    return { harness, engine, model, effort };
  };
  const agy = (on: boolean) => void (f.engines.find((e) => e.id === 'agy')!.signedIn = on);

  test('what is offered: every engine, those that are not ready with the reason, and the usual one for coding workers first', async () => {
    const v = await f.call('ai');
    assert.deepEqual(v.engines.map((e: any) => [e.id, e.ready]), [['claude', true], ['codex', false], ['agy', true], ['local', false]]);
    assert.match(v.engines[1].why, /not signed in.*Settings/);
    assert.match(v.engines[3].why, /No local model/);
    assert.deepEqual(v.choice, { engine: 'claude', model: 'sonnet', effort: 'medium' }, 'as a worker nobody names anything for');
    assert.equal(v.note, undefined);
    f.registry.setSettings({ workerDefaults: { coding: { engine: 'agy', model: 'gemini-3.8-pro', effort: 'high' } } });
    assert.deepEqual((await f.call('ai')).choice, { engine: 'agy', model: 'gemini-3.8-pro', effort: 'high' }, 'the person’s own default');
    agy(false);
    const off = await f.call('ai');
    assert.equal(off.choice.engine, 'claude');
    assert.match(off.note, /Antigravity can’t build it now.*not signed in/, 'and why it is another one');
    f.registry.setSettings({ workerDefaults: { coding: null } });
  });

  test('engine, model and effort reach the worker, for all three kinds', async () => {
    for (const [o, ai, want] of [[APP, HAIKU, { harness: 'claude', engine: undefined, model: 'haiku', effort: 'high' }], [WEB, GEMINI, { harness: 'agy', engine: undefined, model: 'gemini-3.8-pro', effort: 'low' }], [NATIVE, { engine: 'claude', model: '', effort: 'max' }, { harness: 'claude', engine: undefined, model: 'opus', effort: 'max' }]] as const) {
      const id = await make({ ...o, ai });
      const a = await f.until(id, 'building');
      assert.deepEqual(given(), want, o.kind);
      assert.match(a.ai.words, /Claude Code · Haiku 5\.5 · high effort|Antigravity · Gemini 3\.8 Pro · low effort|Opus 5\.6 \(default\) · max effort/);
      await f.call('stop', { id });
    }
  });
  test('through the wizard’s page too', async () => {
    const id = await make({ kind: 'web', name: 'Workshop', want: 'Pick a date, leave a name, and get a short answer.', ai: GEMINI });
    const a = await f.until(id, 'asking');
    f.canvas.setState(a.open.tab, { kind: 'app-wizard', phase: 'accepted', appId: 'workshop', title: 'Workshop', answers: { audience: 'anyone', data: 'browser', signIn: 'no', offlineKriya: true, device: 'phone' }, chosenStack: 'static-hosting' }, 'ui');
    await f.until(id, 'building');
    assert.equal(given().harness, 'agy');
    await f.call('stop', { id });
  });
  test('nothing chosen: as before, the worker’s own default decides', async () => {
    const id = await make({ name: 'Plain' });
    await f.until(id, 'building');
    assert.deepEqual(given(), { harness: undefined, engine: undefined, model: undefined, effort: undefined });
    await f.call('stop', { id });
  });

  test('tried again: the same AI; another one when the person picks it there', async () => {
    const id = await make({ name: 'Again', ai: GEMINI });
    await f.until(id, 'building');
    f.job.end('failed', 'No luck.');
    await f.until(id, 'failed');
    f.newapp._reset(); // Kriya was started again meanwhile
    await f.call('retry', { id });
    await f.until(id, 'building');
    assert.deepEqual([given().harness, given().model, given().effort], ['agy', 'gemini-3.8-pro', 'low']);
    f.job.end('failed', 'No luck.');
    await f.until(id, 'failed');
    assert.equal((await f.call('retry', { id, ai: { ...HAIKU, effort: 'huge' } })).status, 400);
    assert.equal((await f.app(id)).state, 'failed', 'a wrong choice changes nothing');
    await f.call('retry', { id, ai: HAIKU });
    await f.until(id, 'building');
    assert.deepEqual([given().harness, given().model], ['claude', 'haiku']);
    await f.call('stop', { id });
  });
  test('sent back by Kriya’s own check: the same AI', async () => {
    f.newapp._setDeps({ live: async () => ({ problem: 'it does not follow' }) as any });
    const id = await make({ name: 'Not live', ai: GEMINI });
    await f.until(id, 'building');
    const n = f.jobs.length;
    f.job.good();
    f.job.end('done');
    for (const t = Date.now(); Date.now() - t < 10_000 && f.jobs.length === n; ) await new Promise((r) => setTimeout(r, 20));
    f.newapp._setDeps({ live: async () => null as any });
    assert.deepEqual([f.jobs.length, given().harness], [n + 1, 'agy']);
    await f.call('stop', { id });
  });

  test('not ready any more when the build starts: said, and no other AI builds it', async () => {
    const id = await make({ name: 'Signed out', ai: GEMINI });
    await f.until(id, 'building');
    f.job.end('failed', 'x');
    await f.until(id, 'failed');
    agy(false);
    const n = f.jobs.length;
    await f.call('retry', { id });
    const a = await f.until(id, 'failed');
    assert.match(a.why, /Antigravity can’t build it now\. Google Antigravity is not signed in/);
    assert.equal(f.jobs.length, n, 'nobody was started');
  });

  test('a wrong choice is refused by the server', async () => {
    for (const [ai, status, says] of [
      [{ engine: 'codex', model: '', effort: 'low' }, 409, /Codex can’t build it now.*not signed in/], [{ engine: 'gpt', model: '', effort: '' }, 409, /not on this computer/],
      [{ ...HAIKU, model: 'x; rm -rf' }, 409, /does not offer/], [{ ...HAIKU, effort: '' }, 400, /effort is one of low/], ['claude', 400, /Choose which AI/], [{ engine: '__proto__' }, 409, /not on this computer/],
    ] as [unknown, number, RegExp][]) {
      const n = (await f.call('list')).apps.length;
      const r = await f.call('create', { ...APP, name: 'Wrong', ai });
      assert.equal(r.status, status, JSON.stringify(ai));
      assert.match(r.error, says);
      assert.equal((await f.call('list')).apps.length, n, 'no icon for it');
    }
  });

  test('the last choice is remembered; the usual one follows Settings again', async () => {
    await f.call('stop', { id: await make({ name: 'One', ai: HAIKU }) });
    assert.deepEqual((await f.call('ai')).choice, HAIKU);
    agy(true);
    await f.call('stop', { id: await make({ name: 'Two', ai: { engine: 'claude', model: 'sonnet', effort: 'medium' } }) });
    f.registry.setSettings({ workerDefaults: { coding: { engine: 'agy', model: '', effort: '' } } });
    assert.equal((await f.call('ai')).choice.engine, 'agy');
    f.registry.setSettings({ workerDefaults: { coding: null } });
  });

  test('changed later from the chat: a worker in the app’s folder runs on the same AI, unless an engine is named', async () => {
    const id = await make({ name: 'Later', ai: HAIKU });
    await f.until(id, 'building');
    const { folder } = f.job.last().a;
    f.job.good();
    f.job.end('done');
    await f.until(id, 'ready');
    const job = { name: 'Change it', task: 'Add a search box.', folder, kind: 'coding' as const, tools: [] };
    const w = f.workers.spawnWorker({ ...job, model: 'opus', effort: 'low' }) as any;
    assert.deepEqual([w.model, w.effort, w.harness], ['haiku', 'high', undefined]);
    assert.match(w.ai, /Haiku 5\.5.*the person chose it for Later/);
    assert.equal((f.workers.spawnWorker({ ...job, harness: 'claude', model: 'opus' }) as any).model, 'opus', 'asked for by name');
    assert.equal((f.workers.spawnWorker({ ...job, folder: `${folder}-other` }) as any).model, 'sonnet', 'another folder');
    f.engines[0]!.signedIn = false;
    try {
      assert.throws(() => f.workers.spawnWorker(job), /Later is built with .*not signed in.*Ask the person/);
    } finally {
      f.engines[0]!.signedIn = true;
      for (const x of f.store.state.workers.slice(-3)) await f.workers.stopWorker(x.id);
    }
  });
});
