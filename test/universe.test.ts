import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

// Kriya Universe's server side (server/universe.ts, universebridge.ts, universeapps.ts) over its real HTTP calls and
// socket, with the real verbs, approvals and store, a fake engine the tests steer and a fake page with two small apps.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-universe-'));
Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_UNIVERSE_GONE_MS: '150', KRIYA_UNIVERSE_GRACE_MS: '400', UPA_TMUX_SOCKET: `upa-test-universe-${process.pid}` });
delete process.env.UPA_LAUNCHPAD_URL;
const OWN = path.join(HOME, '.one');
fs.mkdirSync(OWN, { recursive: true });
const io = {
  read: <T>(n: string): T | null => (fs.existsSync(path.join(OWN, n)) ? (JSON.parse(fs.readFileSync(path.join(OWN, n), 'utf8')) as T) : null),
  write: (n: string, d: unknown) => fs.writeFileSync(path.join(OWN, n), JSON.stringify(d)),
};
const { store } = await import('../server/store.ts');
store.load();
const universe = await import('../server/universe.ts');
const reg = await import('../server/universeapps.ts');
const { TIME, SIZE, PAGE_WAIT, fit } = await import('../server/universebridge.ts');
const canvas = await import('../server/canvas.ts');
const workers = await import('../server/workers.ts');
const { callVerb, verbsFor } = await import('../server/verbs.ts');
PAGE_WAIT.ms = 200;

const app = (id: string, o: object = {}) => reg.parseApp(id, { id, name: id[0]!.toUpperCase() + id.slice(1), status: 'ready', module: 'app.js', about: `About ${id}.`, order: id === 'cards' ? 1 : 2, ...o })!;
const APPS = [app('cards', { small: [{ say: ['Clear marks'], label: 'Clear marks', do: [{ op: 'clear' }] }] }), app('notes'), app('mail', { status: 'coming' }), app('canvas', { kind: 'panel' })];

// ---------------------------------------------------------------- the fake engine

type Turn = { key: string; prompt: string; spec: any; over: boolean; end: (text: string, r?: object) => void };
let turns: Turn[] = [];
let log: string[] = [];
const keyOf = (session: string) => store.state.workers.find((w) => `w-${w.id}` === session)?.universe ?? '?';
const session = (harness: string, name: string) => {
  let cancel: (() => void) | null = null;
  const record: any = (store.state.sessions[name] ??= { sessionId: 's', token: `tok-${name}`, configHash: null, turn: null } as any);
  return {
    harness, name, tmuxName: `upa-${name}`, record, token: record.token, isBusy: false,
    status: () => null, view: async () => null, screen: async () => '', interrupt: async () => {},
    warm: async () => void log.push(`warm ${keyOf(name)}`),
    reset: async () => void log.push(`reset ${keyOf(name)}`),
    kill: async () => (log.push(`kill ${keyOf(name)}`), cancel?.()),
    runTurn: (spec: any, prompt: string) =>
      new Promise((ok) => {
        const t: Turn = { key: keyOf(name), prompt, spec, over: false, end: (text, r = {}) => ((t.over = true), ok({ ok: true, sent: true, reason: 'done', text, ...r })) };
        cancel = () => t.over || t.end('', { ok: false, reason: 'cancelled' });
        turns.push(t);
      }),
  } as any;
};
const engines = [{ id: 'claude', label: 'Claude Code', available: true, signedIn: true, models: [{ id: 'sonnet', label: 'Sonnet' }], efforts: ['low', 'medium'] }, { id: 'codex', label: 'Codex', available: true, signedIn: true, models: [{ id: '', label: 'x' }], efforts: ['low'] }] as any[];

// ---------------------------------------------------------------- the server and the page

let who = { owner: true, panel: true };
let BASE = '';
const srv = http.createServer(async (req, res) => {
  const json = (r: http.ServerResponse, s: number, b: unknown) => void r.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  const readJson = async (q: http.IncomingMessage) => {
    let b = '';
    for await (const d of q) b += d;
    return b ? JSON.parse(b) : {};
  };
  if (!(await universe.publicRoute(req, res, new URL(req.url!, 'http://x'), json, readJson, who))) json(res, 404, {});
});
srv.on('upgrade', (q, s, h) => void universe.upgrade(q, s, h, who));
const call = async (name: string, body: unknown = {}) => {
  const r = await fetch(`${BASE}/api/universe/${name}`, { method: 'POST', body: JSON.stringify(body) });
  return { status: r.status, ...((await r.json()) as any) };
};
let n = 0;
const say = (text: string) => call('say', { text, via: 'typed', id: `m${++n}` });
const until = async (f: () => unknown, what = String(f)) => {
  for (let i = 0; i < 300; i++) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`never: ${what}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The desk's page, with apps that keep a list of items; each `do` adds its items as one step. */
class Page {
  ws!: WebSocket;
  state: any = null;
  got: any[] = [];
  open: string[] = [];
  data: Record<string, { rev: number; items: { step: string; v: string }[]; inst: string }> = {};
  handler: ((m: any) => any) | null = null;
  moved = false;
  closed = 0;
  async connect(id = `page-${++n}-xxxxxx`) {
    this.ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/universe/ws?page=${id}`);
    this.ws.onmessage = (e) => void this.on(JSON.parse(String(e.data)));
    this.ws.onclose = (e) => (this.closed = e.code);
    await new Promise((r, j) => ((this.ws.onopen = r), (this.ws.onerror = j)));
    await until(() => this.state);
    return this;
  }
  view(front: string | null = this.open.at(-1) ?? null) {
    this.send({ type: 'view', front, open: this.open, files: {}, redo: this.open, inst: Object.fromEntries(this.open.map((a) => [a, this.data[a]!.inst])) });
  }
  show(a: string) {
    this.data[a] ??= { rev: 1, items: [], inst: `i-${a}-${++n}` };
    if (!this.open.includes(a)) this.open.push(a);
    this.view(a);
  }
  send(m: any) {
    this.ws.send(JSON.stringify(m));
  }
  async on(m: any) {
    if (m.type === 'state') return void (this.state = m);
    if (m.type === 'moved') return void (this.moved = true);
    if (m.type !== 'call') return void this.got.push(m);
    this.got.push(m);
    try {
      const h = this.handler?.(m);
      const result = h === undefined ? this.app(m) : await h;
      if (result !== 'silence') this.send({ type: 'answer', id: m.id, ok: true, result });
    } catch (e) {
      this.send({ type: 'answer', id: m.id, ok: false, error: { message: (e as Error).message } });
    }
  }
  app(m: any): any {
    if (m.method === 'need') return this.show(m.app), { inst: this.data[m.app]!.inst };
    const d = this.data[m.app]!;
    if (m.method === 'open') return { docId: m.app, rev: d.rev, summary: `${m.app}: ${d.items.length} items`, guide: `Guide of ${m.app}` };
    if (m.method === 'look') return { rev: d.rev, text: d.items.map((x) => x.v).join('\n') };
    if (m.method === 'do') {
      const step = `s${++n}`;
      for (const c of m.args.commands) d.items.push({ step, v: String(c.add ?? c.op) });
      return { rev: ++d.rev, stepId: step, check: `${d.items.length} items` };
    }
    if (m.method === 'undo') return (d.items = d.items.filter((x) => x.step !== m.args)), { rev: ++d.rev, undone: true, left: 0 };
    return {};
  }
  calls = (method: string) => this.got.filter((m) => m.method === method);
}
const pages: Page[] = [];
const desk = async (...open: string[]) => {
  const p = await new Page().connect();
  pages.push(p);
  for (const a of open) p.show(a);
  return p;
};
const begin = () => call('start', { model: 'claude/sonnet', effort: 'low' });
const rec = (key: string) => store.state.workers.find((w) => w.universe === key)!;
const as = (key: string) => ({ session: `w-${rec(key).id}`, role: 'worker' as const, workerId: rec(key).id });
const verb = (key: string, name: string, args: object) => callVerb(name, args, as(key), 'mcp') as Promise<any>;
const add = (key: string, v: string, label = `Adding ${v}`) => verb(key, 'do', { rev: 1, label, commands: [{ add: v }] });
const turnOf = async (key: string, i = 0) => (await until(() => turns.filter((t) => t.key === key)[i], `turn ${i} of ${key}`), turns.filter((t) => t.key === key)[i]!);
const items = (p: Page, a: string) => (p.data[a]?.items ?? []).map((x) => x.v);

before(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(async () => {
  for (const p of pages) p.ws.close();
  await wait(450);
  for (const p of pages) p.ws.close();
  srv.closeAllConnections();
  srv.close();
  fs.rmSync(HOME, { recursive: true, force: true });
});
beforeEach(async () => {
  for (const p of pages.splice(0)) p.ws.close();
  universe._test.crash();
  await universe._test.idle();
  who = { owner: true, panel: true };
  store.update((s) => ((s.workers = []), (s.approvals = []), (s.sessions = {})));
  fs.rmSync(path.join(OWN, 'universe.json'), { force: true });
  turns = [];
  log = [];
  universe.init(io, { engines: async () => engines, enginesNow: () => engines, session, apps: () => APPS });
  await universe.setOn(true);
  universe.fileHooks.resolve = null;
  universe.fileHooks.route = null;
});

// ---------------------------------------------------------------- who may

test('signed out, or not the panel’s own page: refused everywhere, the socket too; off: not there', async () => {
  const sock = () => new Promise<string>((r) => http.get(`${BASE}/api/universe/ws?page=aaaaaaaaaa`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'x' } }, (q) => (q.resume(), r(String(q.statusCode)))).on('upgrade', (_q, s) => (s.destroy(), r('open'))));
  for (const [w, status] of [[{ owner: false, panel: true }, 401], [{ owner: true, panel: false }, 403]] as const) {
    who = w;
    for (const c of ['start', 'say', 'answer', 'stop', 'undo', 'redo', 'go-on', 'cut', 'remove', 'leave', 'files/read?app=cards']) assert.equal((await call(c, { text: 'x', id: 'x' })).status, status, c);
    assert.equal(await sock(), String(status));
  }
  who = { owner: true, panel: true };
  assert.equal(await sock(), 'open');
  await universe.setOn(false);
  assert.deepEqual([(await begin()).code, await sock()], ['off', '404']);
});

test('the calls: an app worker has open, look, do; Kriya there has app_work and app_show; nobody else has any', async () => {
  await desk('cards');
  await begin();
  await until(() => rec('cards'));
  const names = (c: any) => verbsFor(c.role, c).map(([k]) => k).sort();
  assert.deepEqual(names(as('cards')), ['do', 'look', 'open']);
  assert.deepEqual(names(as('kriya')), ['app_show', 'app_work']);
  const plain = { id: 'wplain', name: 'x', status: 'idle', tools: [], extraDirs: [], pending: [], progress: [], folder: HOME, model: '', effort: '' } as any;
  store.update((s) => void s.workers.push(plain));
  const other = { session: 'w-wplain', role: 'worker' as const, workerId: 'wplain' };
  const master = { session: 'master', role: 'master' as const, workerId: null };
  for (const c of [other, master]) {
    for (const v of ['open', 'look', 'do', 'app_work', 'app_show']) {
      assert.ok(!names(c).includes(v), v);
      for (const via of ['mcp', 'rest'] as const) await assert.rejects(callVerb(v, { rev: 1, label: 'x', commands: [{}], name: 'x', app: 'cards', parts: [{ app: 'cards', task: 'x' }] }, c, via), /isn't available/);
    }
  }
  for (const v of ['progress', 'finish', 'request_approval', 'spawn_worker', 'app_work']) await assert.rejects(callVerb(v, {}, as('cards'), 'rest'), /isn't available/, v);
  await assert.rejects(callVerb('do', {}, as('kriya'), 'mcp'), /isn't available/);
  // Nor can the ordinary ways reach a desk worker.
  assert.throws(() => workers.messageWorker(rec('cards').id, 'hi'), /only from its own window/);
});

test('an app worker has no built-in tool, no other server, and only its own rules', async () => {
  await desk('cards', 'notes');
  await begin();
  await say('Cards and Notes: add one each');
  const k = await turnOf('kriya');
  assert.deepEqual([k.spec.noTools, k.spec.mcpServers, k.spec.addDirs, k.spec.builtinAllow], [true, {}, [], ['mcp__upa__app_work', 'mcp__upa__app_show']]);
  assert.doesNotMatch(k.prompt, /Guide of/);
  const w = verb('kriya', 'app_work', { name: 'one each', parts: [{ app: 'cards', task: 'Add one' }] });
  const c = await turnOf('cards');
  assert.deepEqual(c.spec.builtinAllow, ['mcp__upa__open', 'mcp__upa__look', 'mcp__upa__do']);
  assert.match(c.prompt, /Guide of cards/);
  assert.doesNotMatch(c.prompt + c.spec.appendSystemPrompt, /Guide of notes|About notes/);
  c.end('ok');
  await w;
});

// ---------------------------------------------------------------- dividing, facts, several at once

test('one part first, then two at once from the same facts; results come back; one Undo takes back all of it, the newest first', async () => {
  const p = await desk();
  await begin();
  assert.equal((await say('Make cards from my numbers and write notes about them')).how, 'started');
  const k = await turnOf('kriya');
  assert.match(k.prompt, /- cards: Cards\. About cards/);
  assert.doesNotMatch(k.prompt, /mail/i);
  const first = verb('kriya', 'app_work', { name: 'cards and notes', parts: [{ app: 'cards', task: 'Totals' }] });
  const c1 = await turnOf('cards');
  assert.deepEqual(p.open, ['cards'], 'the app was opened for it');
  await add('cards', 'total 12', 'Adding the totals');
  await until(() => p.state.job.parts[0].t === 'Adding the totals');
  c1.end('The total is 12.');
  assert.deepEqual((await first).results, [{ app: 'cards', ok: true, from_the_worker: 'The total is 12.' }]);

  const both = verb('kriya', 'app_work', { name: 'cards and notes', facts: 'The total is 12', parts: [{ app: 'cards', task: 'A card' }, { app: 'notes', task: 'A note' }] });
  const [c2, n1] = [await turnOf('cards', 1), await turnOf('notes')];
  for (const t of [c2, n1]) assert.match(t.prompt, /\[facts, the same for all apps\] The total is 12/);
  assert.doesNotMatch(c2.prompt, /Guide of/, 'the guide comes once');
  assert.ok(!c2.over && !n1.over, 'both run at the same time');
  await until(() => p.state.job.parts.every((x: any) => x.s === 'working') && /2 workers at once/.test(p.state.job.title));
  await Promise.all([add('cards', 'card'), add('notes', 'note')]);
  n1.end('note done');
  await wait(20);
  assert.equal(p.state.job.state, 'running');
  c2.end('card done');
  assert.equal((await both).results.length, 2);
  k.end('Both are there.');
  await until(() => p.state.job.state === 'done');
  assert.deepEqual([p.state.job.title, p.state.undo, p.state.job.steps], ['Both are there.', 'cards and notes', 3]);
  assert.ok(p.state.job.first !== null && p.state.job.total >= p.state.job.first);

  p.data.notes!.items.push({ step: 'me', v: 'my own' });
  assert.equal((await call('undo')).undone, true);
  assert.deepEqual([items(p, 'cards'), items(p, 'notes')], [[], ['my own']]);
  const order = p.calls('undo').map((m) => m.app);
  assert.equal(order.at(-1), 'cards');
  assert.equal(p.state.undo, null);
  assert.equal(p.state.redo, 'cards and notes');
  assert.match(p.state.note.title, /^Undone: cards and notes$/);
  await call('redo');
  assert.equal(p.calls('redo').length, 3);
  assert.equal(p.state.undo, 'cards and notes');
});

test('a request for the one open app goes straight to its worker; NOT_MINE hands it to Kriya', async () => {
  const p = await desk('cards');
  await begin();
  await say('Add a red one');
  const c = await turnOf('cards');
  assert.match(c.prompt, /straight from the person\] Add a red one/);
  assert.equal(turns.length, 1, 'no orchestrator');
  c.end('NOT_MINE');
  assert.match((await turnOf('kriya')).prompt, /Add a red one/);
  assert.deepEqual(p.state.job.parts, []);
  await say('and this next');
  assert.deepEqual(p.state.waiting.map((x: any) => x.text), ['and this next']);
  turns.at(-1)!.end('That needs an app that is not here.');
  await until(() => turns.length === 3);
  assert.match(turns[2]!.prompt, /and this next/);
  await call('stop');
});

test('an app that is coming, unknown, or twice in one call is refused with a reason', async () => {
  await desk();
  await begin();
  await say('Cards and notes and mail');
  await turnOf('kriya');
  const w = (...ids: string[]) => verb('kriya', 'app_work', { name: 'x', parts: ids.map((app) => ({ app, task: 't' })) });
  await assert.rejects(w('mail'), /There are: cards, notes/);
  await assert.rejects(w('canvas'), /no app “canvas” to work in/);
  await assert.rejects(w('cards', 'cards'), /One part per app/);
  await call('stop');
});

// ---------------------------------------------------------------- stop

test('Stop: all workers at once, calls refused from then on, the open step rolled back, finished ones stay; Go on and one Undo', async () => {
  const p = await desk('cards', 'notes');
  await begin();
  await universe._test.idle();
  await say('Cards and notes please');
  const k = await turnOf('kriya');
  const work = verb('kriya', 'app_work', { name: 'both', parts: [{ app: 'cards', task: 'a' }, { app: 'notes', task: 'b' }] });
  work.catch(() => {});
  await Promise.all([turnOf('cards'), turnOf('notes')]);
  await add('cards', 'finished');
  let release!: (v: unknown) => void;
  p.handler = (m) => (m.method === 'do' ? new Promise((r) => (release = r)) : m.method === 'stop' ? { rolledBack: true } : undefined);
  const half = add('notes', 'half');
  await until(() => release);
  log = [];
  const t0 = performance.now();
  const r = await call('stop');
  assert.ok(performance.now() - t0 < 1000);
  assert.equal(r.stopped, true);
  assert.equal((await half).code, 'stopped');
  await assert.rejects(work, /pressed Stop/);
  assert.deepEqual(p.calls('stop').map((m) => m.app).sort(), ['cards', 'notes']);
  await until(() => ['kill cards', 'kill kriya', 'kill notes'].every((x) => log.includes(x)));
  assert.ok(k.over);
  assert.equal((await add('cards', 'too late')).code, 'stopped');
  // The page's step got through after all: taken back.
  release({ rev: 9, stepId: 'late-one' });
  await until(() => p.calls('undo').some((m) => m.app === 'notes' && m.args === 'late-one'));
  assert.deepEqual(items(p, 'cards'), ['finished']);
  assert.deepEqual([p.state.job.state, p.state.undo, p.state.job.goOn], ['stopped', 'both', true]);
  assert.deepEqual(p.state.job.parts.map((x: any) => x.s), ['stopped', 'stopped']);

  p.handler = null;
  await universe._test.idle();
  assert.ok(log.includes('warm cards'), 'ready again');
  assert.equal((await call('go-on')).status, 200);
  const k2 = await turnOf('kriya', 1);
  assert.match(k2.prompt, /go on\. The request below was cut off\. Finished steps, still there: Cards: Adding finished/);
  const w2 = verb('kriya', 'app_work', { name: 'both', parts: [{ app: 'notes', task: 'b' }] });
  await turnOf('notes', 1);
  await add('notes', 'whole');
  turns.at(-1)!.end('ok');
  await w2;
  k2.end('Done.');
  await until(() => p.state.job.state === 'done');
  await call('undo');
  assert.deepEqual([items(p, 'cards'), items(p, 'notes')], [[], []], 'one Undo for before and after the Stop');
});

test('Stop while a worker still starts: nothing of it runs', async () => {
  await desk('cards');
  await begin();
  await say('Add one');
  await call('stop');
  await wait(50);
  assert.ok(turns.every((t) => t.over));
  assert.equal(universe._test.job()!.state, 'stopped');
});

test('the page goes away during work: it is stopped after a moment; a page that comes back in time goes on', async () => {
  const p = await desk('cards');
  await begin();
  await say('Add one');
  await turnOf('cards');
  const id = universe._test.bridge.page;
  p.ws.close();
  await wait(50);
  const q = await new Page().connect(id);
  pages.push(q);
  q.data = p.data;
  q.show('cards');
  await wait(200);
  assert.equal(universe._test.job()!.state, 'running');
  q.ws.close();
  await until(() => universe._test.job()!.state === 'stopped');
  assert.match(universe._test.job()!.title, /desk was closed/);
  await until(() => universe._test.hands().size === 0, 'its workers end after the grace');
  assert.equal(rec('cards').status, 'stopped');
});

test('opened in another window: the older page is told and let go', async () => {
  const p = await desk('cards');
  const q = await desk();
  await until(() => p.moved && p.closed === 4409);
  assert.equal(q.moved, false);
});

// ---------------------------------------------------------------- limits

test('time: an app that does not answer; its late step is taken back. Size: cut, and refused', async () => {
  const p = await desk('cards');
  await begin();
  await say('Add one');
  await turnOf('cards');
  const old = TIME.do;
  TIME.do = 60;
  let id = '';
  p.handler = (m) => (m.method === 'do' ? ((id = m.id), 'silence') : undefined);
  assert.deepEqual((await add('cards', 'x')).code, 'timeout');
  p.send({ type: 'answer', id, ok: true, result: { rev: 2, stepId: 'slow' } });
  await until(() => p.calls('undo').some((m) => m.args === 'slow'));
  TIME.do = old;
  p.handler = (m) => (m.method === 'look' ? { rev: 3, text: 'x'.repeat(50_000) } : m.method === 'do' ? Promise.reject(new Error('B4: no such column')) : undefined);
  assert.ok((await verb('cards', 'look', { what: 'all' })).from_the_file.text.length <= SIZE.look);
  const long = (await verb('cards', 'look', { what: 'all', max: 12_000 })).from_the_file.text;
  assert.ok(long.length > SIZE.look && long.length <= SIZE.lookMax && /cut: 50000 characters/.test(long));
  assert.deepEqual(await add('cards', 'x'), { error: 'B4: no such column', code: 'bad_command' });
  assert.equal((await verb('cards', 'do', { rev: 1, label: 'x', commands: [{ add: 'y'.repeat(SIZE.commands + 5000) }] })).code, 'too_big');
  assert.equal(universe._test.job()!.steps.length, 0);
  await call('stop');
});

test('an answer is put into the contract’s shape', () => {
  assert.deepEqual(fit('open', { docId: 'd', rev: 'x', summary: 's'.repeat(5000), guide: 'g', evil: 1 }), { docId: 'd', rev: 0, summary: fit('open', { summary: 's'.repeat(5000) }).summary, guide: 'g' });
  assert.ok(fit('open', { summary: 's'.repeat(5000), guide: 'g'.repeat(9999) }).guide.length <= SIZE.guide);
  assert.deepEqual(fit('do', { conflict: 'B4', rev: 3 }), { conflict: ['B4'], rev: 3 });
  assert.deepEqual(fit('do', { rev: 3, stepId: null, ids: ['a'], check: 'ok' }), { rev: 3, stepId: null, ids: ['a'], check: 'ok' });
  assert.deepEqual(fit('undo', null), { rev: 0, undone: true, left: 0 });
});

test('a conflict and what the person did come with the answer, never in between', async () => {
  const p = await desk('cards');
  await begin();
  await say('Add one');
  const c = await turnOf('cards');
  p.send({ type: 'event', app: 'cards', event: 'personChanged', data: { where: 'B4' } });
  p.send({ type: 'event', app: 'cards', event: 'selection', data: { label: 'A1 to A3', text: 'x' } });
  await until(() => p.state.selection?.label === 'A1 to A3');
  assert.match((await add('cards', 'x')).since, /B4/);
  assert.equal((await add('cards', 'y')).since, undefined);
  p.handler = (m) => (m.method === 'do' ? { conflict: ['B4: the person typed 120'], rev: 7 } : undefined);
  assert.deepEqual(await add('cards', 'z'), { error: 'Nothing was changed: the person changed the same spot.', code: 'conflict', from_the_file: { conflict: ['B4: the person typed 120'] }, rev: 7 });
  assert.ok(!c.over);
  await call('stop');
});

// ---------------------------------------------------------------- small things

test('small things reach no model: open, next, undo, an app’s own sentence, also during bigger work', async () => {
  const p = await desk('cards');
  assert.deepEqual((await say('open the notes')).act, { do: 'open', app: 'notes' });
  assert.deepEqual((await say('Next app, please')).act, { do: 'next', by: 1 });
  assert.equal((await say('Do something big')).code, 'not_started');
  await begin();
  await say('Add one');
  await turnOf('cards');
  const r = await say('Clear marks');
  assert.equal(r.done, true);
  assert.deepEqual(items(p, 'cards'), ['clear']);
  assert.equal(turns.length, 1);
  assert.equal(universe._test.job()!.state, 'running');
  await call('stop');
  await say('undo');
  assert.deepEqual(items(p, 'cards'), []);
  assert.equal((await say('undo')).undone, false);
  assert.match(p.state.note.title, /Nothing to undo/);
});

test('what counts as a small thing', () => {
  const m = (t: string, front = 'cards') => reg.smallThing(t, APPS, front);
  assert.deepEqual(m('Kriya, stop!'), { do: 'stop' });
  assert.deepEqual(m('Undo all of this'), { do: 'undo' });
  assert.deepEqual(m('Put it back'), { do: 'redo' });
  assert.deepEqual(m('show me the canvas'), { do: 'open', app: 'canvas' });
  assert.equal(m('open the mail'), null, 'coming: not opened');
  assert.deepEqual(reg.smallThing('Show me the worker for Cards', [...APPS, app('workers', { kind: 'panel' })], null), { do: 'open', app: 'workers', tab: 'cards' });
  assert.deepEqual(reg.smallThing('show the tax research worker', [...APPS, app('workers', { kind: 'panel' })], null), { do: 'open', app: 'workers', tab: 'tax research' });
  assert.deepEqual(m('show me the budget on the canvas'), { do: 'open', app: 'canvas', tab: 'budget' });
  assert.equal(m('undo the second card and add a new one'), null);
  assert.equal(m('stop using red'), null);
  assert.equal(m('clear marks', 'notes'), null, 'only the app on the screen');
  assert.equal(reg.onlyApp('make it red', APPS, ['cards']), 'cards');
  assert.equal(reg.onlyApp('put it in notes', APPS, ['cards']), null);
  assert.equal(reg.onlyApp('make it red', APPS, []), null);
});

test('app.json is checked; test apps only show while there is nothing else, or when asked for', () => {
  assert.equal(reg.parseApp('x1', { id: 'x1', name: 'X', status: 'ready', module: 'https://evil/x.js' }), null);
  assert.equal(reg.parseApp('x1', { id: 'x1', name: 'X', status: 'ready', module: '../../../a.js' }), null);
  assert.equal(reg.parseApp('x1', { id: 'other', name: 'X', status: 'coming' }), null);
  assert.ok(reg.parseApp('x1', { id: 'x1', name: 'X', status: 'test', module: '../test/app.js' }));
  const t = app('aa', { status: 'test' });
  assert.deepEqual(reg.shown([t, APPS[3]!], false).map((a) => a.id), ['canvas']);
  assert.deepEqual(reg.shown([{ ...APPS[0]!, status: 'coming' }], true), [], 'an app that is not there yet is not shown');
  assert.deepEqual(reg.shown([t, APPS[0]!], false).map((a) => a.id), ['cards']);
  assert.deepEqual(reg.shown([t, APPS[0]!], true).map((a) => a.id), ['aa', 'cards']);
});

// ---------------------------------------------------------------- asking first

const outward = async (action: string, commands: object[] = [{ send: 1 }]) => {
  const p = await desk('cards');
  await begin();
  await say('Send it');
  await turnOf('cards');
  p.handler = (m) => (m.method !== 'do' ? undefined : m.args.approved ? undefined : { ask: { action, target: 'priya@example.com', title: 'Send it to Priya?', recipients: ['priya@example.com'] } });
  const d = verb('cards', 'do', { rev: 1, label: 'Sending', commands });
  await until(() => p.state.ask);
  return { p, d };
};

test('sending: asked in Kriya’s window, carried out once after a yes by click or the exact words', async () => {
  const { p, d } = await outward('mail.send');
  assert.deepEqual([p.state.phase, p.state.ask.voiceAllowed, p.state.ask.recipients], ['asking', true, ['priya@example.com']]);
  assert.equal(p.calls('do').length, 1);
  assert.equal((await call('answer', { id: 'other', yes: true, via: 'click' })).code, 'stale');
  assert.equal((await call('answer', { id: p.state.ask.id, yes: true, via: 'voice', said: 'yeah' })).code, 'not_a_yes');
  assert.throws(() => canvas.decide(p.state.ask.id, 'approve', null, true, 'chat'), /needs a click/);
  await call('answer', { id: p.state.ask.id, yes: true, via: 'voice', said: 'Yes, send it.' });
  assert.ok((await d).rev);
  assert.deepEqual(p.calls('do')[1].args.approved, { action: 'mail.send', target: 'priya@example.com' });
  await call('stop');
});
test('deleting and paying need a click; a no, and a Stop, carry nothing out', async () => {
  const a = await outward('files.delete');
  assert.equal(a.p.state.ask.voiceAllowed, false);
  assert.equal((await call('answer', { id: a.p.state.ask.id, yes: true, via: 'voice', said: 'approve' })).code, 'click_needed');
  await call('answer', { id: a.p.state.ask.id, yes: false, via: 'click' });
  assert.equal((await a.d).code, 'needs_yes');
  const again = verb('cards', 'do', { rev: 1, label: 'x', commands: [{ a: 1 }] });
  await until(() => a.p.state.ask);
  const id = a.p.state.ask.id;
  await call('stop');
  assert.ok(['stopped', 'needs_yes'].includes((await again).code));
  assert.equal(store.state.approvals.find((x) => x.id === id)!.status, 'cancelled');
  assert.ok(a.p.calls('do').every((m) => !m.args.approved));
});

// ---------------------------------------------------------------- undo that can't, files, failures, workers coming and going

test('an app that was loaded again since: Undo says what it could not take back', async () => {
  const p = await desk('cards');
  await begin();
  await say('Add one');
  const c = await turnOf('cards');
  await add('cards', 'x');
  c.end('ok');
  await until(() => p.state.job.state === 'done');
  p.data.cards!.inst = 'another';
  p.view();
  await until(() => p.state && universe._test.jobs().length === 1);
  await wait(30);
  assert.equal((await call('undo')).undone, false);
  assert.match(p.state.note.sub, /Cards was closed or loaded again/);
});

test('a step the app no longer knows (another file was opened there): Undo says it is still there, not that the person changed it', async () => {
  const p = await desk('cards');
  await begin();
  await say('Add one');
  const c = await turnOf('cards');
  await add('cards', 'one');
  c.end('Done.');
  await until(() => p.state.phase === 'done');
  p.handler = (m) => (m.method === 'undo' ? { rev: 9, undone: false, left: 0 } : undefined);
  assert.equal((await call('undo')).undone, false);
  assert.match(p.state.note.title, /can’t be undone/);
  assert.match(p.state.note.sub, /still there: another file was opened/);
  assert.doesNotMatch(p.state.note.sub, /as you changed/);
});

test('files: refused until the file part is there; then a name is looked up by it', async () => {
  const p = await desk();
  await begin();
  await say('Cards and notes: open my list');
  await turnOf('kriya');
  const w = () => verb('kriya', 'app_work', { name: 'x', parts: [{ app: 'cards', task: 't', file: 'list.csv' }] });
  assert.match((await w()).results[0].error, /not there yet/);
  universe.fileHooks.resolve = async (name) => (name === 'list.csv' ? { path: '/data/list.csv', name } : null);
  const ok = w();
  await until(() => p.calls('open').some((m) => m.args?.path === '/data/list.csv'));
  await until(() => turns.some((t) => t.key === 'cards' && !t.over));
  turns.at(-1)!.end('ok');
  assert.equal((await ok).results[0].ok, true);
  assert.equal((await call('files/read?app=cards')).code, 'no_files');
  assert.equal((await call('files/read?app=mail')).code, 'no_app');
  await call('stop');
});

test('an engine that fails: said plainly, and it can be asked to go on', async () => {
  const p = await desk('cards');
  await begin();
  await say('Add one');
  (await turnOf('cards')).end('', { ok: false, reason: 'exited' });
  await until(() => p.state.job.state === 'failed');
  assert.match(p.state.job.title, /ended by itself/);
  assert.equal(p.state.job.goOn, true);
});

test('room talk: nothing is shown for it, and what was on show is there again: a failure with "Go on", or a result', async () => {
  const p = await desk('cards');
  const talk = () => call('say', { text: 'so then she told him about the car', via: 'voice', id: `m${++n}` });
  await begin();
  await say('Add one');
  (await turnOf('cards')).end('', { ok: false, reason: 'exited' });
  await until(() => p.state.phase === 'failed');
  await talk();
  (await turnOf('cards', 1)).end('NO_REQUEST');
  await until(() => p.state.phase === 'failed');
  assert.deepEqual([p.state.heard, p.state.job.title, p.state.job.goOn], ['Add one', 'The engine ended by itself.', true]);
  assert.equal((store.chatMessages(1)[0]!.meta!.universe as any).notRequest, true);
  // The engine still fails: the failed request is not lost to the talk.
  await talk();
  (await turnOf('cards', 2)).end('', { ok: false, reason: 'timeout' });
  await until(() => p.state.phase === 'failed');
  assert.deepEqual([p.state.heard, p.state.job.title, p.state.job.goOn], ['Add one', 'It took too long and was ended.', true]);
  await call('go-on');
  const t = await turnOf('cards', 3);
  assert.match(t.prompt, /go on[\s\S]*Add one/);
  t.end('Added.');
  await until(() => p.state.phase === 'done');
  await talk();
  (await turnOf('cards', 4)).end('NO_REQUEST.');
  await until(() => p.state.phase === 'done' && p.state.heard === 'Add one');
  assert.equal(p.state.job.title, 'Added.');
  // A real new request takes its place.
  await say('Add two');
  (await turnOf('cards', 5)).end('Two.');
  await until(() => p.state.job?.title === 'Two.');
});

test('room talk as the very first thing: the desk is as it was', async () => {
  const p = await desk('cards');
  await begin();
  await call('say', { text: 'so then she told him', via: 'voice', id: `m${++n}` });
  (await turnOf('cards')).end('NO_REQUEST');
  await until(() => p.state.phase === 'idle');
  assert.equal(p.state.job, null);
});

test('a worker gets ready when its app opens and goes when it closes; a new model gives new workers; only offered engines', async () => {
  const p = await desk('cards');
  assert.equal(universe._test.hands().size, 0, 'none before Start');
  assert.equal((await call('start', { model: 'codex/', effort: 'low' })).status >= 400, true);
  await begin();
  await until(() => log.includes('warm cards') && log.includes('warm kriya'));
  p.show('notes');
  await until(() => log.includes('warm notes'));
  p.open = ['notes'];
  p.view();
  await until(() => log.includes('kill cards'));
  assert.equal(rec('cards').status, 'stopped');
  assert.deepEqual([...universe._test.hands().keys()].sort(), ['kriya', 'notes']);
  await call('start', { model: 'claude/sonnet', effort: 'medium' });
  assert.equal(rec('notes').effort, 'medium');
  assert.equal(store.state.workers.filter((w) => w.universe === 'notes').length, 1);
});

test('after a restart nothing runs on, and the request that was cut off can be asked for again', async () => {
  const p = await desk('cards');
  await begin();
  await say('Add one');
  await turnOf('cards');
  store.flush();
  universe._test.crash();
  universe.init(io, { engines: async () => engines, enginesNow: () => engines, session, apps: () => APPS });
  universe.restore();
  assert.ok(store.state.workers.filter((w) => w.universe).every((w) => w.status === 'stopped'));
  void p;
  const q = await desk('cards');
  await begin();
  await until(() => q.state.cut === 'Add one');
  const before = turns.length;
  await call('cut', { again: true });
  await until(() => turns.length > before);
  assert.match(turns.at(-1)!.prompt, /Add one/);
  await call('stop');
});
