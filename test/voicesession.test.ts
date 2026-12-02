import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { hashToken, newDeviceToken } from '../server/devices.ts';
import { approvalPrompt, pcmToWav, spokenReply, takeLimits } from '../server/voicesession.ts';
import { stubReply } from '../server/stubmaster.ts';
import { acceptUpgrade } from '../server/ws.ts';
import { agentPorts, freePort, panelToken, tmpDir } from './harness.ts';

// The voice session (docs/voice-session.md) against the real server (stub master, agents off), with a fake Granite
// (ASR) and a fake Magpie (TTS) in this process, so the tests are fast and need no GPU services.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-vs-test-');
const RUN = path.join(HOME, 'run');
const PORT = await freePort(4); // two servers, each with its canvas origin on the next port
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = `pw-${Math.random().toString(36).slice(2)}`; // no default password: a random one per run
const MASTER_TOKEN = `master-${Math.random().toString(36).slice(2)}-token`;
const TOKEN = newDeviceToken();
const REVOKED = newDeviceToken();
let server: ChildProcess;
let fakes: http.Server;
let FAKE = '';
let COOKIE = '';

// ---- fake speech services ----

let nextTranscript = 'what is on my canvas';
const asrCalls: number[] = [];
const ttsTexts: string[] = [];
const tts = { inflight: 0, max: 0, aborted: [] as string[] };

function startFakes(): Promise<void> {
  fakes = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    if (req.url === '/health') return void res.end('{"status":"ok"}');
    if (req.url === '/v1/info') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ limits: { max_audio_s: 14400 } }));
    }
    if (req.url === '/v1/transcribe') {
      asrCalls.push(body.length);
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ text: nextTranscript }));
    }
    if (req.url === '/v1/tts') {
      tts.inflight++;
      tts.max = Math.max(tts.max, tts.inflight);
      const j = JSON.parse(body.toString());
      res.on('close', () => (tts.inflight--, res.writableFinished || tts.aborted.push(j.text)));
      await new Promise((r) => setTimeout(r, 40));
      ttsTexts.push(j.text);
      // The panel's requests in the shared-limit test: slow, or held until the caller goes away.
      if (/^Panel line/.test(j.text)) await new Promise((r) => setTimeout(r, 250));
      if (/^Panel hold/.test(j.text)) await new Promise((r) => setTimeout(r, 1500));
      // An update the session is still speaking when a panel tries to claim it.
      if (/slowupdate/.test(j.text)) await new Promise((r) => setTimeout(r, 1500));
      if (res.destroyed) return;
      if (j.text === 'Pool trouble.') return void res.writeHead(422, { 'content-type': 'application/json' }).end('{"detail":"process pool is not usable anymore"}');
      // The last sentence of a long reply is slow, so a barge-in lands before it is sent.
      if (/It writes the details/.test(j.text)) await new Promise((r) => setTimeout(r, 1200));
      if (j.format === 'wav') {
        res.writeHead(200, { 'content-type': 'audio/wav' });
        return void res.end(pcmToWav(Buffer.alloc(22050 * 2 * 0.3), 22050));
      }
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return void res.end(Buffer.from(`MP3:${j.text}`));
    }
    res.writeHead(404).end();
  });
  return new Promise((r) =>
    fakes.listen(0, '127.0.0.1', () => {
      FAKE = `http://127.0.0.1:${(fakes.address() as net.AddressInfo).port}`;
      r();
    }),
  );
}

before(async () => {
  await startFakes();
  fs.mkdirSync(RUN, { recursive: true });
  // A devices file (hashes only), one device revoked.
  fs.writeFileSync(
    path.join(RUN, 'devices.json'),
    JSON.stringify({ devices: [{ id: 'd1', name: 'Pixel', hash: hashToken(TOKEN), createdAt: new Date().toISOString() }, { id: 'd2', name: 'Old phone', hash: hashToken(REVOKED), createdAt: '', revokedAt: new Date().toISOString() }] }),
  );
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER_TOKEN, configHash: null, turn: null } } }));
  server = await startServer(HOME, PORT);
  const r = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  COOKIE = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
});

/** The server (stub master, agents off) on the fakes, in its own home. */
async function startServer(home: string, port: number, env: Record<string, string> = {}): Promise<ChildProcess> {
  const s = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: home, ...agentPorts(port), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '150', UPA_PASSWORD: PASSWORD, UPA_TMUX_SOCKET: `upa-test-${port}`, UPA_ASR_URL: FAKE, UPA_TTS_URL: FAKE, UPA_DEVICES_FILE: path.join(RUN, 'devices.json'), ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    s.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    s.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  return s;
}

after(() => {
  server?.kill();
  fakes?.close();
  spawnSync('tmux', ['-L', `upa-test-${PORT}`, 'kill-server']);
});

// ---- a small client ----

type Ev = Record<string, any> & { type: string; data?: Buffer };

class Client {
  ws: WebSocket;
  events: Ev[] = [];
  private head: Ev | null = null;
  private waiters: { pred: (e: Ev) => boolean; resolve: (e: Ev) => void }[] = [];
  opened: Promise<void>;

  constructor(token: string | null = TOKEN, port = PORT) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/session${token ? `?token=${token}` : ''}`);
    this.ws.binaryType = 'arraybuffer';
    this.opened = new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('websocket error'));
    });
    this.ws.onmessage = (m) => {
      if (typeof m.data !== 'string') {
        const ev = this.head!;
        this.head = null;
        ev.data = Buffer.from(m.data as ArrayBuffer);
        return this.push(ev);
      }
      const ev = JSON.parse(m.data) as Ev;
      if (ev.audio) this.head = ev;
      else this.push(ev);
    };
  }

  private push(ev: Ev) {
    this.events.push(ev);
    for (const w of [...this.waiters]) if (w.pred(ev)) (this.waiters.splice(this.waiters.indexOf(w), 1), w.resolve(ev));
  }

  send(m: object | Buffer) {
    this.ws.send(Buffer.isBuffer(m) ? m : JSON.stringify(m));
  }

  wait(pred: (e: Ev) => boolean, ms = 8000): Promise<Ev> {
    const seen = this.events.find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout; events so far: ${this.events.map((e) => e.type).join(' ')}`)), ms);
      this.waiters.push({ pred, resolve: (e) => (clearTimeout(timer), resolve(e)) });
    });
  }

  of(type: string, turn?: string) {
    return this.events.filter((e) => e.type === type && (turn === undefined || e.turn === turn));
  }

  close() {
    this.ws.close();
  }
}

/** Send 0.5 s of quiet 16 kHz PCM as a take. */
function speak(c: Client, extra: object = {}) {
  c.send({ type: 'start', format: 'pcm16', rate: 16000, ...extra });
  for (let i = 0; i < 5; i++) c.send(Buffer.alloc(3200, 1));
  c.send({ type: 'stop' });
}

// The panel's requests: the cookie and the panel token (server/panelauth.ts; spoken chat messages need it).
let PANEL = '';
const ui = async (p: string, body?: unknown) => {
  PANEL ||= await panelToken(BASE, COOKIE);
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: COOKIE, 'x-upa-panel': PANEL, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return (await r.json()) as any;
};

/** A raw upgrade request, to see the HTTP status a refused one gets. */
function rawUpgrade(pathname: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } }); // gitleaks:allow (a test value, not a secret)
    req.on('upgrade', (res, socket) => (socket.destroy(), resolve(res.statusCode!)));
    req.on('response', (res) => (res.resume(), resolve(res.statusCode!)));
    req.on('error', reject);
    req.end();
  });
}

// ---- unit ----

test('PCM is wrapped as a WAV with the right header', () => {
  const wav = pcmToWav(Buffer.alloc(320), 16000);
  assert.equal(wav.length, 364);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), 320);
});

test('what is spoken of a reply: the SAY line, optionally a short summary, else the start of the reply', () => {
  assert.deepEqual(spokenReply('SAY: Done, it is on your canvas.\n\n## Details\nLots here.'), { say: 'Done, it is on your canvas.', summary: null });
  const s = spokenReply('SAY: Done.\n\nI made three versions. The second one is the best. Then a very long tail of sentences that would never fit into the summary because it keeps going and going and going on and on and on for a long time indeed. And more.', true);
  assert.equal(s.say, 'Done.');
  assert.match(s.summary!, /^I made three versions\. The second one is the best\./);
  assert.ok(s.summary!.length <= 300);
  assert.equal(spokenReply('SAY: Done.', true).summary, null);
  assert.equal(spokenReply('No say line. Just text.').say, 'No say line. Just text.');
  assert.equal(approvalPrompt('Publish the weekend post.', 'Press next for yes.'), 'Approve Publish the weekend post? Press next for yes.');
});

test('the stub master answers spoken items with a SAY line and asks for approvals', () => {
  assert.match(stubReply([{ from: 'you (spoken)', text: 'hello' }]).text, /^SAY: You said: hello/);
  assert.equal(stubReply([{ from: 'you (spoken)', text: 'publish it' }]).approval, 'Publish the weekend post');
  assert.match(stubReply([{ from: 'approval (spoken)', text: 'Approval a1 "X": APPROVED' }]).text, /^SAY: Approved/);
});

test('the WebSocket server: text, binary and large messages, close', async () => {
  const srv = http.createServer();
  const got: unknown[] = [];
  srv.on('upgrade', (req, socket, head) => {
    const ws = acceptUpgrade(req, socket, head);
    ws.on('text', (t) => (got.push(t), ws.send({ echo: t })));
    ws.on('binary', (b) => (got.push(b.length), ws.send(b)));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as net.AddressInfo).port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  ws.binaryType = 'arraybuffer';
  const msgs: unknown[] = [];
  const next = () => new Promise<unknown>((r) => (ws.onmessage = (m) => r(m.data)));
  await new Promise((r) => (ws.onopen = r));
  let p = next();
  ws.send('hi');
  assert.deepEqual(JSON.parse(String(await p)), { echo: 'hi' });
  p = next();
  const big = Buffer.alloc(200_000, 7);
  ws.send(big);
  const back = Buffer.from((await p) as ArrayBuffer);
  assert.equal(back.length, 200_000);
  assert.ok(back.equals(big));
  p = next();
  ws.send(Buffer.alloc(300));
  assert.equal(((await p) as ArrayBuffer).byteLength, 300);
  msgs.push(...got);
  assert.deepEqual(msgs, ['hi', 200_000, 300]);
  await new Promise<void>((r) => ((ws.onclose = () => r()), ws.close(1000)));
  srv.close();
});

// ---- the session ----

test('upgrades need a valid, unrevoked device token (or the panel cookie with the panel token)', async () => {
  assert.equal(await rawUpgrade('/api/voice/session'), 401);
  assert.equal(await rawUpgrade(`/api/voice/session?token=${newDeviceToken()}`), 401);
  assert.equal(await rawUpgrade(`/api/voice/session?token=${REVOKED}`), 401);
  assert.equal(await rawUpgrade('/api/voice/session', { authorization: `Bearer ${TOKEN}` }), 101);
  // The cookie alone is what any page of this origin sends (a canvas page): it needs the panel's token too.
  assert.equal(await rawUpgrade('/api/voice/session', { cookie: COOKIE }), 401);
  assert.equal(await rawUpgrade(`/api/voice/session?panel=${await panelToken(`http://127.0.0.1:${PORT}`, COOKIE)}`, { cookie: COOKIE }), 101);
  assert.equal(await rawUpgrade(`/api/other?token=${TOKEN}`), 404);
  // A bad cookie with no token is still refused.
  assert.equal(await rawUpgrade('/api/voice/session', { cookie: 'kriya_auth=00' }), 401);
});

test('a spoken turn: listening → transcript (inbox, chat) → thinking → say note → reply parts → done', async () => {
  const c = new Client();
  await c.opened;
  const hello = await c.wait((e) => e.type === 'hello');
  assert.equal(hello.protocol, 1);
  assert.deepEqual(hello.device, { id: 'd1', name: 'Pixel' });
  c.send({ type: 'config', reply_format: 'mp3' });
  nextTranscript = 'what is on my canvas';
  const before = asrCalls.length;
  speak(c);
  const done = await c.wait((e) => e.type === 'done');
  const turn = done.turn;
  assert.equal(asrCalls.length, before + 1);
  assert.equal(asrCalls.at(-1)! > 16000, true, 'the take reached the recogniser as one WAV');
  const types = c.events.filter((e) => e.turn === turn).map((e) => e.type);
  for (const t of ['listening', 'transcribing', 'transcript', 'thinking', 'say', 'reply', 'reply_part', 'done']) assert.ok(types.includes(t), `${t} in ${types.join(' ')}`);
  assert.ok(types.indexOf('listening') < types.indexOf('transcript') && types.indexOf('transcript') < types.indexOf('reply') && types.indexOf('reply') < types.indexOf('done'));
  const tr = c.of('transcript', turn)[0]!;
  assert.equal(tr.text, 'what is on my canvas');
  assert.match(tr.inbox_id, /^i/);
  const reply = c.of('reply', turn)[0]!;
  assert.equal(reply.say, 'You said: what is on my canvas');
  const parts = c.of('reply_part', turn);
  assert.equal(parts.length, 1);
  assert.equal(parts[0]!.audio.mime, 'audio/mpeg');
  assert.equal(parts[0]!.data!.toString(), 'MP3:You said: what is on my canvas');
  assert.equal(c.of('say', turn)[0]!.data!.toString(), 'MP3:Looking into it.');
  // The chat shows it as a spoken message from the device; the stub master answered with a SAY reply.
  const state = await ui('/api/state');
  const user = state.chat.findLast((m: any) => m.role === 'user');
  assert.equal(user.text, 'what is on my canvas');
  assert.deepEqual(user.meta, { voice: true, device: 'Pixel' });
  assert.equal(state.chat.findLast((m: any) => m.role === 'assistant' && !m.meta?.progress).meta.say, 'You said: what is on my canvas');
  c.close();
});

test('replies come as WebM/Opus by default; typed text skips recognition; repeat speaks the last reply again', async () => {
  const c = new Client();
  await c.opened;
  const before = asrCalls.length;
  c.send({ type: 'text', text: 'hello there' });
  const done = await c.wait((e) => e.type === 'done');
  assert.equal(asrCalls.length, before);
  const part = c.of('reply_part', done.turn)[0]!;
  assert.equal(part.audio.mime, 'audio/webm');
  assert.equal(part.data!.subarray(0, 4).toString('hex'), '1a45dfa3', 'a WebM (EBML) file');
  c.send({ type: 'repeat' });
  const again = await c.wait((e) => e.type === 'reply_part' && e.repeat === true);
  assert.equal(again.text, 'You said: hello there');
  c.close();
});

test('approvals: spoken with the hint, answered with a voice comment, and the answer turn is spoken too', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3', approval_hint: 'Press next for yes, previous for no.' });
  nextTranscript = 'please publish the weekend post';
  speak(c);
  const ap = await c.wait((e) => e.type === 'approval');
  assert.equal(ap.title, 'Publish the weekend post');
  assert.equal(ap.data!.toString(), 'MP3:Approve Publish the weekend post? Press next for yes, previous for no.');
  // The reply is spoken before the approval prompt.
  const order = c.events.map((e) => e.type);
  assert.ok(order.indexOf('reply_part') < order.indexOf('approval'));
  await c.wait((e) => e.type === 'done' && e.turn === ap.turn);
  nextTranscript = 'make the title bigger';
  speak(c, { answer: { id: ap.id, decision: 'changes' } });
  const answered = await c.wait((e) => e.type === 'answered');
  assert.deepEqual([answered.id, answered.decision, answered.comment], [ap.id, 'changes', 'make the title bigger']);
  await c.wait((e) => e.type === 'done' && e.turn === answered.turn);
  assert.equal(c.of('reply', answered.turn)[0]!.say, 'Changes noted: make the title bigger.');
  const state = await ui('/api/state');
  assert.equal(state.approvals.length, 0);
  // A second request, approved with a plain answer.
  nextTranscript = 'publish it';
  speak(c);
  const ap2 = await c.wait((e) => e.type === 'approval' && e.id !== ap.id);
  c.send({ type: 'answer', id: ap2.id, decision: 'approve' });
  const a2 = await c.wait((e) => e.type === 'answered' && e.id === ap2.id);
  await c.wait((e) => e.type === 'done' && e.turn === a2.turn);
  assert.equal(c.of('reply', a2.turn)[0]!.say, 'Approved, publishing it now.');
  // Answering it twice is an error, not a crash.
  c.send({ type: 'answer', id: ap2.id, decision: 'approve' });
  const err = await c.wait((e) => e.type === 'error' && e.code === 'approval');
  assert.match(err.message, /already approved/);
  c.close();
});

test('barge-in: a new start stops the reply being spoken', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3', summary: true });
  nextTranscript = 'tell me a story';
  speak(c);
  const first = await c.wait((e) => e.type === 'reply_part');
  assert.equal(first.parts, 3);
  nextTranscript = 'stop, something else';
  speak(c);
  const hush = await c.wait((e) => e.type === 'hush' && e.reason === 'barge-in' && c.events.indexOf(e) > c.events.indexOf(first));
  assert.ok(hush);
  const second = await c.wait((e) => e.type === 'transcript' && e.text === 'stop, something else');
  await c.wait((e) => e.type === 'done' && e.turn === second.turn);
  await new Promise((r) => setTimeout(r, 1500)); // the slow last part of the first reply would have come by now
  const firstParts = c.of('reply_part', first.turn).map((e) => e.text);
  assert.ok(!firstParts.includes('It writes the details in the chat.'), `the rest of the first reply was dropped: ${firstParts.join(' | ')}`);
  c.close();
});

test('Magpie never gets more than 2 requests at once', () => {
  assert.ok(ttsTexts.length > 8, 'the tests above made plenty of TTS calls');
  assert.ok(tts.max >= 1 && tts.max <= 2, `max concurrent TTS requests: ${tts.max}`);
});

const panelTts = (text: string, signal?: AbortSignal) => fetch(`${BASE}/api/voice/tts`, { method: 'POST', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: JSON.stringify({ text, format: 'mp3' }), signal });

test('a panel TTS request that goes away is dropped at Magpie and frees its slot', async () => {
  const gone = new AbortController();
  const held = panelTts('Panel hold this one.', gone.signal).catch((e: Error) => e);
  const second = panelTts('Panel hold this too.');
  while (tts.inflight < 2) await new Promise((r) => setTimeout(r, 10));
  // Both slots are taken; the next one waits until the first goes away.
  const third = panelTts('Panel line after.');
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!ttsTexts.includes('Panel line after.'));
  gone.abort();
  assert.ok((await held) instanceof Error);
  const r = await third;
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), 'MP3:Panel line after.');
  assert.ok(tts.aborted.includes('Panel hold this one.'), 'its request to Magpie was dropped');
  assert.ok(!tts.aborted.includes('Panel hold this too.'));
  void second.then((x) => x.arrayBuffer()).catch(() => {});
});

test('the voice session and the panel share one limit of 2', async () => {
  while (tts.inflight) await new Promise((r) => setTimeout(r, 20)); // the held request above
  tts.max = 0;
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3', summary: true });
  c.send({ type: 'text', text: 'tell me a story' });
  const lines = [1, 2, 3].map((i) => panelTts(`Panel line ${i}.`));
  for (const [i, r] of (await Promise.all(lines)).entries()) assert.equal(Buffer.from(await r.arrayBuffer()).toString(), `MP3:Panel line ${i + 1}.`);
  const t = (await c.wait((e) => e.type === 'transcript')).turn;
  await c.wait((e) => e.type === 'done' && e.turn === t);
  assert.equal(c.of('reply_part', t).length, 3);
  assert.equal(tts.max, 2, 'max concurrent TTS requests across the session and the panel');
  c.close();
});

test('a broken Magpie pool: the panel gets a short message, not its traceback', async () => {
  const r = await fetch(`${BASE}/api/voice/tts`, { method: 'POST', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Pool trouble.', format: 'mp3' }) });
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: 'Speech server is busy' });
  assert.equal(ttsTexts.filter((t) => t === 'Pool trouble.').length, 1, 'not retried');
});

const chatReply = async (said: string) => {
  for (let i = 0; i < 100; i++) {
    const m = ((await ui('/api/state')).chat as any[]).find((x) => x.role === 'assistant' && x.meta?.say?.includes(said));
    if (m) return m;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`no reply to ${said}`);
};

test('a reply is spoken by the client that asked, and made once: the panel gets the phone\'s audio from the cache', async () => {
  const c = new Client();
  await c.opened;
  const hello = await c.wait((e) => e.type === 'hello');
  c.send({ type: 'config', reply_format: 'mp3' });
  c.send({ type: 'text', text: 'origin check from the phone' });
  const t = (await c.wait((e) => e.type === 'transcript' && e.text === 'origin check from the phone')).turn;
  await c.wait((e) => e.type === 'done' && e.turn === t);
  const phone = await chatReply('origin check from the phone');
  assert.deepEqual(phone.meta.origin, [`voice:${hello.session}`], 'panels see it is not theirs to read aloud');
  const made = ttsTexts.filter((x) => x === phone.meta.say).length;
  assert.equal(made, 1);
  // A panel playing it by hand (Repeat): from the cache, Magpie isn't asked again.
  const r = await fetch(`${BASE}/api/voice/tts`, { method: 'POST', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: JSON.stringify({ text: phone.meta.say, part: 0, format: 'mp3' }) });
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), `MP3:${phone.meta.say}`);
  assert.equal(ttsTexts.filter((x) => x === phone.meta.say).length, made);

  // Said into a panel tab: tagged with that tab, and the phone (connected, idle) doesn't speak it.
  const before = c.events.length;
  await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { cookie: COOKIE, 'x-upa-panel': await panelToken(BASE, COOKIE), 'content-type': 'application/json', 'x-upa-origin': 'tabA' }, body: JSON.stringify({ text: 'origin check from the panel', voice: true }) });
  const tab = await chatReply('origin check from the panel');
  assert.deepEqual(tab.meta.origin, ['panel:tabA']);
  const progress = ((await ui('/api/state')).chat as any[]).filter((x) => x.meta?.progress).at(-1);
  assert.deepEqual(progress.meta.origin, ['panel:tabA'], 'progress notes too');
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(c.events.slice(before).filter((e) => ['say', 'reply', 'reply_part', 'thinking'].includes(e.type)), []);
  c.close();
});

test('an idle master starts at once: the take still gets "working" (the thinking cue), then its progress note', async () => {
  const c = new Client();
  await c.opened;
  await c.wait((e) => e.type === 'hello');
  c.send({ type: 'config', reply_format: 'mp3' });
  nextTranscript = 'is the chime there';
  const n0 = c.events.length;
  speak(c);
  const tr = await c.wait((e) => e.type === 'transcript' && e.text === 'is the chime there');
  const done = await c.wait((e) => e.type === 'done' && e.turn === tr.turn);
  const seq = c.events.slice(n0).filter((e) => e.turn === done.turn).map((e) => (e.type === 'thinking' ? `thinking:${e.state}` : e.type));
  assert.deepEqual(seq.filter((t) => ['transcript', 'thinking:queued', 'thinking:working', 'say', 'reply', 'done'].includes(t)), ['transcript', 'thinking:queued', 'thinking:working', 'say', 'reply', 'done'], seq.join(' '));
  c.close();
});

test('cancel: while listening the take is dropped; while thinking the reply is not spoken', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3' });
  const before = asrCalls.length;
  c.send({ type: 'start', format: 'pcm16', rate: 16000 });
  c.send(Buffer.alloc(3200));
  c.send({ type: 'cancel' });
  const cancelled = await c.wait((e) => e.type === 'cancelled');
  await c.wait((e) => e.type === 'done' && e.turn === cancelled.turn);
  assert.equal(asrCalls.length, before);
  c.send({ type: 'text', text: 'something slow' });
  const th = await c.wait((e) => e.type === 'thinking');
  c.send({ type: 'cancel' });
  await c.wait((e) => e.type === 'cancelled' && e.turn === th.turn);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(c.of('reply_part', th.turn).length, 0);
  assert.equal(c.of('reply', th.turn).length, 0);
  // The session is still usable.
  c.send({ type: 'ping', t: 5 });
  assert.equal((await c.wait((e) => e.type === 'pong')).t, 5);
  c.close();
});

test('follow: after a handoff the app speaks the next spoken turn it did not start', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3' });
  c.send({ type: 'follow' });
  await c.wait((e) => e.type === 'following');
  // A spoken message arriving some other way (here the panel; in a handoff, the launchpad).
  await ui('/api/chat', { text: 'handed over question', voice: true });
  const reply = await c.wait((e) => e.type === 'reply');
  assert.equal(reply.say, 'You said: handed over question');
  await c.wait((e) => e.type === 'done' && e.turn === reply.turn);
  // Only once: the next one is not followed.
  await ui('/api/chat', { text: 'not followed', voice: true });
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(c.of('reply').length, 1);
  c.close();
});

test('bad messages get errors, the session stays open', async () => {
  const c = new Client();
  await c.opened;
  c.ws.send('not json');
  assert.equal((await c.wait((e) => e.type === 'error' && e.code === 'bad_message')).message, 'messages are JSON');
  c.send({ type: 'start', format: 'flac' });
  await c.wait((e) => e.type === 'error' && e.code === 'bad_format');
  c.send({ type: 'stop' });
  await c.wait((e) => e.type === 'error' && e.code === 'not_listening');
  c.send({ type: 'start', format: 'pcm16', rate: 16000 });
  c.send({ type: 'stop' });
  await c.wait((e) => e.type === 'error' && e.code === 'no_speech');
  c.close();
});

// ---- background updates ----

const automationIds: Record<string, string> = {};
/** Something the agent gets that nobody asked for: a notification-only automation run (not spoken), through the
 * master's verbs (its token is seeded in state.json). */
async function unasked(request: string, notify?: 'phone') {
  const call = async (verb: string, body: unknown) => {
    const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, await r.clone().text());
    return (await r.json()) as any;
  };
  const name = notify ? 'Phone news' : 'News';
  automationIds[name] ??= (await call('automation_create', { name, trigger: { type: 'webhook' }, task: null, ...(notify ? { notify } : {}) })).id;
  await call('automation_run_now', { id: automationIds[name], payload: { summary: request } });
}
const chatMsg = async (pred: (m: any) => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const m = ((await ui('/api/state')).chat as any[]).findLast((x) => x.role === 'assistant' && !x.meta?.progress && pred(x));
    if (m) return m;
  }
  throw new Error('no such reply in the chat');
};

test('within the window of the user\'s last words, an unasked turn is spoken by the session they talked on', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3' });
  c.send({ type: 'text', text: 'hello there' });
  const own = await c.wait((e) => e.type === 'reply');
  await c.wait((e) => e.type === 'done' && e.turn === own.turn);
  const hello = (await c.wait((e) => e.type === 'hello')) as Ev;
  assert.deepEqual(hello.features, ['updates', 'reply_window', 'max_take', 'unheard']);
  await unasked('the build is green');
  const reply = await c.wait((e) => e.type === 'reply' && e.unasked === true);
  assert.notEqual(reply.turn, own.turn);
  assert.ok((await c.wait((e) => e.type === 'reply_part' && e.turn === reply.turn)).data!.length > 0);
  await c.wait((e) => e.type === 'done' && e.turn === reply.turn);
  assert.equal(c.of('update').filter((u) => !u.queued).length, 0);
  const m = await chatMsg((x) => x.text.includes('stub master') && x.meta?.origin?.includes(`voice:${hello.session}`));
  assert.equal(m.meta.background, undefined);
  c.close();
});

test('after the window an unasked turn is a background update: not spoken, queued for offline devices, acked once for all', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3', reply_window: 0.3 });
  c.send({ type: 'text', text: 'short window please' });
  const own = await c.wait((e) => e.type === 'reply');
  await c.wait((e) => e.type === 'done' && e.turn === own.turn);
  await new Promise((r) => setTimeout(r, 450));
  const parts = c.of('reply_part').length;
  await unasked('the seo worker is done');
  const u = await c.wait((e) => e.type === 'update');
  assert.equal(u.kind, 'info');
  assert.equal(u.title, 'Assistant');
  assert.equal(u.text, 'This is the stub master.');
  assert.match(u.source, /^Automation News/);
  assert.equal(u.queued, undefined);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(c.of('reply_part').length, parts, 'nothing spoken');
  assert.equal(c.of('reply').filter((e) => e.unasked).length, 0);
  // The chat says so, and the panel won't read it by itself.
  const m = await chatMsg((x) => x.meta?.update === u.id);
  assert.equal(m.meta.background, true);
  assert.equal(m.meta.origin, undefined);
  c.close();
  // While no device is connected: queued.
  await new Promise((r) => setTimeout(r, 100));
  await unasked('another worker is done');
  await chatMsg((x) => x.meta?.background && x.meta.update !== u.id);
  const listed = (await ui('/api/voice/updates')).updates as any[];
  assert.equal(listed.length, 2);
  // Reconnect: both arrive after hello, oldest first, marked queued and not stale.
  const d = new Client();
  await d.opened;
  await d.wait((e) => e.type === 'update' && e.id === listed[1].id);
  const got = d.of('update');
  assert.deepEqual(got.map((e) => e.id), listed.map((x) => x.id));
  assert.ok(got.every((e) => e.queued === true && e.stale === false));
  d.send({ type: 'update_ack', ids: got.map((e) => e.id) });
  assert.deepEqual((await d.wait((e) => e.type === 'update_cleared')).ids, got.map((e) => e.id));
  assert.equal((await ui('/api/voice/updates')).updates.length, 0);
  d.close();
  // Acked: the next connection gets none.
  const e2 = new Client();
  await e2.opened;
  await e2.wait((e) => e.type === 'hello');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(e2.of('update').length, 0);
  e2.close();
});

test('a result the user waits for (an awaited watch) is spoken where they asked, after the window, and makes no update', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3', reply_window: 0.3 });
  const hello = (await c.wait((e) => e.type === 'hello')) as Ev;
  c.send({ type: 'text', text: 'push to prod and watch prod-206' });
  const own = await c.wait((e) => e.type === 'reply');
  await c.wait((e) => e.type === 'done' && e.turn === own.turn);
  const w = (await ui('/api/watchdog')).watches.find((x: any) => x.id === 'prod-206');
  assert.deepEqual([w.awaited, w.origin], [true, `voice:${hello.session}`]);
  await new Promise((r) => setTimeout(r, 450)); // well past the window
  await unasked('the deploy finished, unwatch prod-206');
  const reply = await c.wait((e) => e.type === 'reply' && e.unasked === true);
  assert.equal(reply.say, 'prod-206 is done.');
  await c.wait((e) => e.type === 'done' && e.turn === reply.turn);
  assert.equal(c.of('update').filter((u) => !u.queued).length, 0);
  const m = await chatMsg((x) => x.text.includes('reports prod-206'));
  assert.deepEqual(m.meta.origin, [`voice:${hello.session}`]);
  assert.equal(m.meta.background, undefined);
  assert.equal((await ui('/api/watchdog')).watches.some((x: any) => x.id === 'prod-206'), false);
  c.close();
});

test('play_update speaks pending updates in order, then clears them', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3', reply_window: 0 });
  c.send({ type: 'text', text: 'no window' });
  const own = await c.wait((e) => e.type === 'reply');
  await c.wait((e) => e.type === 'done' && e.turn === own.turn);
  await new Promise((r) => setTimeout(r, 50));
  await unasked('first news');
  const u1 = await c.wait((e) => e.type === 'update');
  c.send({ type: 'play_update' });
  const playing = await c.wait((e) => e.type === 'playing');
  assert.deepEqual(playing.ids, [u1.id]);
  const part = await c.wait((e) => e.type === 'reply_part' && e.turn === playing.turn);
  assert.equal(part.update, u1.id);
  assert.equal(part.text, 'This is the stub master.');
  await c.wait((e) => e.type === 'done' && e.turn === playing.turn);
  assert.deepEqual((await c.wait((e) => e.type === 'update_cleared')).ids, [u1.id]);
  c.send({ type: 'play_update' });
  assert.equal((await c.wait((e) => e.type === 'error' && e.code === 'nothing')).message, 'there are no updates to play');
  c.close();
});

test('claim: a focused panel claims updates before it reads them aloud; another client gets none of them, release gives them back', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3', reply_window: 0 });
  c.send({ type: 'text', text: 'no window again' });
  const own = await c.wait((e) => e.type === 'reply');
  await c.wait((e) => e.type === 'done' && e.turn === own.turn);
  await new Promise((r) => setTimeout(r, 50));
  await unasked('news one');
  const u1 = await c.wait((e) => e.type === 'update');
  await unasked('news two');
  const u2 = await c.wait((e) => e.type === 'update' && e.id !== u1.id);
  const ids = [u2.id, u1.id, 'u-gone'];
  // Tab A gets both (oldest first; unknown ids dropped), tab B none while A holds them; A again: still its own.
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids, client: 'tabA' })).ids, [u1.id, u2.id]);
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids, client: 'tabB' })).ids, []);
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids: [u1.id], client: 'tabA' })).ids, [u1.id]);
  // A plays the first and acks it (gone everywhere, the phone too); a barge-in releases the second, which B may then play.
  await ui('/api/voice/updates/ack', { ids: [u1.id], played: true });
  assert.deepEqual((await c.wait((e) => e.type === 'update_cleared')).ids, [u1.id]);
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids: [u2.id], client: 'tabB', release: true })).ok, true);
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids, client: 'tabB' })).ids, [], 'releasing another tab\'s claim does nothing');
  await ui('/api/voice/updates/claim', { ids: [u2.id], client: 'tabA', release: true });
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids, client: 'tabB' })).ids, [u2.id]);
  // No client: refused.
  const r = await fetch(`${BASE}/api/voice/updates/claim`, { method: 'POST', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: JSON.stringify({ ids }) });
  assert.equal(r.status, 400);
  await ui('/api/voice/updates/ack', { all: true });
  c.close();
});

test('play_update claims too: it skips what a panel is playing, a panel gets nothing it is playing, a barge-in releases', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3', reply_window: 0 });
  c.send({ type: 'text', text: 'no window, once more' });
  const own = await c.wait((e) => e.type === 'reply');
  await c.wait((e) => e.type === 'done' && e.turn === own.turn);
  await new Promise((r) => setTimeout(r, 50));
  // An unasked turn each (a notification-only automation run): each update has its own text.
  const spokenUnasked = async (request: string) => {
    const seen = new Set(c.of('update').map((e) => e.id));
    await unasked(request, 'phone');
    return c.wait((e) => e.type === 'update' && !seen.has(e.id));
  };
  const u1 = await spokenUnasked('first claim test');
  const u2 = await spokenUnasked('second claim test');
  // A focused panel is playing u1: the session's Play (all pending) plays only u2 and says u1 was skipped.
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids: [u1.id], client: 'tabA' })).ids, [u1.id]);
  c.send({ type: 'play_update' });
  const p1 = await c.wait((e) => e.type === 'playing');
  assert.deepEqual(p1.ids, [u2.id]);
  assert.deepEqual(p1.skipped, [u1.id]);
  await c.wait((e) => e.type === 'done' && e.turn === p1.turn);
  assert.deepEqual((await c.wait((e) => e.type === 'update_cleared' && e.ids.includes(u2.id))).ids, [u2.id]);
  // Asking for only what the panel holds, or for one already played: nothing, with the ids skipped (no hush).
  const hushes = c.of('hush').length;
  c.send({ type: 'play_update', ids: [u1.id, u2.id] });
  const none = await c.wait((e) => e.type === 'error' && e.code === 'nothing' && e.skipped);
  assert.deepEqual(none.skipped, [u1.id, u2.id]);
  assert.equal(c.of('hush').length, hushes);
  await ui('/api/voice/updates/ack', { ids: [u1.id] }); // (played: true would open the conversation window)
  // The session is playing u3 (its TTS is slow): a panel's claim gets nothing; a barge-in gives it back.
  const u3 = await spokenUnasked('slowupdate claim test');
  c.send({ type: 'play_update', ids: [u3.id] });
  const p3 = await c.wait((e) => e.type === 'playing' && e.ids.includes(u3.id));
  assert.equal(p3.skipped, undefined);
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids: [u3.id], client: 'tabA' })).ids, []);
  speak(c);
  await c.wait((e) => e.type === 'hush' && e.reason === 'barge-in');
  assert.equal((await ui('/api/voice/updates')).updates.some((u: any) => u.id === u3.id), true, 'still pending');
  assert.deepEqual((await ui('/api/voice/updates/claim', { ids: [u3.id], client: 'tabA' })).ids, [u3.id]);
  await c.wait((e) => e.type === 'done' && e.turn !== p3.turn);
  await ui('/api/voice/updates/ack', { all: true });
  c.close();
});

// ---- long takes ----

test('the take limit: 20 minutes by default, said in hello and listening; the server stops a few seconds after', () => {
  const pcm = takeLimits(1200, 'pcm16', 16000);
  assert.equal(pcm.listenMs, 1_203_000);
  assert.ok(pcm.bytes >= 1200 * 32_000 && pcm.bytes < 40 * 1024 * 1024, `${pcm.bytes} bytes`);
  assert.ok(takeLimits(1200, 'pcm16', 48000).bytes >= 1200 * 96_000);
  assert.ok(takeLimits(1200, 'webm', 16000).bytes >= (1200 * 24_000) / 8);
});

test('a 20 minute take is accepted, sent to the recogniser whole and queued as one inbox item', async () => {
  const c = new Client();
  await c.opened;
  const hello = await c.wait((e) => e.type === 'hello');
  assert.equal(hello.max_take_s, 1200);
  c.send({ type: 'config', reply_format: 'mp3' });
  nextTranscript = 'a long lesson script '.repeat(800).trim();
  c.send({ type: 'start', format: 'pcm16', rate: 16000 });
  const listening = await c.wait((e) => e.type === 'listening');
  assert.equal(listening.max_take_s, 1200);
  // 20 minutes of 16 kHz PCM, in 30 s frames.
  const frame = Buffer.alloc(30 * 32_000, 1);
  for (let i = 0; i < 40; i++) c.send(frame);
  c.send({ type: 'stop' });
  const tr = await c.wait((e) => e.type === 'transcript' && e.turn === listening.turn, 30_000);
  const transcribing = c.of('transcribing', listening.turn)[0]!;
  assert.equal(transcribing.bytes, 1200 * 32_000 + 44);
  assert.equal(transcribing.reason, undefined);
  assert.equal(asrCalls.at(-1)! > 1200 * 32_000, true, 'the whole take in one request');
  assert.equal(tr.text, nextTranscript);
  assert.equal(c.of('error', listening.turn).length, 0);
  const state = await ui('/api/state');
  assert.equal(state.chat.findLast((m: any) => m.role === 'user').text, nextTranscript);
  await c.wait((e) => e.type === 'done' && e.turn === listening.turn, 15_000);
  c.close();
});

test('at the limit the server stops the take and sends it, never drops it: by time, and by size', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-vs-limit-'));
  const port = PORT + 2;
  const s = await startServer(home, port, { UPA_VOICE_MAX_TAKE_S: '10' });
  try {
    const c = new Client(TOKEN, port);
    await c.opened;
    assert.equal((await c.wait((e) => e.type === 'hello')).max_take_s, 10);
    nextTranscript = 'cut off by the clock';
    c.send({ type: 'start', format: 'pcm16', rate: 16000 });
    const t1 = (await c.wait((e) => e.type === 'listening')).turn;
    for (let i = 0; i < 20; i++) c.send(Buffer.alloc(3200, 1));
    // No stop from the client: 10 s and the grace later the server sends it.
    const auto = await c.wait((e) => e.type === 'transcribing' && e.turn === t1, 16_000);
    assert.equal(auto.reason, 'max_length');
    assert.equal((await c.wait((e) => e.type === 'transcript' && e.turn === t1)).text, 'cut off by the clock');
    // The client's own stop, a moment late, is no error.
    c.send({ type: 'stop' });
    c.send({ type: 'ping', t: 1 });
    await c.wait((e) => e.type === 'pong');
    assert.equal(c.events.filter((e) => e.type === 'error' && e.code === 'not_listening').length, 0);
    await c.wait((e) => e.type === 'done' && e.turn === t1, 15_000);

    // Over the size of 10 s (+10 s of slack) of PCM: sent at once, with what came up to the limit.
    nextTranscript = 'cut off by the size';
    c.send({ type: 'start', format: 'pcm16', rate: 16000 });
    const t2 = (await c.wait((e) => e.type === 'listening' && e.turn !== t1)).turn;
    c.send(Buffer.alloc(700_000, 1));
    const bySize = await c.wait((e) => e.type === 'transcribing' && e.turn === t2);
    assert.equal(bySize.reason, 'max_length');
    assert.equal(bySize.bytes, takeLimits(10, 'pcm16', 16000).bytes + 44);
    assert.equal((await c.wait((e) => e.type === 'transcript' && e.turn === t2)).text, 'cut off by the size');
    c.close();
  } finally {
    s.kill();
    spawnSync('tmux', ['-L', `upa-test-${port}`, 'kill-server']);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the panel takes a 20 minute WAV upload (and says the limit in /api/voice/status)', async () => {
  assert.equal((await ui('/api/voice/status')).maxTakeS, 1200);
  nextTranscript = 'uploaded from the panel';
  const wav = pcmToWav(Buffer.alloc(1200 * 32_000, 1), 16000);
  let r = await fetch(`${BASE}/api/voice/transcribe`, { method: 'POST', headers: { cookie: COOKIE, 'content-type': 'audio/wav' }, body: new Uint8Array(wav) });
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).text, 'uploaded from the panel');
  r = await fetch(`${BASE}/api/voice/transcribe`, { method: 'POST', headers: { cookie: COOKIE, 'content-type': 'audio/wav' }, body: new Uint8Array(49_000_000) });
  assert.equal(r.status, 413);
});

test('while a take is recorded the session still sends an earlier turn\'s reply (the client holds it); a cancel drops only the take', async () => {
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3' });
  c.send({ type: 'text', text: 'a question before the take' });
  const th = await c.wait((e) => e.type === 'thinking');
  // The user starts talking before that turn is answered.
  c.send({ type: 'start', format: 'pcm16', rate: 16000 });
  const listening = await c.wait((e) => e.type === 'listening');
  c.send(Buffer.alloc(3200, 1));
  const part = await c.wait((e) => e.type === 'reply_part' && e.turn === th.turn);
  assert.ok(c.events.indexOf(part) > c.events.indexOf(listening), 'it came during the take');
  assert.match(part.data!.toString(), /a question before the take/);
  c.send({ type: 'cancel' });
  await c.wait((e) => e.type === 'cancelled' && e.turn === listening.turn);
  await c.wait((e) => e.type === 'done' && e.turn === th.turn);
  assert.equal(c.events.filter((e) => e.type === 'hush' && e.reason === 'cancel').length, 0, 'a take cancel hushes nothing');
  c.close();
});

// ---- attachments ----

const upload = (name: string, body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) =>
  fetch(`${BASE}/api/voice/upload`, { method: 'POST', headers: { 'x-filename': encodeURIComponent(name), ...headers }, body });

test('uploads: a device token (or the panel cookie), names sanitised, 25 MB at most, served with their type', async () => {
  assert.equal((await upload('a.txt', 'x', {})).status, 401);
  assert.equal((await upload('a.txt', 'x', { authorization: `Bearer ${newDeviceToken()}` })).status, 401);
  assert.equal((await upload('a.txt', 'x', { authorization: `Bearer ${REVOKED}` })).status, 401);
  let r = await upload('../../etc/my photo<1>.jpg', 'jpeg bytes');
  assert.equal(r.status, 200);
  const u = (await r.json()) as any;
  assert.equal(u.name, 'my photo_1_.jpg');
  assert.match(u.id, /^u\w{6}-my photo_1_\.jpg$/);
  assert.equal(u.path, path.join(HOME, 'uploads', u.id));
  assert.equal(u.size, 10);
  assert.equal(fs.readFileSync(u.path, 'utf8'), 'jpeg bytes');
  assert.deepEqual(Object.keys(u).sort(), ['id', 'name', 'path', 'size']);
  r = await upload('note.txt', 'from the panel', { cookie: COOKIE });
  assert.equal(r.status, 200);
  r = await upload('big.bin', new Uint8Array(25 * 1024 * 1024 + 1));
  assert.equal(r.status, 413);
  // MIME types, e.g. an APK to download.
  const apk = (await (await upload('upa-voice.apk', 'PK')).json()) as any;
  for (const [f, type] of [[apk.path, 'application/vnd.android.package-archive'], [u.path, 'image/jpeg']]) {
    r = await fetch(`${BASE}/files?download&path=${encodeURIComponent(f)}`, { headers: { cookie: COOKIE } });
    assert.equal(r.headers.get('content-type'), type);
    await r.arrayBuffer();
  }
});

test('a take with attachments: one inbox item with the transcript and "Attached files:", echoed in transcript; bad ones are dropped', async () => {
  const a = (await (await upload('plan.pdf', 'pdf')).json()) as any;
  const b = (await (await upload('photo.jpg', 'jpg')).json()) as any;
  const c = new Client();
  await c.opened;
  c.send({ type: 'config', reply_format: 'mp3' });
  nextTranscript = 'two files';
  // One with the start, one (and a bad id, and a path outside the roots) with the stop.
  c.send({ type: 'start', format: 'pcm16', rate: 16000, attachments: [{ id: a.id, name: 'plan.pdf' }] });
  for (let i = 0; i < 5; i++) c.send(Buffer.alloc(3200, 1));
  c.send({ type: 'stop', attachments: [{ id: b.id, name: 'photo.jpg' }, { id: '../state/state.json', name: 'x' }, { path: '/etc/passwd', name: 'y' }, { id: a.id, name: 'plan.pdf' }] });
  const tr = await c.wait((e) => e.type === 'transcript');
  assert.equal(tr.text, 'two files');
  assert.deepEqual(tr.attachments, [{ name: 'plan.pdf', path: a.path }, { name: 'photo.jpg', path: b.path }]);
  const err = c.of('error', tr.turn).find((e) => e.code === 'attachment')!;
  assert.match(err.message, /^2 attachments were not found/);
  const done = await c.wait((e) => e.type === 'done' && e.turn === tr.turn);
  assert.equal(c.of('transcript').length, 1);
  // The stub master answers the one item it got with its text: the transcript and the files.
  const reply = c.of('reply', done.turn)[0]!;
  assert.equal(reply.say, 'You said: two files');
  assert.ok(reply.text.startsWith(`Attached files:\n- ${a.path}\n- ${b.path}\n\n`), reply.text);
  const user = ((await ui('/api/state')).chat as any[]).findLast((m) => m.role === 'user');
  assert.deepEqual(user.meta.attachments, [{ path: a.path, name: 'plan.pdf' }, { path: b.path, name: 'photo.jpg' }]);

  // Files with no words: sent anyway (no no_speech); typed text takes them too.
  c.send({ type: 'start', format: 'pcm16', rate: 16000 });
  const t2 = (await c.wait((e) => e.type === 'listening' && e.turn !== tr.turn)).turn;
  c.send({ type: 'stop', attachments: [{ id: b.id, name: 'photo.jpg' }] });
  const tr2 = await c.wait((e) => e.type === 'transcript' && e.turn === t2);
  assert.equal(tr2.text, '');
  assert.deepEqual(tr2.attachments, [{ name: 'photo.jpg', path: b.path }]);
  assert.equal(c.of('error', t2).filter((e) => e.code === 'no_speech').length, 0);
  await c.wait((e) => e.type === 'done' && e.turn === t2);
  c.send({ type: 'text', text: 'see this', attachments: [{ path: a.path, name: 'plan.pdf' }] });
  const tr3 = await c.wait((e) => e.type === 'transcript' && e.text === 'see this');
  assert.deepEqual(tr3.attachments, [{ name: 'plan.pdf', path: a.path }]);
  await c.wait((e) => e.type === 'done' && e.turn === tr3.turn);
  c.close();
});
