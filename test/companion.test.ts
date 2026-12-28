import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

// Companion's server side (server/companion.ts) over its real HTTP calls and WebSocket, with the real approval store,
// guard, verbs and desktop driver (driving tools/desktop/test/fake-agent-desktop.mjs) and a fake engine the tests steer.
// The real engine side (a message mid-turn, an end that leaves nothing running) is test/companionsession.test.ts.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-companion-'));
Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', UPA_DESKTOP_CALLS_PER_MIN: '100000', KRIYA_COMPANION_GRACE_MS: '60000', UPA_TMUX_SOCKET: `upa-test-companion-${process.pid}` });
delete process.env.UPA_LAUNCHPAD_URL;
const OWN = path.join(HOME, '.one');
fs.mkdirSync(OWN, { recursive: true });
const io = {
  read: <T>(n: string): T | null => (fs.existsSync(path.join(OWN, n)) ? (JSON.parse(fs.readFileSync(path.join(OWN, n), 'utf8')) as T) : null),
  write: (n: string, d: unknown) => fs.writeFileSync(path.join(OWN, n), JSON.stringify(d)),
};
const { store } = await import('../server/store.ts');
store.load();
const companion = await import('../server/companion.ts');
const canvas = await import('../server/canvas.ts');
const dd = await import('../server/desktopdriver.ts');
const link = await import('../server/desktoplink.ts');
const workers = await import('../server/workers.ts');
const guard = await import('../server/guard.ts');
const { callVerb, verbsFor } = await import('../server/verbs.ts');
const { bus } = await import('../server/bus.ts');

// ---------------------------------------------------------------- the fake engine

type Turn = { prompt: string; steered: string[]; spec: any; ev: (e: any) => void; end: (text: string, r?: object) => void; over: boolean };
const turns: Turn[] = [];
let kills = 0;
let resets = 0;
let steers = true;
const newSession = (harness: string, name: string) => {
  let cancel: (() => void) | null = null;
  const record: any = (store.state.sessions[name] ??= { sessionId: 's', token: `tok-${name}`, configHash: null, turn: null } as any);
  return {
    harness, name, tmuxName: `upa-${name}`, record, token: record.token, isBusy: false,
    status: () => null, view: async () => null, screen: async () => '', interrupt: async () => {},
    reset: async () => void resets++,
    kill: async () => (kills++, cancel?.()),
    ...(steers && harness === 'claude' ? { steer: async (t: string) => (turns.at(-1)?.over === false ? (turns.at(-1)!.steered.push(t), true) : false) } : {}),
    runTurn: (spec: any, prompt: string, o: any) =>
      new Promise((ok) => {
        record.turn = { sentAt: Date.now(), transcriptOffset: 0 };
        const t: Turn = { prompt, spec, steered: [], over: false, ev: (e) => o.onEvent?.(e), end: (text, r = {}) => ((t.over = true), (record.turn = null), ok({ ok: true, sent: true, reason: 'done', text, ...r })) };
        cancel = () => t.over || t.end('', { ok: false, reason: 'cancelled' });
        turns.push(t);
      }),
  } as any;
};
const model = (id: string, label = id) => ({ id, label });
const engine = (id: string, models: any[], o: object = {}) => ({ id, label: id === 'claude' ? 'Claude Code' : id, available: true, signedIn: true, models, efforts: ['low', 'medium', 'high'], ...o }) as any;
let engines: any[] = [];
let machineStops = 0;
const init = () => companion.init(io, { engines: async () => engines, enginesNow: () => engines, session: newSession, stopMachines: () => void machineStops++ });

// ---------------------------------------------------------------- the server, the window

let who = { owner: true, panel: true };
let BASE = '';
const srv = http.createServer(async (req, res) => {
  const json = (r: http.ServerResponse, s: number, b: unknown) => void r.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  const readJson = async (q: http.IncomingMessage) => {
    let b = '';
    for await (const d of q) b += d;
    return b ? JSON.parse(b) : {};
  };
  if (!(await companion.publicRoute(req, res, new URL(req.url!, 'http://x'), json, readJson, who))) json(res, 404, {});
});
srv.on('upgrade', (q, s, h) => void companion.upgrade(q, s, h, who));
const call = async (name: string, body: unknown = {}) => {
  const r = await fetch(`${BASE}/api/companion/${name}`, { method: 'POST', body: JSON.stringify(body) });
  return { status: r.status, ...((await r.json()) as any) };
};
const options = async () => (await (await fetch(`${BASE}/api/companion/options`)).json()) as any;
let msg = 0;
const say = (text: string, via = 'voice', id = `m${++msg}`) => call('say', { text, via, id });
const until = async (f: () => unknown, what = String(f)) => {
  for (let i = 0; i < 200; i++) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`never: ${what}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const running = (n: number) => until(() => turns.length === n && !turns[n - 1]!.over, `turn ${n}`);
const rec = () => store.state.workers.find((w) => w.companion)!;
const caller = () => ({ session: `w-${rec().id}`, role: 'worker' as const, workerId: rec().id });
const ask = (o: object = {}) => callVerb('request_approval', { title: 'Send the mail to Asha?', details: 'Subject: Budget', action: 'mail.send', target: 'Mail', recipients: ['asha@example.com'], ...o }, caller(), 'mcp') as Promise<any>;
const restart = async () => {
  store.flush();
  companion._test.crash();
  init();
  companion.restore();
  await wait(20);
};

const FAKE = path.resolve(import.meta.dirname, '../tools/desktop/test/fake-agent-desktop.mjs');
const DESK = path.join(OWN, 'desktop-control');
const fakeDesk = () => JSON.parse(fs.readFileSync(path.join(DESK, 'fake.json'), 'utf8'));
const step = (op: string, args: object = {}, c: any = caller()) => link.DESKTOP_VERBS.desktop_link.run({ action: 'call', machine: 'local', op, args } as any, c) as Promise<any>;

before(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(() => {
  srv.closeAllConnections();
  srv.close();
  fs.rmSync(HOME, { recursive: true, force: true });
});
beforeEach(async () => {
  companion._test.crash();
  who = { owner: true, panel: true };
  steers = true;
  engines = [engine('claude', [model('', 'Opus (default)'), model('sonnet', 'Sonnet')]), engine('codex', [model('', 'Codex’s default')]), engine('agy', [model('')]), engine('local', [model('', 'Local')])];
  store.update((s) => ((s.workers = []), (s.approvals = []), (s.sessions = {})));
  fs.rmSync(path.join(OWN, 'companion.json'), { force: true });
  fs.rmSync(DESK, { recursive: true, force: true });
  turns.length = 0;
  kills = resets = 0;
  dd._test({ bin: { resolveAgentDesktop: () => ({ path: FAKE, version: '1.4.1', ok: true, why: null }), isDesktopBetaOn: () => true }, locked: async () => false, settleMs: 0 });
  init();
  await companion.setOn(true);
});
const begin = () => call('start', { model: 'claude/sonnet', effort: 'medium' });

// ---------------------------------------------------------------- who may

test('signed out, or not the panel’s own page: refused everywhere, the socket too; off: not there', async () => {
  const ws = () => new Promise<string>((r) => http.get(`${BASE}/api/companion/ws`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'x' } }, (q) => (q.resume(), r(String(q.statusCode)))).on('upgrade', (_q, s) => (s.destroy(), r('open'))));
  for (const [w, status] of [[{ owner: false, panel: true }, 401], [{ owner: true, panel: false }, 403]] as const) {
    who = w;
    for (const c of ['start', 'say', 'answer', 'stop', 'carry-on', 'remove', 'pause', 'close']) assert.equal((await call(c, { text: 'x', id: 'x' })).status, status, c);
    assert.equal((await fetch(`${BASE}/api/companion/options`)).status, status);
    assert.equal(await ws(), String(status));
  }
  who = { owner: true, panel: true };
  assert.equal(await ws(), 'open');
  await companion.setOn(false);
  assert.deepEqual([(await begin()).code, (await say('x')).code, await ws()], ['off', 'off', '404']);
  assert.equal(rec(), undefined);
});

test('switching it is told on the bus, and off ends the work', async () => {
  await companion.setOn(false);
  const heard: boolean[] = [];
  const hear = (e: any) => void (e.type === 'companion' && heard.push(e.on));
  bus.on('event', hear);
  await companion.setOn(true);
  await companion.setOn(true);
  await begin();
  await say('a long job');
  await running(1);
  await companion.setOn(false);
  bus.off('event', hear);
  assert.deepEqual(heard, [true, false]);
  assert.equal(turns[0]!.over, true);
});

// ---------------------------------------------------------------- start, turns

test('start: one worker, in the list, with a trusted worker’s tools; each request one turn of the same session', async () => {
  assert.equal((await call('say', { text: 'x', id: 'early' })).code, 'not_started');
  const r = await begin();
  assert.deepEqual([r.status, r.state.phase, r.state.model, r.state.effort, r.state.modelLabel], [200, 'idle', 'claude/sonnet', 'medium', 'Sonnet']);
  assert.equal(turns.length, 0, 'the engine starts with the first request');
  assert.equal((await begin()).sessionId, r.sessionId);
  assert.equal(store.state.workers.length, 1);
  assert.deepEqual(workers.workersView().map((w) => [w.name, w.status]), [['Companion', 'idle']]);
  assert.equal(rec().untrusted, undefined);

  assert.equal((await say('Add the rent')).how, 'started');
  await running(1);
  assert.match(turns[0]!.prompt, /\[said\] Add the rent/);
  assert.equal(turns[0]!.spec.model, 'sonnet');
  assert.match(turns[0]!.spec.appendSystemPrompt, /don't depend on each other together/);
  assert.equal(workers.workersView()[0]!.status, 'working');
  turns[0]!.ev({ kind: 'tool', id: 't1', name: 'Read', summary: 'Read x', path: '/a/Budget.xlsx' });
  turns[0]!.ev({ kind: 'tool', id: 't2', name: 'WebSearch', summary: 'Search rents' });
  turns[0]!.ev({ kind: 'tool_result', id: 't1', name: 'Read', ok: true, summary: '' });
  assert.deepEqual(companion.state().steps.map((s) => [s.text, s.state]), [['Reading Budget.xlsx', 'done'], ['Looking up rents', 'running']]);
  turns[0]!.end('Done. The rent is in.\nFILE: /a/Budget.xlsx');
  await until(() => companion.state().phase === 'idle');
  await wait(50);
  assert.equal(turns.length, 1, 'no "go on or finish" afterwards');
  const s = companion.state();
  assert.deepEqual([s.result!.text, s.result!.file, s.steps[1]!.state, s.lastRequest!.text], ['Done. The rent is in.', 'Budget.xlsx', 'done', 'Add the rent']);
  // Both in Kriya's chat, marked, and nothing for the assistant to do.
  assert.deepEqual(store.chatMessages(2).map((m) => [m.role, m.text, !!m.meta?.companion]), [['user', 'Add the rent', true], ['event', 'Done. The rent is in.', true]]);
  assert.equal(store.state.inbox.length, 0);
  assert.throws(() => workers.messageWorker(rec().id, 'do this'), /only from the user/);
});

test('no request: nothing is shown or said, and it doesn’t count as the user’s word', async () => {
  await begin();
  await say('so then she told him about the car');
  await running(1);
  turns[0]!.end('NO_REQUEST');
  await until(() => companion.state().phase === 'idle');
  assert.equal(companion.state().result, null);
  const m = store.chatMessages(1)[0]!;
  assert.deepEqual([m.role, (m.meta!.companion as any).notRequest], ['user', true]);
});

test('room talk after a result: the result is there again, it can be read nowhere else in the window', async () => {
  await begin();
  await say('Make a budget');
  await running(1);
  turns[0]!.end('Done. The total is 2,450.');
  await until(() => companion.state().phase === 'idle');
  await say('so then she told him about the car');
  await running(2);
  turns[1]!.end('NO_REQUEST');
  await until(() => companion.state().phase === 'idle');
  assert.equal(companion.state().result?.text, 'Done. The total is 2,450.');
  await say('Now add the rent');
  await running(3);
  assert.equal(companion.state().result, null, 'the next request takes it away');
});

test('a request during work goes into the running turn; where the engine takes none it waits, and can be removed', async () => {
  await begin();
  await say('Make a budget');
  await running(1);
  const r = await say('and add the rent');
  assert.equal(r.how, 'added');
  assert.match(turns[0]!.steered[0]!, /and add the rent$/);
  assert.equal(r.state.waiting.length, 0);
  turns[0]!.end('Done.');
  await until(() => companion.state().phase === 'idle');

  await call('start', { model: 'local/', effort: 'low' });
  await say('one');
  await running(2);
  const two = await say('two', 'typed', 'two');
  await say('three', 'typed', 'three');
  assert.equal(two.how, 'next');
  assert.deepEqual(companion.state().waiting, [{ id: 'two', text: 'two', kind: 'next', held: false }, { id: 'three', text: 'three', kind: 'next', held: false }]);
  assert.equal((await call('remove', { id: 'two' })).removed, true);
  assert.equal((await call('remove', { id: 'two' })).status, 404);
  turns[1]!.end('Done one.');
  await running(3);
  assert.match(turns[2]!.prompt, /\[typed\] three/);
  turns[2]!.end('Done three.');
});

test('the same message id twice counts once, after a restart too', async () => {
  await begin();
  await say('once', 'voice', 'same');
  await running(1);
  assert.equal((await say('once', 'voice', 'same')).duplicate, true);
  assert.equal(turns[0]!.steered.length, 0);
  turns[0]!.end('Done.');
  await until(() => companion.state().phase === 'idle');
  await restart();
  assert.equal((await say('once', 'voice', 'same')).duplicate, true);
  await wait(30);
  assert.equal(turns.length, 1);
  assert.equal(store.chatMessages(50).filter((m) => m.text === 'once').length, 1);
});

// ---------------------------------------------------------------- stop, carry on, restart, close

test('Stop during a desktop step: the program is killed, the turn too, at once; the desktop waits for the user’s word', async () => {
  await begin();
  await say('Write hello in the title');
  await running(1);
  const r = await step('read');
  const title = r.nodes.find((x: any) => x.name === 'Title').n;
  fs.writeFileSync(path.join(DESK, 'fake.json'), JSON.stringify({ ...fakeDesk(), hang: 'type' }));
  const typing = step('type', { id: title, text: 'hello' });
  await until(() => fs.existsSync(path.join(DESK, 'fake.json.hanging')));
  const pid = Number(fs.readFileSync(path.join(DESK, 'fake.json.hanging'), 'utf8'));
  const t0 = Date.now();
  const s = await call('stop');
  const ms = Date.now() - t0;
  assert.ok(ms < 500, `${ms} ms`);
  assert.deepEqual([s.stopped, s.state.phase, turns[0]!.over, (await typing).code], [true, 'stopped', true, 'user_control']);
  assert.deepEqual(s.state.waiting.map((w: any) => [w.text, w.kind, w.held]), [['Write hello in the title', 'unfinished', true]]);
  await wait(400);
  assert.throws(() => process.kill(pid, 0));
  assert.equal((await step('read')).code, 'user_control');
  await wait(30);
  assert.equal(turns.length, 1, 'nothing goes on by itself');
  // A word to Companion lets Companion go on, not what the assistant was doing on the screen.
  await say('Now look at the window');
  await running(2);
  turns[1]!.ev({ kind: 'tool', id: 't2', name: 'mcp__desktop__desktop_read', summary: 'read' });
  assert.equal((await step('read')).ok, true);
  assert.equal((await step('read', {}, { session: 'master', role: 'master', workerId: null })).code, 'user_control');
  store.postChat('user', 'go on');
  assert.equal((await step('read', {}, { session: 'master', role: 'master', workerId: null })).ok, true);
  assert.equal(companion.state().waiting.length, 0, 'the user moved on: the stopped work is dropped');
});

test('Stop during file work, then carry on: it is told what was cut off; requests that waited stay waiting till then', async () => {
  steers = false;
  await begin();
  await say('Make the sheet', 'typed', 'a');
  await running(1);
  await say('then mail it', 'typed', 'b');
  turns[0]!.ev({ kind: 'tool', id: 't1', name: 'Write', summary: 'Write x', path: '/a/x.csv' });
  const k = kills;
  assert.equal((await call('stop')).stopped, true);
  assert.ok(kills > k, 'the engine’s program is ended, not asked');
  assert.equal(companion.state().steps[0]!.state, 'failed');
  await wait(50);
  assert.equal(turns.length, 1);
  assert.deepEqual(companion.state().waiting.map((w) => [w.id, w.kind, w.held]), [['a', 'unfinished', true], ['b', 'next', true]]);
  assert.equal((await call('carry-on')).carriedOn, true);
  await running(2);
  assert.match(turns[1]!.prompt, /cut off because the user pressed Stop[\s\S]*First check what was really done[\s\S]*Make the sheet/);
  turns[1]!.end('Done.');
  await running(3);
  assert.match(turns[2]!.prompt, /then mail it/);
  turns[2]!.end('Mailed.');
});

test('Stop between turns: nothing to stop, nothing breaks; "stop" and "carry on" as sentences', async () => {
  await begin();
  let r = await call('stop');
  assert.deepEqual([r.stopped, r.state.phase], [false, 'idle']);
  assert.equal((await call('carry-on')).carriedOn, false);
  await say('a job');
  await running(1);
  r = await say('Kriya, stop!');
  assert.deepEqual([r.how, r.state.phase], ['stopped', 'stopped']);
  assert.equal((await say('Carry on.')).how, 'carried-on');
  await running(2);
  turns[1]!.end('Done.');
});

test('a restart in the middle: back idle, nothing runs by itself, the program left over is ended, carry on goes on', async () => {
  await begin();
  const id = rec().id;
  await say('Make a budget');
  await running(1);
  await say('and add the rent');
  const k = kills;
  await restart();
  await workers.resumeWorkers();
  await wait(50);
  const s = companion.state();
  assert.deepEqual([s.phase, s.pausedBy, s.sessionId, rec().status, turns.length], ['paused', 'restart', id, 'idle', 1]);
  assert.ok(kills > k);
  assert.equal(store.state.sessions[`w-${id}`]!.turn, null);
  await call('carry-on');
  await running(2);
  assert.match(turns[1]!.prompt, /Kriya was restarted[\s\S]*Make a budget[\s\S]*and add the rent/);
  turns[1]!.end('Done.');
  await until(() => companion.state().phase === 'idle');
});

test('close and open again: the engine sleeps, the conversation stays; never asleep while the window is open', async () => {
  const c = new WebSocket(`${BASE.replace('http', 'ws')}/api/companion/ws`);
  const states: any[] = [];
  c.onmessage = (e) => states.push(JSON.parse(String(e.data)));
  await until(() => states.length === 1);
  assert.equal(states[0].phase, 'notready');
  const id = (await begin()).sessionId;
  await say('one');
  await running(1);
  turns[0]!.end('Done.');
  await until(() => states.at(-1).phase === 'idle' && states.at(-1).result);
  assert.ok(states.every((s, i) => !i || s.rev > states[i - 1].rev));
  await wait(120);
  assert.equal(kills, 0);
  await say('two');
  await running(2);
  await call('close', { work: 'finish' });
  c.close();
  await wait(120);
  assert.equal(turns[1]!.over, false, 'it finishes');
  turns[1]!.end('Done two.');
  await until(() => kills === 1);
  assert.equal(resets, 0);
  assert.equal((await options()).session.id, id);
  assert.equal((await begin()).sessionId, id);
  await say('three');
  await running(3);
  await call('close', { work: 'stop' });
  assert.deepEqual([turns[2]!.over, companion.state().phase, companion.state().pausedBy], [true, 'paused', 'closed']);
  // Closed with nothing running, its socket gone in the same moment: asleep at once, not after the minute's grace.
  for (const x of companion.state().waiting) await call('remove', { id: x.id });
  await say('four');
  await running(4);
  turns[3]!.end('Done four.');
  await until(() => companion.state().phase === 'idle');
  const d = new WebSocket(`${BASE.replace('http', 'ws')}/api/companion/ws`);
  await new Promise((r) => (d.onmessage = r));
  const k = kills;
  void call('close', { work: 'finish' }).then(() => d.close());
  await until(() => kills > k);
});

test('locked or asleep: the work pauses and waits; pausing with nothing to do changes nothing', async () => {
  await begin();
  assert.equal((await call('pause', { reason: 'locked' })).state.phase, 'idle');
  assert.equal((await call('pause', { reason: 'lunch' })).status, 400);
  await say('a job');
  await running(1);
  const r = await call('pause', { reason: 'sleep' });
  assert.deepEqual([r.state.phase, r.state.pausedBy, turns[0]!.over], ['paused', 'sleep', true]);
  await say('something else');
  await running(2);
  turns[1]!.end('Done.');
  await until(() => companion.state().phase === 'paused');
  assert.deepEqual(companion.state().waiting.map((w) => w.text), ['a job'], 'kept until carried on or removed');
});

test('every way of ending work ends a step on a joined computer too', async () => {
  await begin();
  for (const [name, end] of [['stop', () => call('stop')], ['pause', () => call('pause', { reason: 'locked' })], ['close', () => call('close', { work: 'stop' })], ['off', () => companion.setOn(false)]] as const) {
    const n = turns.length;
    await say(`job ${n}`);
    await running(n + 1);
    machineStops = 0;
    await end();
    assert.deepEqual([turns[n]!.over, machineStops], [true, 1], name);
  }
});

test('a turn that failed: said in plain words, kept for "carry on"', async () => {
  await begin();
  await say('a job');
  await running(1);
  turns[0]!.end('', { ok: false, reason: 'exited' });
  await until(() => companion.state().phase === 'error');
  assert.equal(companion.state().error, 'The engine ended by itself.');
  await call('carry-on');
  await running(2);
  turns[1]!.end('Done.');
});

const failJob = async () => {
  await begin();
  await say('a job');
  await running(1);
  turns[0]!.end('', { ok: false, reason: 'exited' });
  await until(() => companion.state().phase === 'error');
};
const old = () => companion.state().waiting.map((w) => [w.text, w.kind, w.held]);

test('room talk after a failure: the error and "Carry on" are there again, as often as it happens', async () => {
  await failJob();
  for (const n of [2, 3]) {
    await say('so then she told him about the car');
    await running(n);
    assert.deepEqual(old(), [['a job', 'unfinished', true]], 'not dropped before it is known to be a request');
    turns[n - 1]!.end('NO_REQUEST');
    await until(() => companion.state().phase === 'error');
    assert.equal(companion.state().error, 'The engine ended by itself.');
  }
  await call('carry-on');
  await running(4);
  assert.match(turns[3]!.prompt, /cut off because it failed[\s\S]*a job/);
  turns[3]!.end('Done.');
  await until(() => companion.state().phase === 'idle');
  assert.deepEqual(old(), []);
});

test('after a failure: a real request takes the error away, at its first step or its answer; so does "Leave it"', async () => {
  await failJob();
  await say('Make a budget');
  await running(2);
  turns[1]!.ev({ kind: 'tool', id: 't1', name: 'Read', summary: 'Read x', path: '/a/x' });
  assert.deepEqual(old(), []);
  turns[1]!.end('', { ok: false, reason: 'exited' });
  await until(() => companion.state().phase === 'error');
  assert.deepEqual(old(), [['Make a budget', 'unfinished', true]]);
  await say('What is two and two?');
  await running(3);
  turns[2]!.end('Four.');
  await until(() => companion.state().phase === 'idle');
  assert.deepEqual([old(), companion.state().result!.text], [[], 'Four.']);

  await say('another job');
  await running(4);
  turns[3]!.end('', { ok: false, reason: 'exited' });
  await until(() => companion.state().phase === 'error');
  await call('remove', { id: companion.state().waiting[0]!.id });
  assert.deepEqual([companion.state().phase, companion.state().error], ['idle', null]);
});

test('room talk while the engine still fails: the failed work is not lost, and the talk does not pile up', async () => {
  await failJob();
  for (let n = 2; n < 8; n++) {
    await say(`so then ${n}`);
    await running(n);
    turns[n - 1]!.end('', { ok: false, reason: 'exited' });
    await until(() => companion.state().phase === 'error');
  }
  assert.equal(old()[0]![0], 'a job');
  assert.equal(old().length, 2);
});

test('carry on, said while room talk is still being looked at, takes the failed work up again', async () => {
  await failJob();
  await say('so then she told him about the car');
  await running(2);
  assert.equal((await say('carry on')).how, 'carried-on');
  turns[1]!.end('NO_REQUEST');
  await running(3);
  assert.match(turns[2]!.prompt, /a job/);
  turns[2]!.end('Done.');
  await until(() => companion.state().phase === 'idle');
});

test('room talk after a Stop: "Stopped" and "Go on" are there again', async () => {
  await begin();
  await say('a job');
  await running(1);
  await call('stop');
  await say('so then she told him about the car');
  await running(2);
  turns[1]!.end('NO_REQUEST');
  await until(() => companion.state().phase === 'stopped');
  assert.deepEqual(old(), [['a job', 'unfinished', true]]);
});

// ---------------------------------------------------------------- the model

test('options: Kriya’s own lists, the engines that are signed in; the last choice, and when it is gone', async () => {
  let o = await options();
  assert.deepEqual(o.models.map((m: any) => m.id), ['claude/', 'claude/sonnet', 'local/']);
  assert.deepEqual([o.last, o.session, o.desktop.ready], [null, null, true]);
  await begin();
  o = await options();
  assert.deepEqual(o.last, { model: 'claude/sonnet', label: 'Sonnet', effort: 'medium', auto: true, available: true });
  engines[0].models = [model('', 'Opus (default)')];
  o = await options();
  assert.equal(o.last.available, false);
  assert.match(o.last.why, /no longer offered/);
  assert.equal((await begin()).code, 'model_gone');
  engines[0].signedIn = false;
  assert.match((await options()).last.why, /not signed in/);
  assert.equal((await begin()).code, 'not_ready');
  assert.equal(companion.state().phase, 'notready');
  engines = [];
  o = await options();
  assert.deepEqual([o.checking, o.last.available], [true, false]);
  dd._test({ bin: { resolveAgentDesktop: () => ({ path: null, version: null, ok: false, why: null }), isDesktopBetaOn: () => false } });
  o = await options();
  assert.deepEqual([o.desktop.ready, o.desktop.state], [false, 'new']);
  assert.ok(o.desktop.why);
});

test('only engines whose commands Kriya checks first: a Codex or an Antigravity that was not tried is refused though the page asks, and a saved one waits', async () => {
  (engines[1] as any).version = '0.166.0';
  assert.equal((await options()).engines[1].ready, process.platform === 'linux', 'the Codex that was tried');
  (engines[1] as any).version = '0.167.0';
  const WHY: Record<string, string> = { 'codex/': `Codex can’t be used for Companion yet: its protection was ${process.platform === 'linux' ? 'tested with version 0.166.0, and here is 0.167.0' : 'not tested on this kind of computer'}.`, 'agy/': 'Kriya does not know yet which Antigravity version is here. Try again in a moment.' };
  for (const m of ['codex/', 'agy/']) {
    const r = await call('start', { model: m, effort: 'low' });
    assert.deepEqual([r.status, r.code, r.error], [409, 'model_gone', WHY[m]], m);
  }
  assert.equal(rec(), undefined);
  // Saved while such an engine was still offered: nothing runs on it, and nothing starts by itself.
  await begin();
  await say('a job');
  await running(1);
  await call('stop');
  store.update(() => (rec().harness = 'codex'));
  companion._test.saved().choice = { model: 'codex/', label: 'Codex', effort: 'low' };
  const o = await options();
  assert.deepEqual([o.last.available, o.last.why], [false, WHY['codex/']]);
  // The start screen names them, with the reason; only the others can be chosen.
  assert.deepEqual(o.engines.map((e: any) => [e.id, e.ready, e.why]), [['claude', true, undefined], ['codex', false, WHY['codex/']], ['agy', false, WHY['agy/']], ['local', true, undefined]]);
  assert.equal(companion.state().phase, 'notready');
  assert.deepEqual([(await say('go')).code, (await call('carry-on')).code, turns.length], ['model_gone', 'model_gone', 1]);
  await begin();
  await say('go');
  await running(2);
  turns[1]!.end('Done.');
});

test('another model goes on in the same conversation; another engine starts a new one with a recap', async () => {
  await begin();
  await say('Make a budget');
  await running(1);
  turns[0]!.end('Done, it is there.');
  await until(() => companion.state().phase === 'idle');
  await call('start', { model: 'claude/', effort: 'high' });
  assert.equal(resets, 0);
  const r = await call('start', { model: 'local/', effort: 'low' });
  assert.deepEqual([resets, r.state.fresh, r.sessionId], [1, true, rec().id]);
  await say('add the rent');
  await running(2);
  assert.match(turns[1]!.prompt, /You take over[\s\S]*Make a budget[\s\S]*it is there[\s\S]*add the rent/);
  assert.equal(companion.state().fresh, false);
  turns[1]!.end('Done.');
});

// ---------------------------------------------------------------- approvals

test('only the one Companion worker may ask, by the server’s record; it can never answer', async () => {
  await begin();
  await say('Mail it');
  await running(1);
  const other = (id: string, o: object = {}) => (store.state.workers.push({ ...rec(), id, name: 'Companion', companion: undefined, ...o } as any), { session: `w-${id}`, role: 'worker' as const, workerId: id });
  const a = { title: 'Send?', action: 'mail.send', target: 'Mail' };
  for (const c of [other('w1'), other('w2', { untrusted: true }), other('w3', { companion: true }), other('w4', { companion: true, untrusted: true })]) {
    for (const via of ['mcp', 'rest'] as const) await assert.rejects(callVerb('request_approval', a, c, via), /isn't available|isn’t available/, `${c.workerId} ${via}`);
    assert.ok(!verbsFor('worker', c).some(([n]) => n === 'request_approval'), c.workerId);
  }
  const mine = verbsFor('worker', caller()).map(([n]) => n);
  assert.ok(mine.includes('request_approval'));
  for (const n of ['finish', 'ask_master', 'decide_approval_by_voice', 'get_approval', 'files_delete', 'spawn_worker', 'automation_approval']) {
    assert.ok(!mine.includes(n), n);
    await assert.rejects(callVerb(n, {}, caller(), 'mcp'), n);
  }
});

test('asking: one action and target, one question at a time; it is the assistant’s own store, card and log', async () => {
  await begin();
  await assert.rejects(ask(), /No request is running/);
  await say('Mail it to Asha');
  await running(1);
  for (const o of [{ action: undefined }, { target: undefined }, { action: 'send' }, { target: ' ' }, { item_id: 'c1' }]) await assert.rejects(ask(o), Error, JSON.stringify(o));
  const r = await ask();
  await assert.rejects(ask({ title: 'Another?' }), /open already/);
  const a = store.state.approvals.find((x) => x.id === r.approval_id)!;
  assert.deepEqual([a.status, a.outward], ['pending', { action: 'mail.send', target: 'Mail', recipients: ['asha@example.com'] }]);
  assert.ok(store.chatMessages(5).some((m) => (m.meta?.approval as any)?.id === a.id));
  const s = companion.state();
  assert.equal(s.phase, 'asking');
  assert.deepEqual(s.ask, { id: a.id, question: 'Send the mail to Asha?', detail: 'Subject: Budget', action: 'mail.send', target: 'Mail', recipients: ['asha@example.com'], voiceAllowed: true, warnings: a.warnings });
  assert.match(a.warnings!.join(), /New recipient: asha@example.com/);
  turns[0]!.end('I have asked you.');
  await until(() => companion.state().phase === 'asking' && !companion._test.saved().current);
  await wait(30);
  assert.equal(turns.length, 1, 'asking ends the turn');
  assert.equal((await call('answer', { id: a.id, yes: true, via: 'click' })).done, true);
  await running(2);
  assert.match(turns[1]!.prompt, new RegExp(`APPROVED “Send the mail to Asha\\?”[\\s\\S]*${a.id}[\\s\\S]*Mail it to Asha`));
  assert.equal(store.state.inbox.length, 0, 'the assistant is not told');
  // The tool-side check is the assistant's: exactly this action, target and recipients.
  const out = (o: object = {}) => guard.outwardCheck(caller().session, { approval_id: a.id, action: 'mail.send', target: 'Mail', recipients: ['asha@example.com'], ...o });
  assert.throws(() => out({ action: 'mail.delete' }), /approved for mail.send/);
  assert.throws(() => out({ target: 'Chat' }), /approved for Mail/);
  assert.throws(() => out({ recipients: ['asha@example.com', 'ravi@example.com'] }), /does not name ravi/);
  assert.equal(out().ok, true);
  assert.equal(guard.auditLog(1)[0]!.approvalId, a.id);
  turns[1]!.end('Sent.');
});

test('voice: "approve" and "yes, send it" for sending; refused by the server for deleting, paying and kinds it doesn’t know', async () => {
  await begin();
  const open = async (o: object) => {
    const n = turns.length;
    await say(`job ${n}`);
    await running(n + 1);
    const id = (await ask(o)).approval_id;
    turns[n]!.end('Asked.');
    await until(() => !companion._test.saved().current);
    return id as string;
  };
  for (const said of ['Approve', 'Yes, send it.']) {
    const id = await open({});
    for (const bad of [undefined, 'yes', 'yes, send it to Ravi', 'don’t approve']) assert.equal((await call('answer', { id, yes: true, via: 'voice', said: bad })).code, 'not_a_yes', String(bad));
    assert.equal(canvas.getApproval(id).status, 'pending');
    assert.equal((await call('answer', { id, yes: true, via: 'voice', said })).done, true);
    assert.deepEqual([canvas.getApproval(id).status, canvas.getApproval(id).via], ['approved', 'companion']);
    await until(() => turns.at(-1)!.over === false);
    turns.at(-1)!.end('Sent.');
    await until(() => companion.state().phase === 'idle');
  }
  for (const action of ['files.delete', 'desktop.delete', 'desktop.pay', 'desktop.install', 'social.publish', 'made.up']) {
    const id = await open({ title: 'Go on?', action, recipients: [] });
    assert.equal(companion.state().ask!.voiceAllowed, false, action);
    assert.equal((await call('answer', { id, yes: true, via: 'voice', said: 'approve', voiceAllowed: true })).code, 'click_needed', action);
    // Nor through the main panel's voice, nor by the assistant from a spoken chat message.
    for (const via of ['voice', 'chat', 'voice-chat'] as const) assert.throws(() => canvas.decide(id, 'approve', null, true, via), /needs a click/, `${action} ${via}`);
    assert.equal(canvas.getApproval(id).status, 'pending');
    assert.equal((await call('answer', { id, yes: false, via: 'voice' })).done, true, 'a spoken no is always taken');
    await until(() => turns.at(-1)!.over === false);
    assert.match(turns.at(-1)!.prompt, /said NO/);
    turns.at(-1)!.end('Left it.');
    await until(() => companion.state().phase === 'idle');
  }
  // The assistant's own approvals are as they were: by voice, whatever they are for.
  const id = canvas.requestApproval({ title: 'Delete it', outward: { action: 'files.delete', target: 'x' } }).approval_id;
  assert.equal(canvas.decide(id, 'approve', null, true, 'voice').status, 'approved');
  assert.equal(store.state.inbox.length, 1);
});

test('a spoken yes for sending counts only in Companion’s own window: the main panel’s looser words don’t; its click does', async () => {
  await begin();
  await say('Mail it');
  await running(1);
  const id = (await ask()).approval_id;
  for (const via of ['voice', 'chat', 'voice-chat', undefined] as const) assert.throws(() => canvas.decide(id, 'approve', null, true, via), /needs a click/, String(via));
  assert.equal(canvas.getApproval(id).status, 'pending');
  assert.equal(canvas.decide(id, 'approve', null).status, 'approved');
});

// ---------------------------------------------------------------- deleting through the shell

const check = (command: string, cwd = '/home/x', c: any = caller()) => callVerb('companion_command_check', { command, cwd }, c, 'rest') as Promise<any>;

test('a delete command: held until the user clicks, by voice never; then exactly that one runs, once', async () => {
  await begin();
  await say('Delete the old budget');
  await running(1);
  assert.equal((await check('ls')).ok, true);
  assert.equal((await check('rm -rf tmp', rec().folder)).ok, true, 'its own folder');
  assert.equal(companion.state().ask, null);
  const cmd = 'rm /home/x/old.xlsx';
  await assert.rejects(check(cmd), /needs the user's click/);
  const q = companion.state().ask!;
  assert.deepEqual([q.question, q.action, q.voiceAllowed], ['Delete old.xlsx?', 'files.delete', false]);
  assert.match(q.detail, /\/home\/x\/old\.xlsx\nCommand: rm \/home\/x\/old\.xlsx\n\(in \/home\/x\)/);
  await assert.rejects(check(cmd), /open already/, 'still not');
  turns[0]!.end('I have asked you.');
  await until(() => !companion._test.saved().current);
  assert.equal((await call('answer', { id: q.id, yes: true, via: 'voice', said: 'approve' })).code, 'click_needed');
  assert.equal((await call('answer', { id: q.id, yes: true, via: 'click' })).done, true);
  await running(2);
  await assert.rejects(check('rm /home/x/new.xlsx'), /needs the user's click/, 'another file');
  canvas.cancelApprovals([companion.state().ask!.id]);
  for (const other of ['rm /home/x/old.xlsx /home/x/new.xlsx', 'rm -rf /home/x/old.xlsx /home/x', 'rm /home/x/old.xlsx; rm /home/x/new.xlsx', 'rm  /home/x/old.xlsx']) {
    await assert.rejects(check(other), /needs the user's click/, `changed after the click: ${other}`);
    canvas.cancelApprovals([companion.state().ask!.id]);
  }
  await assert.rejects(check(cmd, '/home/y'), /needs the user's click/, 'the same words elsewhere');
  canvas.cancelApprovals([companion.state().ask!.id]);
  assert.equal((await check(cmd)).ok, true);
  await assert.rejects(check(cmd), /needs the user's click/, 'once');
  await call('stop');
  await assert.rejects(check(cmd), /No request is running/, 'after Stop nothing is asked, and nothing deleted');
});

test('Stop, close and restart cancel a delete question: the command stays refused, a late click too', async () => {
  await begin();
  for (const [name, end] of [['stop', () => call('stop')], ['close', () => call('close', { work: 'stop' })], ['close, finish', () => call('close', { work: 'finish' })], ['restart', restart]] as [string, () => Promise<unknown>][]) {
    const n = turns.length;
    await say(`tidy ${n}`);
    await running(n + 1);
    await assert.rejects(check('rm /home/x/a'), /click/);
    const id = companion.state().ask!.id;
    turns[n]!.end('Asked.');
    await until(() => !companion._test.saved().current);
    await end();
    assert.equal(canvas.getApproval(id).status, 'cancelled', name);
    assert.equal((await call('answer', { id, yes: true, via: 'click' })).code, 'stale', name);
    await assert.rejects(check('rm /home/x/a'), /No request is running/, name);
    assert.ok(companion.state().waiting.some((w) => w.text === `tidy ${n}` && w.held), name);
    for (const w of companion.state().waiting) await call('remove', { id: w.id });
  }
});

test('a no holds; an approval the worker asked for itself covers that one path; nobody else has this check', async () => {
  await begin();
  await say('Tidy up');
  await running(1);
  await assert.rejects(check('rm /home/x/a'), /click/);
  turns[0]!.end('Asked.');
  await until(() => !companion._test.saved().current);
  await call('answer', { id: companion.state().ask!.id, yes: false, via: 'click' });
  await running(2);
  await assert.rejects(check('rm /home/x/a'), /click/);
  canvas.cancelApprovals([companion.state().ask!.id]);
  const id = (await ask({ title: 'Delete b?', action: 'files.delete', target: '/home/x/b', recipients: [] })).approval_id;
  canvas.decide(id, 'approve', null);
  await assert.rejects(check('rm /home/x/b /home/x/c'), /click/);
  canvas.cancelApprovals([companion.state().ask!.id]);
  assert.equal((await check('rm -f b')).ok, true);
  await assert.rejects(check(`rm /home/x/${'a'.repeat(2100)}`), /too long/);
  store.state.workers.push({ ...rec(), id: 'w9', companion: undefined } as any);
  await assert.rejects(check('ls', '/', { session: 'w-w9', role: 'worker', workerId: 'w9' }), /only for Companion/);
});

test('an approval counts only for the question that is showing', async () => {
  await begin();
  await say('one');
  await running(1);
  const first = (await ask()).approval_id;
  turns[0]!.end('Asked.');
  await until(() => !companion._test.saved().current);
  // Answered in the main panel (canvas.decide, as http.ts does): it leaves the window, and the worker goes on.
  canvas.decide(first, 'approve', null);
  assert.equal(companion.state().ask, null);
  await running(2);
  const second = (await ask({ title: 'Delete the old one?', action: 'files.delete', target: '/a/old', recipients: [] })).approval_id;
  for (const via of ['click', 'voice']) assert.equal((await call('answer', { id: first, yes: true, via, said: 'approve' })).code, 'stale');
  assert.equal(canvas.getApproval(second).status, 'pending');
  // One the assistant asked for is not Companion's to answer.
  const other = canvas.requestApproval({ title: 'x' }).approval_id;
  assert.equal((await call('answer', { id: other, yes: true, via: 'click' })).code, 'stale');
});

test('Stop, close and a new session cancel the open question: it was not approved', async () => {
  await begin();
  const ends: [string, () => Promise<unknown>][] = [
    ['stop', () => call('stop')],
    ['close, finish', () => call('close', { work: 'finish' })],
    ['close, stop', () => call('close', { work: 'stop' })],
    ['another engine', () => call('start', { model: 'local/', effort: 'low' })],
  ];
  for (const [name, end] of ends) {
    const n = turns.length;
    await say(`mail ${n}`, 'voice');
    await running(n + 1);
    const id = (await ask()).approval_id;
    turns[n]!.end('Asked.');
    await until(() => !companion._test.saved().current);
    await end();
    assert.equal(canvas.getApproval(id).status, 'cancelled', name);
    assert.equal(companion.state().ask, null, name);
    assert.equal((await call('answer', { id, yes: true, via: 'click' })).code, 'stale', name);
    assert.throws(() => guard.outwardCheck(caller().session, { approval_id: id, action: 'mail.send', target: 'Mail' }), /not approved/, name);
    assert.ok(companion.state().waiting.some((w) => w.text === `mail ${n}` && w.held), name);
    for (const w of companion.state().waiting) await call('remove', { id: w.id });
  }
  await say('and now?');
  await running(turns.length + 1).catch(() => {});
  assert.match(turns.at(-1)!.prompt, /was cancelled, not approved/);
});

// ---------------------------------------------------------------- several at once

test('three desktop steps sent at once run one after the other, in order', async () => {
  await begin();
  await say('type');
  await running(1);
  await step('read');
  const r = await Promise.all(['a', 'b', 'c'].map((k) => step('key', { keys: `ctrl+${k}` })));
  assert.deepEqual(r.map((x) => x.ok), [true, true, true]);
  const pressed = fakeDesk().calls.map((c: any) => c.argv.join(' ')).filter((c: string) => /press/.test(c)).map((c: string) => c.match(/press \S*?([abc])(?= |$)/)![1]);
  assert.deepEqual(pressed, ['a', 'b', 'c']);
});

test('only verbs that change nothing are offered as read-only (Claude Code runs those at the same time)', async () => {
  const { VERBS } = await import('../server/verbs.ts');
  assert.deepEqual(Object.entries(VERBS).filter(([, v]) => (v as any).readOnly).map(([n]) => n).sort(), ['app_look', 'my_inbox', 'playbook_find', 'playbook_get', 'skill_list', 'task_get', 'task_list']);
  assert.doesNotMatch(fs.readFileSync(path.resolve(import.meta.dirname, '../tools/desktop/mcp.mjs'), 'utf8'), /readOnlyHint/, 'steps on the screen stay one by one');
});

test('“Start by itself next time”: kept with the choice, changed with or without a start; a choice from before counts as yes', async () => {
  assert.equal((await call('auto', { auto: 'yes' })).status, 400);
  await begin();
  assert.equal((await options()).last.auto, true);
  await call('auto', { auto: false });
  assert.equal((await options()).last.auto, false);
  await begin();
  assert.equal((await options()).last.auto, false, 'a start that says nothing about it leaves it');
  await call('start', { model: 'claude/sonnet', effort: 'medium', auto: true });
  assert.equal((await options()).last.auto, true);
});

test('Antigravity on a version whose protection was tried: offered; its next line is not', { skip: process.platform !== 'linux' }, async () => {
  const agy = (version: string) => ({ ...engine('agy', [model('g', 'G')]), version });
  engines = [engines[0]!, agy('1.6.4')] as any;
  assert.deepEqual([(await options()).engines[1].ready, (await call('start', { model: 'agy/g', effort: 'medium' })).status, rec().harness], [true, 200, 'agy']);
  engines = [engines[0]!, agy('1.7.0')] as any;
  const o = await options();
  assert.deepEqual([o.engines[1].ready, o.last.available, o.last.why], [false, false, 'Kriya has not tested Antigravity 1.7.0 yet.']);
  assert.equal((await say('go')).code, 'model_gone', 'a session from before does not go on either');
});
