import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// MC1, the Meeting Coach's Kriya side (server/coach.ts, coachworker.ts, coachpacks.ts) in-process, with a FAKE worker
// engine (deterministic JSON): pairing (good, wrong, expired, reused, rate limit), the token's storage, the WebSocket's
// auth (header, first message, wrong), the whole session flow (start → pushes → nudges → stop → note), the JSON
// validation (retry once, then one plain "reflect" item), empty pushes and pings cost no turn, pause/resume, the
// auto-stop, one session per device, revoke closes the WebSocket, context packs (MD, TXT, PDF, caps).

const HOME = tmpDir('coach-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_COACH_AUTH_MS = '300';
process.env.KRIYA_MODE = 'one'; // MC2: the coach_pack_* verbs are Kriya One's
const OWN = path.join(HOME, '.one');
fs.mkdirSync(OWN, { recursive: true });
const io = {
  read: <T>(n: string): T | null => {
    try {
      return JSON.parse(fs.readFileSync(path.join(OWN, n), 'utf8')) as T;
    } catch {
      return null;
    }
  },
  write: (n: string, d: unknown) => fs.writeFileSync(path.join(OWN, n), JSON.stringify(d)),
  dir: () => OWN,
};
const { store } = await import('../server/store.ts');
store.load();
const coach = await import('../server/coach.ts');
const cw = await import('../server/coachworker.ts');
const packs = await import('../server/coachpacks.ts');
const { callVerb, VERBS, verbsFor } = await import('../server/verbs.ts');
const canvas = await import('../server/canvas.ts');

// ---- the fake engine: answers from a script, records every prompt ----
type Fake = { brief: string; prompts: string[]; stopped: boolean; name: string; model: string; effort: string };
const engines: Fake[] = [];
let script: (prompt: string, n: number) => string | Promise<string> = () => JSON.stringify({ items: [{ kind: 'ask', text: 'What would be different if this worked?', technique: 'Exception questions', why: 'Finds what already works', priority: 1 }] });
const setScript = (f: typeof script) => void (script = f);
const defaultScript = script;
coach.setEngineFactory((s) => {
  const f: Fake = { brief: '', prompts: [], stopped: false, name: s.sessionName, model: s.model, effort: s.effort };
  engines.push(f);
  return {
    start: async (b) => void (f.brief = b),
    turn: async (p) => (f.prompts.push(p), script(p, f.prompts.length)),
    stop: async () => void (f.stopped = true),
  };
});
coach.init(io, { displayName: () => 'Kriya One · Test', claudeSignedIn: () => true, localModels: () => [] });

let srv: http.Server;
let BASE = '';
const json = (res: http.ServerResponse, s: number, b: unknown) => void res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
const readBody = async (req: http.IncomingMessage) => {
  const c: Buffer[] = [];
  for await (const x of req) c.push(x as Buffer);
  return Buffer.concat(c);
};
const readJson = async (req: http.IncomingMessage) => {
  const b = (await readBody(req)).toString();
  return b ? JSON.parse(b) : {};
};
before(async () => {
  srv = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    if (await coach.publicRoute(req, res, url, json, readJson)) return;
    if (await coach.settingsRoute(req, res, url.pathname, req.method!, { json, readJson, readBody })) return;
    res.writeHead(404).end();
  });
  srv.on('upgrade', (req, socket, head) => coach.upgrade(req, socket, head) || socket.destroy());
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await coach._reset();
  setScript(defaultScript);
  delete process.env.KRIYA_COACH_IDLE_MS;
  delete process.env.KRIYA_COACH_CODE_MS;
});
after(() => srv.close());

let ipN = 0;
/** Each test pairs from its own address (the rate limit is per address). */
const pairReq = (b: unknown, ip = `10.0.0.${++ipN}`) => fetch(`${BASE}/api/coach/pair`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(b) });
async function paired(name = 'Test MacBook') {
  const { code } = coach.newCode();
  const r = await pairReq({ code, device: name });
  assert.equal(r.status, 200);
  return (await r.json()) as { deviceId: string; token: string; name: string };
}

/** A WebSocket client that keeps every message and waits for the next one of a type. */
function client(token: string | null, o: { header?: boolean } = { header: true }) {
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/coach/ws`, token && o.header ? ({ headers: { authorization: `Bearer ${token}` } } as any) : undefined);
  const got: any[] = [];
  const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  let closed: { code: number; reason: string } | null = null;
  const closeWaiters: ((c: { code: number; reason: string }) => void)[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    got.push(m);
    for (const w of [...waiters]) if (w.pred(m)) waiters.splice(waiters.indexOf(w), 1), w.resolve(m);
  };
  ws.onclose = (e) => ((closed = { code: e.code, reason: e.reason }), closeWaiters.splice(0).forEach((f) => f(closed!)));
  const open = new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws error')))));
  return {
    ws,
    got,
    open,
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    next: (type: string, extra: (m: any) => boolean = () => true, ms = 5000) =>
      new Promise<any>((resolve, reject) => {
        const seen = got.find((m) => m.type === type && extra(m) && !m.__taken);
        if (seen) return (seen.__taken = true), resolve(seen);
        const t = setTimeout(() => reject(new Error(`no ${type} within ${ms} ms; got ${JSON.stringify(got)}`)), ms);
        waiters.push({ pred: (m) => m.type === type && extra(m), resolve: (m) => (clearTimeout(t), (m.__taken = true), resolve(m)) });
      }),
    closed: () => (closed ? Promise.resolve(closed) : new Promise<{ code: number; reason: string }>((r) => closeWaiters.push(r))),
    close: () => ws.close(),
  };
}
const START = (id: string, extra: Record<string, unknown> = {}) => ({ type: 'session.start', sessionId: id, title: 'Practice', model: 'sonnet', effort: 'low', intervalSec: 120, packId: null, ...extra });
const PUSH = (id: string, seq: number, lines: { t: number; speaker: string; text: string }[]) => ({ type: 'transcript.push', sessionId: id, seq, fromSec: (seq - 1) * 120, toSec: seq * 120, lines });
const L = (t: number, speaker: string, text: string) => ({ t, speaker, text });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- pairing

test('pairing: a good code gives a device token, stored hashed only; the instance name comes back', async () => {
  const { code, expiresAt } = coach.newCode();
  assert.match(code, /^\d{6}$/);
  assert.ok(Date.parse(expiresAt) - Date.now() > 9 * 60_000 && Date.parse(expiresAt) - Date.now() <= 10 * 60_000, 'valid 10 minutes');
  const r = await pairReq({ code, device: "Mangala's MacBook" });
  assert.equal(r.status, 200);
  const b = (await r.json()) as any;
  assert.match(b.deviceId, /^m[a-f0-9]{10}$/);
  assert.match(b.token, /^upac_[\w-]{43}$/);
  assert.equal(b.name, 'Kriya One · Test');
  const stored = fs.readFileSync(path.join(OWN, 'coach.json'), 'utf8');
  assert.ok(!stored.includes(b.token), 'the token itself is never stored');
  assert.ok(!stored.includes(b.token.slice(5, 30)));
  assert.match(stored, /"hash":"sha256:[0-9a-f]{64}"/);
  assert.equal(coach.deviceFor(b.token)?.name, "Mangala's MacBook");
  assert.equal(coach.view().devices.find((d) => d.id === b.deviceId)?.name, "Mangala's MacBook");
});

test('pairing: a wrong code is 400, a reused one 410, an expired one 410, each with a plain message', async () => {
  const { code } = coach.newCode();
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  let r = await pairReq({ code: wrong, device: 'Mac' });
  assert.equal(r.status, 400);
  assert.match(((await r.json()) as any).error, /not right/);
  r = await pairReq({ code: 'abc', device: 'Mac' });
  assert.equal(r.status, 400);
  r = await pairReq({ code, device: 'Mac' });
  assert.equal(r.status, 200);
  r = await pairReq({ code, device: 'Mac again' });
  assert.equal(r.status, 410, 'single use');
  assert.match(((await r.json()) as any).error, /used already/);
  process.env.KRIYA_COACH_CODE_MS = '50';
  const old = coach.newCode();
  await sleep(80);
  r = await pairReq({ code: old.code, device: 'Mac late' });
  assert.equal(r.status, 410);
  assert.match(((await r.json()) as any).error, /expired/);
  assert.equal(coach.currentCode(), null);
});

test('pairing: 5 tries per 10 minutes per address, then 429 (even with the right code); another address is not blocked', async () => {
  const { code } = coach.newCode();
  const ip = '10.9.9.9';
  for (let i = 0; i < 5; i++) assert.equal((await pairReq({ code: '000000' === code ? '000001' : '000000', device: 'x' }, ip)).status, 400);
  const r = await pairReq({ code, device: 'x' }, ip);
  assert.equal(r.status, 429);
  assert.match(((await r.json()) as any).error, /Too many/);
  assert.equal((await pairReq({ code, device: 'x' }, '10.9.9.10')).status, 200, 'the code still works from elsewhere');
  // And the limit forgets after the window (the clock moved on).
  assert.throws(() => coach.pair({ code: '123456' }, ip, Date.now()), (e: any) => e.status === 429);
  assert.throws(() => coach.pair({ code: '123456' }, ip, Date.now() + 11 * 60_000), (e: any) => e.status === 400 || e.status === 410);
});

test('the pairing route: POST only; other /api/coach/ paths are 404 or 426', async () => {
  assert.equal((await fetch(`${BASE}/api/coach/pair`)).status, 405);
  assert.equal((await fetch(`${BASE}/api/coach/ws`)).status, 426);
  assert.equal((await fetch(`${BASE}/api/coach/anything`)).status, 404);
  assert.equal((await fetch(`${BASE}/api/coach/packs`)).status, 401, 'the pack list wants the device token');
});

// ---------------------------------------------------------------- the WebSocket's auth

test('WS auth: the Bearer header; the first message {type:auth}; a wrong token or no auth is refused', async () => {
  const d = await paired();
  const a = client(d.token);
  await a.open;
  a.send({ type: 'ping' });
  await a.next('pong');
  a.close();

  const b = client(null);
  await b.open;
  b.send({ type: 'auth', token: d.token });
  assert.equal((await b.next('auth.ok')).deviceId, d.deviceId);
  b.send({ type: 'ping' });
  await b.next('pong');
  b.close();

  // A wrong token in the header: the upgrade itself is refused (401).
  const c = client('upac_' + 'x'.repeat(43));
  await assert.rejects(c.open);

  // A wrong first-message token, or another message first: an error, then closed 4401.
  const e = client(null);
  await e.open;
  e.send({ type: 'auth', token: 'upad_' + 'x'.repeat(43) });
  await e.next('error');
  assert.equal((await e.closed()).code, 4401);
  const f = client(null);
  await f.open;
  f.send(START('00000000-0000-4000-8000-00000000000f'));
  assert.match((await f.next('error')).message, /authenticate first/);
  assert.equal((await f.closed()).code, 4401);
  // Nothing at all: closed after KRIYA_COACH_AUTH_MS.
  const g = client(null);
  await g.open;
  assert.equal((await g.closed()).code, 4401);
});

// ---------------------------------------------------------------- the session

test('the full session flow with a fake worker: one engine for the whole session, nudges per push, a note at the end, stored', async () => {
  const d = await paired('Flow Mac');
  setScript((p) => (p.startsWith('The session has ended') ? 'Session note (draft): [Client] spoke about sleep and work stress.' : JSON.stringify({ items: [{ kind: 'ask', text: 'What would a good night look like for [Client]?', technique: 'Scaling questions', why: 'Makes the goal concrete', priority: 1 }, { kind: 'reflect', text: 'Reflect the tiredness you heard.' }] })));
  const c = client(d.token);
  await c.open;
  const id = '11111111-1111-4111-8111-111111111111';
  c.send(START(id, { model: 'haiku', effort: 'medium' }));
  const ready = await c.next('session.ready');
  assert.equal(ready.sessionId, id);
  assert.match(ready.workerId, /^w/);
  const eng = engines.at(-1)!;
  assert.equal(eng.name, `w-${ready.workerId}`, 'the session is the Workers list worker');
  assert.deepEqual([eng.model, eng.effort], ['haiku', 'medium']);
  // MC2: generic, any meeting; no therapy wording unless a pack says so.
  assert.match(eng.brief, /any kind of meeting/);
  assert.doesNotMatch(eng.brief.replace('a therapy session', ''), /therap|clinical|counsell/i);
  assert.match(eng.brief, /Never invent facts about anyone/);
  assert.match(eng.brief, /\[Client\]/);
  assert.match(eng.brief, /Reply ONLY with this JSON/);
  // In the Workers list, labelled Meeting Coach.
  const w = store.state.workers.find((x) => x.id === ready.workerId)!;
  assert.equal(w.name, 'Meeting Coach · Practice');
  assert.equal(w.coach, true);

  for (const seq of [1, 2, 3]) {
    c.send(PUSH(id, seq, [L(seq * 10, 'them', `[Client] says line ${seq}`), L(seq * 10 + 5, 'me', `therapist line ${seq}`)]));
    await c.next('status', (m) => m.state === 'thinking');
    const n = await c.next('nudges', (m) => m.seq === seq);
    assert.equal(n.sessionId, id);
    assert.equal(n.items.length, 2);
    assert.deepEqual(n.items[0], { kind: 'ask', text: 'What would a good night look like for [Client]?', technique: 'Scaling questions', why: 'Makes the goal concrete', priority: 1 });
    assert.equal(n.items[1].priority, 2, 'a missing priority is 2');
  }
  assert.equal(engines.at(-1), eng, 'one engine for every push (the same session kept alive)');
  assert.equal(eng.prompts.length, 3);
  assert.match(eng.prompts[1]!, /Transcript push 2 \(02:00–04:00\)/);
  assert.match(eng.prompts[1]!, /\[00:20\] Them: \[Client\] says line 2/);
  assert.match(eng.prompts[1]!, /\[00:25\] Me: therapist line 2/);
  assert.doesNotMatch(eng.prompts[1]!, /Therapist:|Client side:/);
  assert.ok(!eng.prompts[1]!.includes('line 1'), 'only the new lines: the session keeps the history');

  c.send({ type: 'session.stop', sessionId: id });
  const note = await c.next('note.draft');
  assert.match(note.text, /\[Client\] spoke about sleep/);
  await c.next('status', (m) => m.state === 'stopped');
  assert.equal(eng.stopped, true);
  assert.equal(store.state.workers.find((x) => x.id === ready.workerId)!.status, 'done');
  // Kept: the de-identified transcript, the nudges, the note. Nothing else (no audio field anywhere).
  const rec = JSON.parse(fs.readFileSync(path.join(OWN, 'coach', 'sessions', `${id}.json`), 'utf8'));
  assert.equal(rec.pushes.length, 3);
  assert.equal(rec.pushes[2].lines[0].text, '[Client] says line 3');
  assert.equal(rec.pushes[2].nudges.length, 2);
  assert.match(rec.note, /sleep/);
  assert.equal(rec.endedBy, 'mac');
  assert.ok(!/audio/i.test(JSON.stringify(rec)));
  // The panel's view of it.
  const v = (await (await fetch(`${BASE}/api/one/coach`)).json()) as any;
  const s = v.sessions.find((x: any) => x.id === id);
  assert.deepEqual([s.pushes, s.nudges, s.note, s.state], [3, 6, true, 'stopped']);
  // The same sessionId can't be started again.
  const c2 = client(d.token);
  await c2.open;
  c2.send(START(id));
  assert.match((await c2.next('error')).message, /has ended/);
  c2.close();
  c.close();
});

test('founder rule: 5 empty pushes (no lines, or only whitespace) and pings cost 0 worker turns; each push is acknowledged', async () => {
  const d = await paired();
  const c = client(d.token);
  await c.open;
  const id = '22222222-2222-4222-8222-222222222222';
  c.send(START(id));
  await c.next('session.ready');
  const before = coach.stats.turns;
  const eng = engines.at(-1)!;
  const empties = [[], [L(1, 'them', '   ')], [L(2, 'me', '')], [], [L(3, 'them', '\n\t ')]];
  for (const [i, lines] of empties.entries()) {
    c.send(PUSH(id, i + 1, lines));
    const ack = await c.next('nudges', (m) => m.seq === i + 1);
    assert.deepEqual(ack.items, []);
  }
  for (let i = 0; i < 5; i++) c.send({ type: 'ping' });
  for (let i = 0; i < 5; i++) await c.next('pong');
  await sleep(100);
  assert.equal(coach.stats.turns - before, 0, '0 worker turns');
  assert.equal(eng.prompts.length, 0);
  assert.ok(!c.got.some((m) => m.type === 'status' && m.state === 'thinking'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(OWN, 'coach', 'sessions', `${id}.json`), 'utf8')).pushes.length, 0, 'nothing stored for an empty push');
  c.close();
});

test('a repeated (sessionId, seq) is acknowledged (push.ack duplicate) and ignored: no second turn; a reconnect resumes the same worker', async () => {
  const d = await paired();
  const c = client(d.token);
  await c.open;
  const id = '12121212-1212-4121-8121-121212121212';
  c.send(START(id));
  const ready = await c.next('session.ready');
  const eng = engines.at(-1)!;
  c.send(PUSH(id, 1, [L(1, 'them', 'first')]));
  assert.deepEqual((await c.next('push.ack', (m) => m.seq === 1)), { type: 'push.ack', sessionId: id, seq: 1, __taken: true });
  await c.next('nudges', (m) => m.seq === 1);
  c.send(PUSH(id, 1, [L(1, 'them', 'first')]));
  assert.equal((await c.next('push.ack', (m) => m.seq === 1)).duplicate, true);
  // The Mac reconnects and re-announces the session: the same worker, and seq 1 is still known.
  c.close();
  const c2 = client(d.token);
  await c2.open;
  c2.send(START(id));
  assert.equal((await c2.next('session.ready')).workerId, ready.workerId);
  c2.send(PUSH(id, 1, [L(1, 'them', 'first')]));
  assert.equal((await c2.next('push.ack', (m) => m.seq === 1)).duplicate, true);
  c2.send(PUSH(id, 2, [L(130, 'me', 'second')]));
  await c2.next('nudges', (m) => m.seq === 2);
  await sleep(50);
  assert.equal(eng.prompts.length, 2, 'two distinct seqs, two turns');
  assert.equal(engines.at(-1), eng, 'no new engine on the reconnect');
  c2.close();
});

test('pause: no turns at all while paused (lines are held), resume, and the held lines go with the next push', async () => {
  const d = await paired();
  const c = client(d.token);
  await c.open;
  const id = '33333333-3333-4333-8333-333333333333';
  c.send(START(id));
  await c.next('session.ready');
  const eng = engines.at(-1)!;
  c.send({ type: 'session.pause', sessionId: id });
  await c.next('status', (m) => m.state === 'paused');
  c.send(PUSH(id, 1, [L(5, 'them', 'said while paused')]));
  await c.next('status', (m) => m.state === 'paused');
  await sleep(100);
  assert.equal(eng.prompts.length, 0, 'no turn while paused');
  c.send({ type: 'session.resume', sessionId: id });
  await c.next('status', (m) => m.state === 'idle');
  await sleep(100);
  assert.equal(eng.prompts.length, 0, 'resuming alone costs no turn');
  c.send(PUSH(id, 2, [L(130, 'me', 'after the pause')]));
  await c.next('nudges', (m) => m.seq === 2);
  assert.equal(eng.prompts.length, 1);
  assert.match(eng.prompts[0]!, /said while paused[\s\S]*after the pause/);
  assert.match(eng.prompts[0]!, /came while the session was paused/);
  c.close();
});

test('JSON validation: an invalid reply is retried once; invalid twice → one plain "reflect" item; limits enforced', async () => {
  const d = await paired();
  const c = client(d.token);
  await c.open;
  const id = '44444444-4444-4444-8444-444444444444';
  c.send(START(id));
  await c.next('session.ready');
  const eng = engines.at(-1)!;
  // 1: prose first, then valid JSON on the retry.
  setScript((p, n) => (n === 1 ? 'Sure! Here are my thoughts.' : '```json\n{"items":[{"kind":"technique","text":"Try a scaling question now.","technique":"Scaling questions","priority":2}]}\n```'));
  c.send(PUSH(id, 1, [L(1, 'them', 'hello')]));
  let n = await c.next('nudges', (m) => m.seq === 1);
  assert.deepEqual(n.items, [{ kind: 'technique', text: 'Try a scaling question now.', technique: 'Scaling questions', priority: 2 }]);
  assert.equal(eng.prompts.length, 2);
  assert.equal(eng.prompts[1], cw.RETRY_PROMPT);
  // 2: never JSON: one reflect item made of the reply's words.
  setScript(() => 'Notice the long silence after the question about work and gently name it before moving on to anything else in the session today please');
  c.send(PUSH(id, 2, [L(2, 'them', 'hmm')]));
  n = await c.next('nudges', (m) => m.seq === 2);
  assert.equal(n.items.length, 1);
  assert.equal(n.items[0].kind, 'reflect');
  assert.ok(n.items[0].text.split(/\s+/).length <= 25);
  assert.match(n.items[0].text, /^Notice the long silence/);
  assert.equal(eng.prompts.length, 4, 'exactly one retry');
  // Unit: the parser's limits and refusals.
  const long = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');
  const many = cw.parseNudges(JSON.stringify({ items: [1, 2, 3, 4, 5].map((i) => ({ kind: 'ask', text: `q${i} ${long}`, why: long, priority: 9 })) }))!;
  assert.equal(many.length, 3);
  assert.ok(many.every((x) => x.text.split(' ').length <= 25 && x.why!.split(' ').length <= 15 && x.priority === 2));
  assert.deepEqual(cw.parseNudges('{"items":[]}'), []);
  for (const bad of ['', 'no', '{"items":"x"}', '{"items":[{"kind":"shout","text":"x"}]}', '{"items":[{"kind":"ask","text":""}]}', '[1,2]', '{"items":[{"kind":"ask"}]}']) assert.equal(cw.parseNudges(bad), null, bad);
  assert.deepEqual(cw.fallbackNudge(''), { kind: 'reflect', text: 'Pause, and reflect back what you just heard.', priority: 3 });
  c.close();
});

test('auto-stop: 15 min (here 1.5 s) without a non-empty push stops it with a note; empty pushes do not keep it alive; a pause does', async () => {
  process.env.KRIYA_COACH_IDLE_MS = '1500';
  const d = await paired();
  const c = client(d.token);
  await c.open;
  const id = '55555555-5555-4555-8555-555555555555';
  setScript((p) => (p.startsWith('The session has ended') ? 'Draft note.' : '{"items":[]}'));
  c.send(START(id));
  await c.next('session.ready');
  // Paused: no auto-stop (well past the idle time).
  c.send({ type: 'session.pause', sessionId: id });
  await c.next('status', (m) => m.state === 'paused');
  await sleep(2500);
  assert.equal(coach._live().has(id), true, 'a paused session is not idle');
  c.send({ type: 'session.resume', sessionId: id });
  await c.next('status', (m) => m.state === 'idle');
  const t0 = Date.now();
  await sleep(600);
  c.send(PUSH(id, 1, [])); // empty: the timer still counts from the resume
  const note = await c.next('note.draft', () => true, 5000);
  const took = Date.now() - t0;
  assert.ok(took >= 1400 && took < 3500, `stopped ${took} ms after the last activity`);
  assert.equal(note.text, 'Draft note.');
  await c.next('status', (m) => m.state === 'stopped');
  assert.equal(JSON.parse(fs.readFileSync(path.join(OWN, 'coach', 'sessions', `${id}.json`), 'utf8')).endedBy, 'idle');
  c.close();
});

test('one active session per device: a second start on a live connection is refused; a Mac that went away is replaced', async () => {
  const d = await paired();
  const c = client(d.token);
  await c.open;
  c.send(START('66666666-6666-4666-8666-666666666661'));
  await c.next('session.ready');
  c.send(START('66666666-6666-4666-8666-666666666662'));
  assert.match((await c.next('error')).message, /already running/);
  // The same session again (a reconnect): ready again, no second engine.
  const n = engines.length;
  const c2 = client(d.token);
  await c2.open;
  c2.send(START('66666666-6666-4666-8666-666666666661'));
  await c2.next('session.ready');
  assert.equal(engines.length, n);
  c.close();
  c2.close();
  await sleep(100);
  // Both connections gone: a new session replaces it (the old one stops, its note kept).
  const c3 = client(d.token);
  await c3.open;
  c3.send(START('66666666-6666-4666-8666-666666666663'));
  await c3.next('session.ready');
  await sleep(100);
  assert.equal(coach._live().has('66666666-6666-4666-8666-666666666661'), false);
  // Another device is independent.
  const e = await paired('Other Mac');
  const o = client(e.token);
  await o.open;
  o.send(START('66666666-6666-4666-8666-666666666664'));
  await o.next('session.ready');
  c3.close();
  o.close();
});

test('session.start validation: the model and effort against the engines; an unknown pack; a bad sessionId', async () => {
  const d = await paired();
  const c = client(d.token);
  await c.open;
  c.send(START('77777777-7777-4777-8777-777777777771', { model: 'gpt-9' }));
  assert.match((await c.next('error')).message, /unknown model/);
  c.send(START('77777777-7777-4777-8777-777777777772', { effort: 'turbo' }));
  assert.match((await c.next('error')).message, /effort/);
  c.send(START('77777777-7777-4777-8777-777777777773', { packId: 'p00000000' }));
  assert.match((await c.next('error')).message, /no such context pack/);
  c.send(START('../../etc'));
  assert.match((await c.next('error')).message, /sessionId/);
  c.send({ type: 'transcript.push', sessionId: 'nope', lines: [L(1, 'me', 'x')] });
  assert.match((await c.next('error')).message, /no such session/);
  c.send({ type: 'shout' });
  assert.match((await c.next('error')).message, /unknown message type/);
  c.close();
  // The resolver itself.
  const yes = { claudeSignedIn: () => true, localModels: () => [{ service: 'gpu-box', model: 'qwen4' }] };
  const no = { claudeSignedIn: () => false, localModels: () => [] };
  assert.deepEqual(coach.resolveEngine('sonnet', 'low', yes), { harness: 'claude', model: 'sonnet', effort: 'low' });
  assert.deepEqual(coach.resolveEngine('claude-opus-5-5', 'high', yes), { harness: 'claude', model: 'claude-opus-5-5', effort: 'high' });
  assert.deepEqual(coach.resolveEngine('qwen4', 'low', yes), { harness: 'local', model: 'qwen4', llmService: 'gpu-box', effort: 'low' });
  assert.deepEqual(coach.resolveEngine('sonnet', 'low', { ...yes, claudeSignedIn: () => false }), { harness: 'local', model: 'qwen4', llmService: 'gpu-box', effort: 'low' }, 'no Claude: the local model');
  assert.throws(() => coach.resolveEngine('sonnet', 'low', no), /not signed in/);
});

// ---------------------------------------------------------------- the Mac's pack list, a pack by name (0.4.17-dev.3)

const panelApi = async (p: string, method: string, body?: unknown) => {
  const r = await fetch(`${BASE}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};
const removeAllPacks = () => Promise.all(packs.list().map((p) => panelApi(`/api/one/coach/packs/${p.id}`, 'DELETE')));

test('GET /api/coach/packs: the device token only (401 without, wrong or revoked); ids, names and counts sorted by name; no contents', async () => {
  await removeAllPacks();
  const d = await paired('Pack list Mac');
  const auth = (t: string) => ({ authorization: `Bearer ${t}` });
  // Empty first.
  let r = await fetch(`${BASE}/api/coach/packs`, { headers: auth(d.token) });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { packs: [] });
  const b = (await panelApi('/api/one/coach/packs', 'POST', { name: 'practice space test', techniques: 'Socratic questioning\nScaling questions' })).body;
  const a = (await panelApi('/api/one/coach/packs', 'POST', { name: 'Anxiety basics', techniques: 'Grounding' })).body;
  const z = (await panelApi('/api/one/coach/packs', 'POST', { name: 'Zeta', techniques: '' })).body;
  const SECRET = 'Secret document body that never leaves the instance through the pack list';
  const doc = await fetch(`${BASE}/api/one/coach/packs/${b.id}/docs`, { method: 'POST', headers: { 'x-filename': 'notes.md' }, body: SECRET });
  assert.equal(doc.status, 200);
  r = await fetch(`${BASE}/api/coach/packs`, { headers: auth(d.token) });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /application\/json/);
  const text = await r.text();
  const list = JSON.parse(text).packs as any[];
  assert.deepEqual(list.map((p) => p.name), ['Anxiety basics', 'practice space test', 'Zeta'], 'sorted by name, case-insensitively');
  const got = list.find((p) => p.id === b.id);
  assert.deepEqual(Object.keys(got).sort(), ['documents', 'id', 'name', 'techniques', 'updatedAt']);
  assert.match(got.id, /^p[a-f0-9]{8}$/);
  assert.equal(got.techniques, 2);
  assert.equal(got.documents, 1);
  assert.ok(!Number.isNaN(Date.parse(got.updatedAt)) && got.updatedAt.endsWith('Z'), 'ISO time');
  assert.deepEqual([list[0].id, list[2].id], [a.id, z.id]);
  assert.ok(!text.includes(SECRET) && !text.includes('notes.md') && !text.includes('Socratic'), 'only ids, names and counts');
  // Not without the token, not with a wrong one, not with a phone's or the panel's kind of token, not as ?token=.
  assert.equal((await fetch(`${BASE}/api/coach/packs`)).status, 401);
  assert.equal((await fetch(`${BASE}/api/coach/packs`, { headers: auth('upac_' + 'x'.repeat(43)) })).status, 401);
  assert.equal((await fetch(`${BASE}/api/coach/packs`, { headers: auth('upad_' + 'x'.repeat(43)) })).status, 401);
  assert.equal((await fetch(`${BASE}/api/coach/packs?token=${d.token}`)).status, 401);
  assert.equal((await fetch(`${BASE}/api/coach/packs`, { headers: { cookie: `upa=${d.token}` } })).status, 401);
  // GET only.
  assert.equal((await fetch(`${BASE}/api/coach/packs`, { method: 'POST', headers: auth(d.token), body: '{}' })).status, 405);
  // Revoked: 401 at once.
  assert.equal((await fetch(`${BASE}/api/one/coach/devices/${d.deviceId}`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${BASE}/api/coach/packs`, { headers: auth(d.token) })).status, 401);
  await removeAllPacks();
});

test('session.start: packId may be a pack NAME (trimmed, any case, one match only); not found says which packs exist', async () => {
  await removeAllPacks();
  const pack = (await panelApi('/api/one/coach/packs', 'POST', { name: 'practice space test', techniques: 'Socratic questioning' })).body;
  await panelApi('/api/one/coach/packs', 'POST', { name: 'Anxiety basics', techniques: 'Grounding' });
  const d = await paired('By name Mac');
  const c = client(d.token);
  await c.open;
  // The founder's case: the name typed, in another case and with spaces around it.
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
  c.send(START(id, { packId: '  Practice Space TEST ' }));
  await c.next('session.ready');
  assert.match(engines.at(-1)!.brief, /- Socratic questioning/);
  assert.equal(coach._live().get(id)!.rec.packId, pack.id, 'the session records the id');
  assert.equal(coach._live().get(id)!.rec.packName, 'practice space test');
  c.send({ type: 'session.stop', sessionId: id });
  await c.next('status', (m) => m.state === 'stopped');
  // The id itself still works.
  const id2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  c.send(START(id2, { packId: pack.id }));
  await c.next('session.ready');
  c.send({ type: 'session.stop', sessionId: id2 });
  await c.next('status', (m) => m.state === 'stopped');
  // Not found: the error names the packs there are.
  c.send(START('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3', { packId: 'practice space' }));
  const nf = (await c.next('error')).message as string;
  assert.match(nf, /no such context pack "practice space"/);
  assert.match(nf, /"Anxiety basics", "practice space test"/);
  // Two packs with the same name: the name is not enough, the id is.
  const twin = (await panelApi('/api/one/coach/packs', 'POST', { name: 'PRACTICE SPACE TEST' })).body;
  c.send(START('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4', { packId: 'practice space test' }));
  assert.match((await c.next('error')).message, /2 context packs are named "practice space test"/);
  const id5 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5';
  c.send(START(id5, { packId: twin.id }));
  await c.next('session.ready');
  c.send({ type: 'session.stop', sessionId: id5 });
  await c.next('status', (m) => m.state === 'stopped');
  // No packs at all: said so.
  await removeAllPacks();
  c.send(START('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6', { packId: 'anything' }));
  assert.match((await c.next('error')).message, /no context packs yet/);
  c.close();
});

test('revoke: the token stops working, the open WebSocket is closed (4401) and its session stops', async () => {
  const d = await paired('Revoked Mac');
  const c = client(d.token);
  await c.open;
  const id = '88888888-8888-4888-8888-888888888888';
  c.send(START(id));
  await c.next('session.ready');
  const eng = engines.at(-1)!;
  const r = await fetch(`${BASE}/api/one/coach/devices/${d.deviceId}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal((await c.closed()).code, 4401);
  assert.equal(eng.stopped, true);
  assert.equal(coach._live().has(id), false);
  assert.equal(coach.deviceFor(d.token), null);
  const again = client(d.token);
  await assert.rejects(again.open, 'the header token is refused at the upgrade');
  const fm = client(null);
  await fm.open;
  fm.send({ type: 'auth', token: d.token });
  assert.equal((await fm.closed()).code, 4401);
});

test('a Stop in the Workers list stops the coach session', async () => {
  const d = await paired();
  const c = client(d.token);
  await c.open;
  const id = '99999999-9999-4999-8999-999999999999';
  c.send(START(id));
  const ready = await c.next('session.ready');
  store.update((s) => (s.workers.find((w) => w.id === ready.workerId)!.status = 'stopped'));
  assert.match((await c.next('error', () => true, 3000)).message, /stopped in Kriya/);
  await c.next('status', (m) => m.state === 'stopped');
  c.close();
});

// ---------------------------------------------------------------- context packs and retention

/** A one-page PDF whose text is `text` (enough for pdftotext). */
function tinyPdf(text: string) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'];
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

test('context packs: name + techniques + MD/TXT/PDF documents (text extracted), caps; the worker gets them in its brief and folder', async () => {
  const api = async (p: string, method: string, body?: unknown, raw?: Buffer, filename?: string) => {
    const r = await fetch(`${BASE}${p}`, { method, headers: raw ? { 'x-filename': encodeURIComponent(filename!) } : { 'content-type': 'application/json' }, body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  let r = await api('/api/one/coach/packs', 'POST', { name: 'Practice techniques', techniques: 'Socratic questioning\n- reflective listening\n\nScaling questions\nSocratic questioning' });
  assert.equal(r.status, 200);
  const pack = r.body;
  assert.deepEqual(pack.techniques, ['Socratic questioning', 'reflective listening', 'Scaling questions']);
  assert.equal((await api('/api/one/coach/packs', 'POST', { name: '  ' })).status, 400);
  r = await api(`/api/one/coach/packs/${pack.id}/docs`, 'POST', undefined, Buffer.from('# OARS\n\nOpen questions, Affirmations, Reflections, Summaries.\n'), 'oars.md');
  assert.equal(r.status, 200);
  assert.equal(r.body.type, 'md');
  r = await api(`/api/one/coach/packs/${pack.id}/docs`, 'POST', undefined, tinyPdf('Exception questions find times the problem was absent'), 'exceptions.pdf');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.type, 'pdf');
  assert.ok(r.body.chars > 20);
  assert.equal((await api(`/api/one/coach/packs/${pack.id}/docs`, 'POST', undefined, Buffer.from('MZ\u0000\u0000'), 'tool.exe')).status, 400, 'PDF, MD or TXT only');
  assert.equal((await api(`/api/one/coach/packs/${pack.id}/docs`, 'POST', undefined, Buffer.from('not a pdf'), 'fake.pdf')).status, 400);
  assert.equal((await api(`/api/one/coach/packs/${pack.id}/docs`, 'POST', undefined, Buffer.alloc(packs.DOC_MAX_BYTES + 10, 'a'), 'big.txt')).status, 413, 'the size cap');
  r = await api(`/api/one/coach/packs/${pack.id}/docs`, 'POST', undefined, Buffer.from('to be removed'), 'gone.txt');
  assert.equal((await api(`/api/one/coach/packs/${pack.id}/docs/${r.body.id}`, 'DELETE')).status, 200);
  r = await api(`/api/one/coach/packs/${pack.id}`, 'PUT', { techniques: ['Socratic questioning', 'Motivational interviewing OARS'] });
  assert.deepEqual(r.body.techniques, ['Socratic questioning', 'Motivational interviewing OARS']);
  assert.equal(r.body.name, 'Practice techniques');
  assert.equal(r.body.docs.length, 2);

  // A session with the pack: the techniques and both documents' text in the brief; the documents in its folder.
  const d = await paired();
  const c = client(d.token);
  await c.open;
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  c.send(START(id, { packId: pack.id }));
  const ready = await c.next('session.ready');
  const eng = engines.at(-1)!;
  assert.match(eng.brief, /- Motivational interviewing OARS/);
  assert.match(eng.brief, /Open questions, Affirmations/);
  assert.match(eng.brief, /Exception questions find times the problem was absent/);
  const folder = store.state.workers.find((w) => w.id === ready.workerId)!.folder;
  assert.deepEqual(fs.readdirSync(folder).sort(), ['01-oars.txt', '02-exceptions.txt']);
  c.send({ type: 'session.stop', sessionId: id });
  await c.next('status', (m) => m.state === 'stopped');
  assert.equal(fs.existsSync(folder), false, 'the pack copy goes with the session');
  assert.equal((await api(`/api/one/coach/packs/${pack.id}`, 'DELETE')).status, 200);
  assert.equal((await api(`/api/one/coach/packs/${pack.id}`, 'PUT', { name: 'x' })).status, 404);
  c.close();
});

test('retention: 30 days by default; older sessions are deleted (record, worker transcript); 1–3650 days', async () => {
  assert.equal(coach.view().retentionDays, 30);
  const dir = path.join(OWN, 'coach', 'sessions');
  const tx = path.join(HOME, 'old-transcript.jsonl');
  fs.writeFileSync(tx, '{}\n');
  const old = { id: 'old-1', deviceId: 'm0', deviceName: 'x', title: '', model: 'sonnet', effort: 'low', harness: 'claude', intervalSec: 120, packId: null, packName: null, workerId: 'wold', startedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(), endedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(), endedBy: 'mac', pushes: [], note: null, transcriptFile: tx };
  fs.writeFileSync(path.join(dir, 'old-1.json'), JSON.stringify(old));
  fs.writeFileSync(path.join(dir, 'new-1.json'), JSON.stringify({ ...old, id: 'new-1', startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), transcriptFile: null }));
  assert.equal(coach.prune(), 1);
  assert.equal(fs.existsSync(path.join(dir, 'old-1.json')), false);
  assert.equal(fs.existsSync(tx), false, "the worker's own transcript goes too");
  assert.equal(fs.existsSync(path.join(dir, 'new-1.json')), true);
  const r = await fetch(`${BASE}/api/one/coach/retention`, { method: 'POST', body: JSON.stringify({ days: 0 }) });
  assert.equal(r.status, 400);
  assert.equal(coach.setRetention(7).retentionDays, 7);
  assert.equal((await fetch(`${BASE}/api/one/coach/sessions/new-1`, { method: 'DELETE' })).status, 200);
  coach.setRetention(30);
});

test('init leaves the store alone (one.init runs before store.load); main.ts stops leftover coach workers after the load', () => {
  const w = { id: 'w-stale-coach', name: 'Coach (stale)', coach: true, status: 'working', pending: [] } as unknown as (typeof store.state.workers)[number];
  store.state.workers.push(w);
  try {
    coach.init(io, { displayName: () => 'Kriya One · Test', claudeSignedIn: () => true, localModels: () => [] });
    assert.equal(w.status, 'working', 'init must not change the store');
    coach.endStaleSessions();
    assert.equal(w.status, 'stopped');
    assert.ok(w.finishedAt);
  } finally {
    store.state.workers.splice(store.state.workers.indexOf(w), 1);
  }
});

// ---------------------------------------------------------------- MC2 (0.4.17-dev.4)

const master = { session: 'master', role: 'master', workerId: null } as const;
const workerCaller = { session: 'w-1', role: 'worker', workerId: 'w1' } as const;
const verb = (name: string, args: Record<string, unknown> = {}) => callVerb(name, args, master as any, 'mcp') as Promise<any>;
const PACK_VERBS = ['coach_pack_list', 'coach_pack_get', 'coach_pack_save', 'coach_pack_delete'];
const SALES_MD = `# Acme renewal pitch

**Meeting type:** Sales pitch

## My role and company
I am the account lead at Northwind Analytics; we sell forecasting dashboards.

## Who I'm meeting
[Person A], head of operations at [Company 1], and their analyst.

## Goals for this meeting
- Renew for two years
- Get a pilot for the new inventory module

## Talking points and techniques
- Open with last quarter's forecast accuracy
- SPIN questions: situation, problem, implication, need-payoff
- Anchor on value before price

## Things to avoid
- Discounting before they name a budget
- Talking about the old outage unless they bring it up

## Background
They grew 30% this year; procurement wants three quotes.
`;

test('MC2: the brief, the prompts and the note work for any meeting; therapy is only one example; the pack says what the meeting is', () => {
  const plain = cw.coachBrief({ title: 'Weekly sync', pack: null });
  assert.match(plain, /any kind of meeting/);
  assert.match(plain, /sales pitch/i);
  assert.match(plain, /interview/i);
  assert.match(plain, /negotiation/i);
  assert.match(plain, /No context pack/);
  assert.doesNotMatch(plain.replace('a therapy session', '').replace('a client meeting', '').replace('[Client]', ''), /therap|clinical|counsell|client/i, 'therapy only as one example');
  // De-identification and privacy rules stay.
  assert.match(plain, /Names arrive replaced with tags such as \[Person A\]/);
  assert.match(plain, /Keep every tag exactly as it is/);
  assert.match(plain, /Never invent facts about anyone/);
  const withPack = cw.coachBrief({ title: 'Renewal', pack: { name: 'Acme renewal pitch', markdown: SALES_MD, docs: [] } });
  assert.match(withPack, /## The context pack: "Acme renewal pitch"/);
  assert.match(withPack, /\*\*Meeting type:\*\* Sales pitch/);
  assert.match(withPack, /Discounting before they name a budget/);
  const pp = cw.pushPrompt({ seq: 3, lines: [{ t: 1, speaker: 'me', text: 'hello' }, { t: 2, speaker: 'them', text: 'hi' }] });
  assert.match(pp, /\[00:01\] Me: hello\n\[00:02\] Them: hi/);
  assert.doesNotMatch((pp + cw.NOTE_PROMPT).replace('[Client]', ''), /therap|client/i);
  assert.match(cw.NOTE_PROMPT, /^The session has ended\./);
  assert.match(cw.NOTE_PROMPT, /next steps/);
  // "Suggest now": the user wants advice at this moment.
  assert.match(cw.pushPrompt({ seq: 4, lines: [{ t: 3, speaker: 'them', text: 'so what is the price?' }], now: true }), /pressed “Suggest now”: they want advice at this moment/);
  const req = cw.nowPrompt({ seq: 5 });
  assert.match(req, /No new lines/);
  assert.match(req, /want advice at this moment/);
  assert.match(req, /Reply with ONLY the JSON object/);
});

test('MC2 packs: one Markdown document with a name; the template; versions; the counts the Mac sees are derived', () => {
  for (const h of ['**Meeting type:**', "## My role and company", "## Who I'm meeting", '## Goals for this meeting', '## Talking points and techniques', '## Things to avoid', '## Background']) assert.ok(packs.TEMPLATE.includes(h), `the template has ${h}`);
  const a = packs.save({ name: 'Acme renewal pitch', markdown: SALES_MD });
  assert.equal(a.created, true);
  assert.equal(a.version, 1);
  assert.match(a.id, /^p[a-f0-9]{8}$/);
  const g = packs.get(a.id);
  assert.equal(g.markdown, SALES_MD);
  assert.equal(g.meetingType, 'Sales pitch');
  assert.deepEqual(packs.summaries().find((s) => s.id === a.id), { id: a.id, name: 'Acme renewal pitch', techniques: 3, documents: 0, updatedAt: g.updatedAt });
  // The same name again (any case): a new version of the same pack, the old one kept.
  const b = packs.save({ name: 'ACME renewal pitch ', markdown: SALES_MD.replace('Renew for two years', 'Renew for three years'), docs: [{ name: 'pricing notes', text: 'List price 40k; floor 34k.' }] });
  assert.deepEqual([b.id, b.created, b.version], [a.id, false, 2]);
  assert.equal(packs.get('acme renewal pitch').markdown.includes('three years'), true, 'get takes the name too');
  assert.equal(packs.get(a.id).versions, 1, 'one older version kept');
  assert.deepEqual(packs.get(a.id).documents.map((d) => [d.name, d.chars]), [['pricing notes.md', 26]]);
  // By id with a new name: renamed, the documents kept unless dropped.
  const c = packs.save({ id: a.id, name: 'Acme renewal', markdown: SALES_MD, dropDocs: ['pricing notes.md'] });
  assert.deepEqual([c.id, c.version, c.name, c.documents], [a.id, 3, 'Acme renewal', 0]);
  assert.throws(() => packs.save({ name: ' ', markdown: SALES_MD }), /name/);
  assert.throws(() => packs.save({ name: 'x', markdown: '  ' }), /Markdown/);
  assert.throws(() => packs.save({ name: 'x', markdown: 'y'.repeat(packs.MARKDOWN_MAX + 1) }), /at most/);
  assert.throws(() => packs.save({ id: 'pdeadbeef', name: 'x', markdown: 'y' }), /no such context pack/);
  packs.remove(a.id);
});

test('MC2 migration: a pack made in Settings (techniques + documents) is rendered into the Markdown form, once, on disk', async () => {
  const root = path.join(OWN, 'coach', 'packs');
  const id = 'p01d01d00';
  fs.mkdirSync(path.join(root, id), { recursive: true });
  fs.writeFileSync(path.join(root, id, 'pack.json'), JSON.stringify({ id, name: 'practice space test', techniques: ['Socratic questioning', 'Scaling questions'], docs: [{ id: 'd00000001', name: 'oars.md', type: 'md', size: 10, chars: 10, addedAt: '2026-12-08T10:00:00.000Z' }], createdAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z' }));
  fs.writeFileSync(path.join(root, id, 'd00000001.txt.extracted'), 'OARS text');
  packs.migrateAll();
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, id, 'pack.json'), 'utf8'));
  assert.equal(onDisk.version, 1);
  assert.match(onDisk.markdown, /^# practice space test\n/);
  assert.match(onDisk.markdown, /## Talking points and techniques\n- Socratic questioning\n- Scaling questions\n/);
  assert.match(onDisk.markdown, /## Background\n- oars\.md \(attached\)/);
  assert.equal(onDisk.updatedAt, '2026-12-08T10:00:00.000Z', 'a migration is not an edit');
  // The Mac's list: the same contract (counts derived).
  const d = await paired('Migrated Mac');
  const list = (await (await fetch(`${BASE}/api/coach/packs`, { headers: { authorization: `Bearer ${d.token}` } })).json()) as any;
  assert.deepEqual(list.packs.find((p: any) => p.id === id), { id, name: 'practice space test', techniques: 2, documents: 1, updatedAt: '2026-12-08T10:00:00.000Z' });
  // The worker gets the Markdown and the document's text.
  const w = packs.packFor(id);
  assert.match(w.markdown, /- Scaling questions/);
  assert.deepEqual(w.docs, [{ name: 'oars.md', text: 'OARS text' }]);
  packs.remove(id);
});

test('MC2 verbs: coach_pack_list / get / save / delete are the master’s, in Kriya One; save needs no approval; delete asks', async () => {
  await removeAllPacks();
  for (const v of PACK_VERBS) {
    assert.deepEqual(VERBS[v]!.roles, ['master'], v);
    assert.equal(VERBS[v]!.enabled?.(), true, v);
    await assert.rejects(callVerb(v, { id: 'x', name: 'x', markdown: 'x' }, workerCaller as any, 'mcp'), /isn't available to a worker/);
    assert.ok(!verbsFor('worker').some(([n]) => n === v), `${v} not listed for a worker`);
  }
  assert.match(VERBS.coach_pack_save!.description, /freeze/i);
  const s = await verb('coach_pack_save', { name: 'Acme renewal pitch', markdown: SALES_MD, docs: [{ name: 'notes.txt', text: 'They want SSO.' }] });
  assert.deepEqual([s.ok, s.created, s.version, s.documents], [true, true, 1, 1]);
  assert.match(s.note, /refresh/i, 'tells the assistant to tell the user to press refresh in the Mac app');
  assert.equal(store.state.approvals.filter((a) => a.status === 'pending').length, 0, 'no approval for a save');
  const l = await verb('coach_pack_list');
  assert.deepEqual(l.packs.map((p: any) => [p.id, p.name, p.meetingType, p.version, p.documents]), [[s.id, 'Acme renewal pitch', 'Sales pitch', 1, 1]]);
  const g = await verb('coach_pack_get', { pack: 'acme RENEWAL pitch' });
  assert.equal(g.markdown, SALES_MD);
  assert.deepEqual(g.documents.map((d: any) => d.name), ['notes.txt']);
  await assert.rejects(verb('coach_pack_get', { pack: 'nope' }), /no such context pack/);
  const s2 = await verb('coach_pack_save', { id: s.id, name: 'Acme renewal pitch', markdown: SALES_MD + '\nOne more line.\n' });
  assert.deepEqual([s2.id, s2.version, s2.created], [s.id, 2, false]);
  // Delete: an approval card first; nothing goes until it is approved; "changes" keeps it.
  const d1 = await verb('coach_pack_delete', { pack: s.id });
  assert.equal(d1.status, 'pending');
  assert.match(canvas.getApproval(d1.approval_id).title, /Delete the context pack “Acme renewal pitch”/);
  assert.ok(packs.exists(s.id));
  canvas.decide(d1.approval_id, 'changes', 'not yet');
  await sleep(50);
  assert.ok(packs.exists(s.id), 'not approved: kept');
  assert.equal((await verb('coach_pack_delete', { pack: s.id, approval_id: d1.approval_id })).ok, false);
  const d2 = await verb('coach_pack_delete', { pack: 'Acme renewal pitch' });
  canvas.decide(d2.approval_id, 'approve', null);
  await sleep(50);
  assert.equal(packs.exists(s.id), false, 'approved: deleted');
  assert.deepEqual(await verb('coach_pack_delete', { pack: s.id, approval_id: d2.approval_id }), { ok: true, deleted: s.id, name: 'Acme renewal pitch' });
  // An approval for another pack (or one the agent asked for itself) deletes nothing.
  const keep = await verb('coach_pack_save', { name: 'Keep me', markdown: '# Keep me\n' });
  const own = canvas.requestApproval({ title: 'Delete the context pack “Keep me”' });
  await assert.rejects(verb('coach_pack_delete', { pack: keep.id, approval_id: own.approval_id }), /no delete waits on approval/);
  canvas.decide(own.approval_id, 'approve', null);
  await sleep(50);
  assert.ok(packs.exists(keep.id));
  packs.remove(keep.id);
});

test('MC2 Settings: the packs are a read-only list (name, updated, id); the Markdown is one GET away; delete stays', async () => {
  await removeAllPacks();
  const s = packs.save({ name: 'Interview: staff engineer', markdown: '# Interview: staff engineer\n\n**Meeting type:** Interview\n' });
  const v = (await (await fetch(`${BASE}/api/one/coach`)).json()) as any;
  const row = v.packs.find((p: any) => p.id === s.id);
  assert.deepEqual([row.name, row.meetingType, row.version, row.documents], ['Interview: staff engineer', 'Interview', 1, 0]);
  assert.equal(row.markdown, undefined, 'the list stays small: the Markdown is fetched per pack');
  const one = await panelApi(`/api/one/coach/packs/${s.id}`, 'GET');
  assert.equal(one.status, 200);
  assert.match(one.body.markdown, /\*\*Meeting type:\*\* Interview/);
  assert.equal((await panelApi('/api/one/coach/packs/pdeadbeef', 'GET')).status, 404);
  assert.equal((await panelApi(`/api/one/coach/packs/${s.id}`, 'DELETE')).status, 200);
});

test('MC2 Suggest now: a push with now:true says so; nudge.request with no new lines gets nudges at once; one in flight; paused → none', async () => {
  const d = await paired('Suggest Mac');
  const c = client(d.token);
  await c.open;
  const id = 'c2c2c2c2-0001-4000-8000-000000000001';
  let release: (() => void) | null = null;
  setScript(async (p) => {
    if (p.includes('HOLD')) await new Promise<void>((r) => (release = r));
    return JSON.stringify({ items: [{ kind: 'ask', text: p.includes('Suggest now') ? 'Ask what budget they have in mind.' : 'Keep listening.', priority: 1 }] });
  });
  c.send(START(id));
  await c.next('session.ready');
  const eng = engines.at(-1)!;
  // A push marked now: the prompt says the user wants advice at this moment.
  c.send({ ...PUSH(id, 1, [L(10, 'them', 'What would it cost us?')]), now: true });
  const n1 = await c.next('nudges', (m) => m.seq === 1);
  assert.equal(n1.now, true);
  assert.match(eng.prompts[0]!, /Suggest now/);
  // nudge.request: no new lines, a turn on what it has, answered under the request's seq.
  c.send({ type: 'nudge.request', sessionId: id, seq: 2 });
  assert.deepEqual(await c.next('push.ack', (m) => m.seq === 2), { type: 'push.ack', sessionId: id, seq: 2, now: true, __taken: true });
  const n2 = await c.next('nudges', (m) => m.seq === 2);
  assert.deepEqual([n2.now, n2.items[0].text], [true, 'Ask what budget they have in mind.']);
  assert.match(eng.prompts[1]!, /No new lines/);
  assert.equal(eng.prompts.length, 2);
  // The same request again (a resend after a reconnect): acknowledged as a duplicate, no turn.
  c.send({ type: 'nudge.request', sessionId: id, seq: 2 });
  assert.equal((await c.next('push.ack', (m) => m.seq === 2)).duplicate, true);
  // One in flight: while a turn runs, more requests are folded into ONE next turn.
  const seenSoFar = () => c.got.forEach((m) => (m.__taken = true));
  seenSoFar();
  c.send(PUSH(id, 3, [L(20, 'them', 'HOLD this one')]));
  await c.next('status', (m) => m.state === 'thinking');
  for (const seq of [4, 5, 6]) c.send({ type: 'nudge.request', sessionId: id, seq });
  await sleep(100);
  assert.equal(eng.prompts.length, 3, 'nothing more while one is in flight');
  release!();
  await c.next('nudges', (m) => m.seq === 3);
  const n6 = await c.next('nudges', (m) => m.seq === 6);
  assert.equal(n6.now, true);
  await sleep(100);
  assert.equal(eng.prompts.length, 4, 'three requests while busy → one turn');
  // An empty push with now:true is a request (the founder's empty-push rule is for the timer's pushes).
  c.send({ ...PUSH(id, 7, []), now: true });
  assert.equal((await c.next('nudges', (m) => m.seq === 7)).now, true);
  assert.equal(eng.prompts.length, 5);
  // Paused: no turn for a request (status paused instead).
  seenSoFar();
  c.send({ type: 'session.pause', sessionId: id });
  await c.next('status', (m) => m.state === 'paused');
  c.send({ type: 'nudge.request', sessionId: id, seq: 8 });
  await c.next('status', (m) => m.state === 'paused');
  await sleep(100);
  assert.equal(eng.prompts.length, 5);
  // Another device can't ask for this session's advice.
  const other = await paired('Other Mac');
  const o = client(other.token);
  await o.open;
  o.send({ type: 'nudge.request', sessionId: id, seq: 9 });
  assert.match((await o.next('error')).message, /no such session/);
  o.close();
  c.close();
});

test('MC2 pause: session.pause/resume without a sessionId (the device’s session); a paused session is not timed out; 60 min cap', async () => {
  assert.equal(coach.PAUSE_MAX_MS(), 60 * 60_000, 'the default cap is 60 min');
  process.env.KRIYA_COACH_IDLE_MS = '600';
  process.env.KRIYA_COACH_PAUSE_MAX_MS = '1800';
  try {
    const d = await paired('Pause Mac');
    const c = client(d.token);
    await c.open;
    const id = 'c2c2c2c2-0002-4000-8000-000000000002';
    setScript((p) => (p.startsWith('The session has ended') ? 'Draft.' : '{"items":[]}'));
    c.send(START(id));
    await c.next('session.ready');
    c.send({ type: 'session.pause' });
    assert.equal((await c.next('status', (m) => m.state === 'paused')).sessionId, id);
    await sleep(1200);
    assert.equal(coach._live().has(id), true, 'paused: past the idle time, still running');
    c.send({ type: 'session.resume' });
    await c.next('status', (m) => m.state === 'idle');
    c.send({ type: 'session.pause' });
    await c.next('status', (m) => m.state === 'paused');
    await c.next('note.draft', () => true, 5000);
    await c.next('status', (m) => m.state === 'stopped');
    assert.equal(JSON.parse(fs.readFileSync(path.join(OWN, 'coach', 'sessions', `${id}.json`), 'utf8')).endedBy, 'paused-too-long');
    // No live session: a pause without a sessionId says so.
    c.send({ type: 'session.pause' });
    assert.match((await c.next('error')).message, /no such session/);
    c.close();
  } finally {
    delete process.env.KRIYA_COACH_PAUSE_MAX_MS;
  }
});

test('MC2 end to end: save a pack by verb → GET /api/coach/packs lists it → session.start with it → nudge.request → nudges', async () => {
  await removeAllPacks();
  const saved = await verb('coach_pack_save', { name: 'Acme renewal pitch', markdown: SALES_MD });
  const d = await paired('E2E Mac');
  const list = (await (await fetch(`${BASE}/api/coach/packs`, { headers: { authorization: `Bearer ${d.token}` } })).json()) as any;
  assert.deepEqual(list.packs, [{ id: saved.id, name: 'Acme renewal pitch', techniques: 3, documents: 0, updatedAt: list.packs[0].updatedAt }]);
  const c = client(d.token);
  await c.open;
  const id = 'c2c2c2c2-0003-4000-8000-000000000003';
  setScript((p) => JSON.stringify({ items: p.includes('Suggest now') ? [{ kind: 'technique', text: 'Ask an implication question about stockouts.', technique: 'SPIN', priority: 1 }] : [] }));
  c.send(START(id, { packId: list.packs[0].id }));
  await c.next('session.ready');
  const eng = engines.at(-1)!;
  assert.match(eng.brief, /Anchor on value before price/);
  assert.match(eng.brief, /\*\*Meeting type:\*\* Sales pitch/);
  c.send(PUSH(id, 1, [L(5, 'them', 'We are happy with the dashboards but the budget is tight.')]));
  await c.next('nudges', (m) => m.seq === 1);
  c.send({ type: 'nudge.request', sessionId: id, seq: 2 });
  const n = await c.next('nudges', (m) => m.seq === 2);
  assert.deepEqual(n.items, [{ kind: 'technique', text: 'Ask an implication question about stockouts.', technique: 'SPIN', priority: 1 }]);
  assert.equal(n.now, true);
  c.send({ type: 'session.stop', sessionId: id });
  await c.next('status', (m) => m.state === 'stopped');
  c.close();
  await removeAllPacks();
});

test('MC2 skill: the bundled meeting-coach-pack skill tells the assistant the flow (canvas draft, the template, save on freeze, refresh on the Mac)', () => {
  const md = fs.readFileSync(path.join(import.meta.dirname, '..', 'templates', 'skills', 'meeting-coach-pack', 'SKILL.md'), 'utf8');
  assert.match(md, /^---\nname: meeting-coach-pack\ndescription: "/);
  assert.match(md, /kriya-source: bundled/);
  for (const s of ['canvas_show', 'coach_pack_save', 'coach_pack_list', 'coach_pack_get', 'coach_pack_delete', 'freeze', 'refresh', 'Settings → Meeting Coach']) assert.ok(md.includes(s), `the skill names ${s}`);
  // The template in the skill is the server's template, word for word.
  assert.ok(md.includes(packs.TEMPLATE.trim()), 'the same template as coachpacks.ts TEMPLATE');
  assert.match(md, /only when the user says/i);
  assert.match(md, /sales pitch/i);
  assert.doesNotMatch(md, /token|password/i);
});
