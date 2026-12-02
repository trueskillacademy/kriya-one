import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { hashToken, newDeviceToken } from '../server/devices.ts';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

// A spoken message is accepted once (item 54), against the real server (stub master, agents off) with fake speech
// services: a take id is accepted once here; a repeat is refused.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-vroute-');
const RUN = path.join(HOME, 'run');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = `pw-${Math.random().toString(36).slice(2)}`;
const PHONE = newDeviceToken(); // the user's phone (d1)
const OTHER = newDeviceToken(); // somebody else's phone (d2)
let server: ReturnType<typeof spawnTracked>;
let fake: http.Server;
let FAKE = '';
let COOKIE = '';
before(async () => {
  fake = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    if (req.url === '/v1/transcribe') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"the tic-tac-toe layout"}');
    if (req.url === '/v1/tts') return void res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.from('MP3'));
    if (req.url === '/health') return void res.end('{"status":"ok"}');
    res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  FAKE = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  fs.mkdirSync(RUN, { recursive: true });
  fs.writeFileSync(path.join(RUN, 'devices.json'), JSON.stringify({ devices: [{ id: 'd1', name: 'Pixel', hash: hashToken(PHONE), createdAt: '' }, { id: 'd2', name: 'Their phone', hash: hashToken(OTHER), createdAt: '' }] }));
  server = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '150', UPA_PASSWORD: PASSWORD, UPA_TMUX_SOCKET: `upa-vroute-${PORT}`, UPA_ASR_URL: FAKE, UPA_TTS_URL: FAKE, UPA_DEVICES_FILE: path.join(RUN, 'devices.json'), UPA_AGENT_ID: 'assistant', UPA_AGENT_NAME: 'Assistant' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const r = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  COOKIE = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
});

after(async () => {
  await killTracked(server);
  fake?.close();
});

const chat = (body: object) => fetch(`${BASE}/api/chat`, { method: 'POST', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const userTexts = async () => ((await (await fetch(`${BASE}/api/state`, { headers: { cookie: COOKIE } })).json()) as any).chat.filter((m: any) => m.role === 'user').map((m: any) => m.text);

type Ev = Record<string, any> & { type: string };
class Client {
  ws: WebSocket;
  events: Ev[] = [];
  opened: Promise<void>;
  private waiters: { pred: (e: Ev) => boolean; resolve: (e: Ev) => void }[] = [];
  constructor(token: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/voice/session?token=${token}`);
    this.ws.binaryType = 'arraybuffer';
    this.opened = new Promise((resolve, reject) => ((this.ws.onopen = () => resolve()), (this.ws.onerror = () => reject(new Error('ws error')))));
    this.ws.onmessage = (m) => {
      if (typeof m.data !== 'string') return;
      const ev = JSON.parse(m.data) as Ev;
      this.events.push(ev);
      for (const w of [...this.waiters]) if (w.pred(ev)) (this.waiters.splice(this.waiters.indexOf(w), 1), w.resolve(ev));
    };
  }
  send(m: object | Buffer) {
    this.ws.send(Buffer.isBuffer(m) ? m : JSON.stringify(m));
  }
  wait(pred: (e: Ev) => boolean, ms = 8000): Promise<Ev> {
    const seen = this.events.find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout; events: ${this.events.map((e) => e.type).join(' ')}`)), ms);
      this.waiters.push({ pred, resolve: (e) => (clearTimeout(t), resolve(e)) });
    });
  }
  close() {
    this.ws.close();
  }
}

describe('a take id is accepted once', { concurrency: false }, () => {
  test('the same take twice: the second is refused (409) and not queued; no take id: as before', async () => {
    const r1 = await chat({ text: 'first spoken take', voice: true, take: 'press:abc123' });
    assert.equal(r1.status, 200);
    const r2 = await chat({ text: 'first spoken take', voice: true, take: 'press:abc123' });
    assert.equal(r2.status, 409);
    const j: any = await r2.json();
    assert.equal(j.take, 'press:abc123');
    assert.match(j.error, /already delivered/);
    assert.equal((await userTexts()).filter((t: string) => t === 'first spoken take').length, 1);
    // An older panel sends no id: never refused.
    assert.equal((await chat({ text: 'typed twice' })).status, 200);
    assert.equal((await chat({ text: 'typed twice' })).status, 200);
  });

  test('the voice session: a repeated take id is refused with duplicate_take', async () => {
    const c = new Client(PHONE);
    await c.opened;
    c.send({ type: 'text', text: 'phone take', take: 'take:phone-0001' });
    await c.wait((e) => e.type === 'transcript');
    c.send({ type: 'text', text: 'phone take', take: 'take:phone-0001' });
    const err = await c.wait((e) => e.type === 'error' && e.code === 'duplicate_take');
    assert.match(err.message, /already delivered/);
    c.close();
  });
});
