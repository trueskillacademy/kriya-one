import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-MEETPACK1: the Meeting Coach bundled in Kriya (no separate app, no pairing). The coach window is a page of the
// panel (/coach): its WebSocket is the panel's own (cookie + panel token), so it is the built-in device "This computer",
// never a paired Mac and never revocable; the old Mac app still pairs and works as before. The coach can ask the master
// (ask_master in its JSON reply): the master's answer (message_worker) is fed into the coach's next turn and shown in
// the window. A FAKE worker engine (deterministic JSON), in-process, as test/coach.test.ts.

const HOME = tmpDir('meetpack-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_COACH_AUTH_MS = '300';
process.env.KRIYA_MODE = 'one';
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
const workers = await import('../server/workers.ts');

type Fake = { brief: string; prompts: string[] };
const engines: Fake[] = [];
const DEFAULT = JSON.stringify({ items: [{ kind: 'ask', text: 'What matters most to you here?', priority: 1 }] });
let script: (prompt: string, n: number) => string = () => DEFAULT;
/** A start that only ends when the engine is stopped (Claude Code still loading when the user presses Stop). */
let slowStart = false;
coach.setEngineFactory(() => {
  const f: Fake = { brief: '', prompts: [] };
  engines.push(f);
  let release: (e?: Error) => void = () => {};
  const started = new Promise<void>((resolve, reject) => (release = (e) => (e ? reject(e) : resolve())));
  started.catch(() => {}); // a fast start never waits for it
  return {
    start: async (b) => {
      f.brief = b;
      if (slowStart) await started;
    },
    turn: async (p) => (f.prompts.push(p), script(p, f.prompts.length)),
    stop: async () => release(new Error('the session was killed')),
  };
});
const asked: { workerId: string; question: string }[] = [];
coach.init(io, { displayName: () => 'Kriya One · Test', claudeSignedIn: () => true, localModels: () => [], askMaster: (workerId, question) => void asked.push({ workerId, question }) });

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
  // http.ts passes whether the request is the signed-in panel's own (cookie + panel token); here a test header says so.
  srv.on('upgrade', (req, socket, head) => coach.upgrade(req, socket, head, req.headers['x-test-panel'] === '1') || socket.destroy());
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterEach(async () => {
  slowStart = false;
  await coach._reset();
  script = () => DEFAULT;
  asked.length = 0;
});
after(() => srv.close());

function client(headers: Record<string, string> = {}) {
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/coach/ws`, { headers } as any);
  const got: any[] = [];
  const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  let closed: { code: number } | null = null;
  const closeWaiters: ((c: { code: number }) => void)[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    got.push(m);
    for (const w of [...waiters]) if (w.pred(m)) waiters.splice(waiters.indexOf(w), 1), w.resolve(m);
  };
  ws.onclose = (e) => ((closed = { code: e.code }), closeWaiters.splice(0).forEach((f) => f(closed!)));
  const open = new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws error')))));
  return {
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
    closed: () => (closed ? Promise.resolve(closed) : new Promise<{ code: number }>((r) => closeWaiters.push(r))),
    close: () => ws.close(),
  };
}
const panel = () => client({ 'x-test-panel': '1' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const START = (id: string, extra: Record<string, unknown> = {}) => ({ type: 'session.start', sessionId: id, title: 'Client call', ...extra });
const PUSH = (id: string, seq: number, text: string, extra: Record<string, unknown> = {}) => ({ type: 'transcript.push', sessionId: id, seq, lines: [{ t: seq * 10, speaker: 'them', text }], ...extra });

// ---------------------------------------------------------------- the built-in device

test('the coach window (the panel) needs no pairing: "This computer", a whole session, nothing in Paired Macs', async () => {
  const c = panel();
  await c.open;
  // No auth message, no token: the panel's own WebSocket is the built-in device at once.
  const hello = await c.next('auth.ok');
  assert.equal(hello.deviceId, coach.LOCAL_DEVICE.id);
  assert.equal(hello.local, true);
  c.send(START('mp-1'));
  const ready = await c.next('session.ready');
  assert.equal(ready.sessionId, 'mp-1');
  const w = store.state.workers.find((x) => x.id === ready.workerId)!;
  assert.match(w.name, /^Meeting Coach · Client call$/);
  assert.match(w.task, /This computer/);
  c.send(PUSH('mp-1', 1, 'We need this by March.'));
  const n = await c.next('nudges', (m) => m.seq === 1);
  assert.equal(n.items[0].kind, 'ask');
  c.send({ type: 'session.stop', sessionId: 'mp-1' });
  await c.next('note.draft');
  await c.next('status', (m) => m.state === 'stopped');
  const v = coach.view();
  assert.deepEqual(v.devices, [], 'nothing was paired');
  assert.equal(v.local.name, 'This computer');
  assert.equal(v.sessions[0].device, 'This computer');
  assert.equal(io.read<{ devices: unknown[] }>('coach.json')?.devices.length ?? 0, 0, 'no token was made or stored');
  c.close();
});

test('the built-in device: the same engine as Kriya when the window names none; one live session at a time', async () => {
  const c = panel();
  await c.open;
  c.send(START('mp-2')); // no engine: the same as Kriya's own (0.5.9; it was always Sonnet at low effort before)
  await c.next('session.ready');
  const rec = JSON.parse(fs.readFileSync(path.join(OWN, 'coach', 'sessions', 'mp-2.json'), 'utf8'));
  assert.equal(rec.model, 'opus');
  assert.equal(rec.effort, 'medium');
  const d = panel();
  await d.open;
  d.send(START('mp-3'));
  const e = await d.next('error');
  assert.match(e.message, /already running/);
  c.close();
  d.close();
});

test('without the panel the WebSocket still needs a coach token; a bad token is refused even from the panel', async () => {
  const c = client();
  await c.open;
  c.send(START('mp-4'));
  await c.next('error');
  assert.equal((await c.closed()).code, 4401, 'not the panel, no token: closed');
  // A wrong upac_ header is refused (401) even when the request is the panel's: a token always means a paired Mac.
  const bad = new WebSocket(`${BASE.replace('http', 'ws')}/api/coach/ws`, { headers: { 'x-test-panel': '1', authorization: 'Bearer upac_nope' } } as any);
  await new Promise<void>((resolve) => ((bad.onerror = () => resolve()), (bad.onopen = () => assert.fail('opened with a bad token'))));
});

test('the built-in device cannot be revoked; the paired Mac flow is unchanged', async () => {
  const r = await fetch(`${BASE}/api/one/coach/devices/${coach.LOCAL_DEVICE.id}`, { method: 'DELETE' });
  assert.equal(r.status, 404);
  await assert.rejects(coach.revoke(coach.LOCAL_DEVICE.id), /no such device/);
  const { code } = coach.newCode();
  const p = await fetch(`${BASE}/api/coach/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, device: 'Old Mac' }) });
  assert.equal(p.status, 200);
  const { token } = await p.json();
  const c = client({ authorization: `Bearer ${token}` });
  await c.open;
  c.send(START('mp-5'));
  await c.next('session.ready');
  assert.equal(coach.view().devices.length, 1);
  c.close();
});

test('the coach window lists the context packs (GET /api/one/coach, the panel’s own route)', async () => {
  packs.save({ name: 'Acme renewal', markdown: '# Acme renewal\n\n**Meeting type:** client meeting\n\n## Talking points and techniques\n- SPIN questions\n' });
  const v = await (await fetch(`${BASE}/api/one/coach`)).json();
  assert.ok(v.packs.some((p: any) => p.name === 'Acme renewal'));
  assert.equal(v.local.id, coach.LOCAL_DEVICE.id);
  const c = panel();
  await c.open;
  c.send(START('mp-6', { packId: 'acme renewal' }));
  await c.next('session.ready');
  assert.match(engines.at(-1)!.brief, /context pack: "Acme renewal"/);
  c.close();
});

// ---------------------------------------------------------------- ask_master

test('the brief tells the coach it may ask the master; parseReply reads ask_master (optional, clipped)', () => {
  assert.match(cw.coachBrief({ pack: null }), /"ask_master"/);
  assert.deepEqual(cw.parseReply('{"items":[]}'), { items: [], askMaster: null });
  const r = cw.parseReply(JSON.stringify({ items: [{ kind: 'ask', text: 'Ask about the timeline.' }], ask_master: `  What is ${'very '.repeat(200)}long?  ` }));
  assert.equal(r!.items.length, 1);
  assert.ok(r!.askMaster!.length <= 500 && r!.askMaster!.startsWith('What is'));
  assert.equal(cw.parseReply('{"items":[],"ask_master":42}')!.askMaster, null);
  assert.equal(cw.parseReply('not json'), null);
  assert.deepEqual(cw.parseNudges('{"items":[],"ask_master":"x"}'), [], 'parseNudges unchanged for the Mac');
});

test('ask_master: the question goes to the master; the answer feeds the coach’s next turn and reaches the window', async () => {
  script = (p, n) => (n === 1 ? JSON.stringify({ items: [], ask_master: 'What discount may I offer Acme?' }) : /up to 10%/.test(p) ? JSON.stringify({ items: [{ kind: 'technique', text: 'Offer 10% for a two-year term.', priority: 1 }] }) : DEFAULT);
  const c = panel();
  await c.open;
  c.send(START('mp-7'));
  const ready = await c.next('session.ready');
  c.send(PUSH('mp-7', 1, 'Can you do better on price?'));
  await c.next('nudges', (m) => m.seq === 1);
  const q = await c.next('master.asked');
  assert.equal(q.question, 'What discount may I offer Acme?');
  assert.deepEqual(asked, [{ workerId: ready.workerId, question: 'What discount may I offer Acme?' }]);
  // The master answers as it answers any worker (message_worker): coach.ts takes it from the worker's pending list.
  workers.messageWorker(ready.workerId, 'Sales may give up to 10% for a two-year term.');
  const a = await c.next('master.answer');
  assert.match(a.text, /up to 10%/);
  const n = await c.next('nudges', (m) => m.master === true);
  assert.equal(n.items[0].text, 'Offer 10% for a two-year term.');
  assert.match(engines.at(-1)!.prompts.at(-1)!, /The master \(Kriya\) answered your question/);
  assert.equal(store.state.workers.find((x) => x.id === ready.workerId)!.pending.length, 0, 'taken, not left for a pump');
  c.close();
});

test('ask_master: one question open at a time, at most 3 a session', async () => {
  let k = 0;
  script = () => JSON.stringify({ items: [], ask_master: `Question ${++k}?` });
  const c = panel();
  await c.open;
  c.send(START('mp-8'));
  const ready = await c.next('session.ready');
  c.send(PUSH('mp-8', 1, 'one'));
  await c.next('master.asked');
  c.send(PUSH('mp-8', 2, 'two'));
  await c.next('nudges', (m) => m.seq === 2);
  assert.equal(asked.length, 1, 'still waiting for the first answer: no second question');
  for (let i = 0; i < 4; i++) {
    workers.messageWorker(ready.workerId, `answer ${i}`);
    await c.next('master.answer');
    await c.next('nudges', (m) => m.master === true);
  }
  assert.equal(asked.length, 3, 'three questions a session at most');
  c.close();
});

test('Stop while the coach is still starting (a push queued meanwhile) ends at once, once', async () => {
  slowStart = true;
  const c = panel();
  await c.open;
  c.send(START('mp-9'));
  await sleep(50);
  c.send(PUSH('mp-9', 1, 'Hello, shall we start?'));
  await c.next('push.ack');
  const t0 = Date.now();
  c.send({ type: 'session.stop', sessionId: 'mp-9' });
  await c.next('status', (m) => m.state === 'stopped', 3000);
  assert.ok(Date.now() - t0 < 2000, 'not left waiting for the start');
  await sleep(200);
  assert.equal(c.got.filter((m) => m.type === 'status' && m.state === 'stopped').length, 1, 'stopped once (the killed start is no second end)');
  assert.equal(c.got.some((m) => m.type === 'error'), false, JSON.stringify(c.got));
  const rec = JSON.parse(fs.readFileSync(path.join(OWN, 'coach', 'sessions', 'mp-9.json'), 'utf8'));
  assert.equal(rec.endedBy, 'mac');
  c.close();
});
