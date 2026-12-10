import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { hashToken, newDeviceToken } from '../server/devices.ts';
import { ACTION_NAMES, classifyReply, CONFIRMED, durationSeconds, parseAction } from '../server/phoneaction.ts';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Item 81 (app): phone_action and the voice session's "action" events (docs/PHONE-ACTIONS.md), against the real
// server (stub master, agents off) with a fake ASR and TTS in this process. The "app" is a WebSocket client here.

// ---- unit: the schema ----

test('parseAction: each action with good params, the confirm flag on calls and messages', () => {
  const good: Record<string, unknown> = {
    alarm: { time: '06:30', label: 'Gym', days: ['mon', 'fri'] },
    timer: { seconds: 300 },
    reminder: { title: 'Pay rent', at: '2026-11-09T09:00', minutes_before: 10 },
    call: { contact: 'Mum' },
    sms: { number: '+44 7700 900123', text: 'On my way' },
    whatsapp: { contact: 'Ravi', text: 'Running late' },
    navigate: { destination: 'Kings Cross', mode: 'walking' },
    play_music: { query: 'Kind of Blue', artist: 'Miles Davis' },
    open_app: { app: 'Spotify' },
    flashlight: { on: true },
    dnd: { on: false },
    volume: { stream: 'music', level: 40 },
  };
  assert.deepEqual(Object.keys(good).sort(), [...ACTION_NAMES].sort());
  for (const [action, params] of Object.entries(good)) {
    const r = parseAction(action, params);
    assert.ok(r.ok, `${action}: ${!r.ok && r.error}`);
    assert.equal(r.value.confirm, ['call', 'sms', 'whatsapp'].includes(action), action);
    assert.deepEqual(r.value.params, params);
  }
  assert.deepEqual([...CONFIRMED].sort(), ['call', 'sms', 'whatsapp']);
});

test('parseAction: refuses unknown actions, bad times, missing recipients and extra fields', () => {
  const bad: [string, unknown, RegExp][] = [
    ['launch_rocket', {}, /action is one of alarm, timer/],
    ['alarm', { time: '6.30pm' }, /HH:MM/],
    ['alarm', { time: '24:00' }, /HH:MM/],
    ['alarm', {}, /time/],
    ['timer', { seconds: 0 }, /seconds/],
    ['reminder', { title: 'x', at: 'tomorrow 9am' }, /YYYY-MM-DDTHH:MM/],
    ['call', {}, /contact \(a name\) or number/],
    ['call', { number: 'call mum' }, /phone number/],
    ['sms', { contact: 'Mum' }, /text/],
    ['volume', { level: 30, change: 'up' }, /not both/],
    ['volume', {}, /level/],
    ['flashlight', { on: 'yes' }, /on/],
    ['open_app', { app: 'Maps', shell: 'rm -rf /' }, /shell|Unrecognized/i],
  ];
  for (const [a, p, why] of bad) {
    const r = parseAction(a, p);
    assert.equal(r.ok, false, `${a} ${JSON.stringify(p)}`);
    assert.match(!r.ok ? r.error : '', why, `${a} ${JSON.stringify(p)}`);
  }
});

test('part A\'s vocabulary (ACTION-SCHEMA.json) maps to the app\'s', () => {
  const same = (a: string, p: unknown, action: string, params: unknown) => {
    const r = parseAction(a, p);
    assert.ok(r.ok, `${a}: ${!r.ok && r.error}`);
    assert.deepEqual([r.value.action, r.value.params], [action, params], a);
  };
  same('message', { contact: 'Asha', text: 'On my way', app: 'whatsapp' }, 'whatsapp', { contact: 'Asha', text: 'On my way' });
  same('message', { number: '123456', text: 'hi' }, 'sms', { number: '123456', text: 'hi' });
  same('play', { query: 'lofi beats', app: 'youtube_music' }, 'play_music', { query: 'lofi beats' });
  same('toggle', { what: 'dnd', value: 'on' }, 'dnd', { on: true });
  same('toggle', { what: 'flashlight', value: 'off' }, 'flashlight', { on: false });
  same('toggle', { what: 'volume', value: 30, stream: 'ring' }, 'volume', { stream: 'ring', level: 30 });
  same('toggle', { what: 'volume', value: 'mute' }, 'volume', { change: 'mute' });
  same('reminder', { text: 'Call the bank', when: '2026-11-09 10:00', minutes: 5 }, 'reminder', { title: 'Call the bank', at: '2026-11-09T10:00', minutes_before: 5 });
  same('timer', { duration: '10m', label: 'pasta' }, 'timer', { label: 'pasta', seconds: 600 });
  same('navigate', { destination: 'Indiranagar metro', mode: 'walk' }, 'navigate', { destination: 'Indiranagar metro', mode: 'walking' });
  same('alarm', { op: 'set', time: '06:30' }, 'alarm', { time: '06:30' });
  assert.equal(CONFIRMED.has('whatsapp'), true);
  assert.equal(parseAction('message', { contact: 'Asha', text: 'x', app: 'whatsapp' }).ok && (parseAction('message', { contact: 'Asha', text: 'x', app: 'whatsapp' }) as any).value.confirm, true);
  const rel = parseAction('reminder', { text: 'x', when: 'tomorrow 10:00' });
  assert.equal(rel.ok, false);
  assert.match(!rel.ok ? rel.error : '', /YYYY-MM-DDTHH:MM/);
  assert.match((parseAction('toggle', { what: 'brightness', value: 50 }) as any).error, /isn't something the app does/);
  assert.match((parseAction('alarm', { op: 'list' }) as any).error, /set only/);
  assert.deepEqual([durationSeconds('1h30m'), durationSeconds('90s'), durationSeconds('10 minutes'), durationSeconds('2 hours and 5 minutes'), durationSeconds('soon')], [5400, 90, 600, 7500, null]);
});

test('classifyReply: yes / no to a confirm sheet, longer speech goes to the agent', () => {
  for (const t of ['Yes.', 'yeah', 'Yep!', 'OK', 'okay go ahead', 'Sure, please', 'do it', 'confirm', 'send it', 'Call her', 'yes please']) assert.deepEqual(classifyReply(t), { kind: 'confirm' }, t);
  for (const t of ['No.', 'nope', 'Cancel', 'never mind', "don't", 'no, wait', 'stop']) assert.deepEqual(classifyReply(t), { kind: 'cancel' }, t);
  for (const t of ['', 'what time is it', 'yes and also set an alarm for seven tomorrow morning please', 'call Ravi instead']) assert.deepEqual(classifyReply(t), { kind: 'other' }, t);
});

test('classifyReply: which one of a choice list', () => {
  const choices = ['Mum (mobile)', 'Mum (work)', 'Mummy Sharma'];
  assert.deepEqual(classifyReply('the second one', choices), { kind: 'choose', index: 1 });
  assert.deepEqual(classifyReply('Number one.', choices), { kind: 'choose', index: 0 });
  assert.deepEqual(classifyReply('3', choices), { kind: 'choose', index: 2 });
  assert.deepEqual(classifyReply('the last one', choices), { kind: 'choose', index: 2 });
  assert.deepEqual(classifyReply('work', choices), { kind: 'choose', index: 1 });
  assert.deepEqual(classifyReply('Mobile.', choices), { kind: 'choose', index: 0 });
  assert.deepEqual(classifyReply('Mummy Sharma', choices), { kind: 'choose', index: 2 });
  assert.deepEqual(classifyReply('cancel', choices), { kind: 'cancel' });
  assert.deepEqual(classifyReply('mum', choices), { kind: 'other' }); // still ambiguous
  assert.deepEqual(classifyReply('the fifth one', choices), { kind: 'other' });
});

// ---- the server ----

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-pa-test-');
const RUN = path.join(HOME, 'run');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const MASTER = 'pa-master-token';
const PHONE = newDeviceToken();
const TABLET = newDeviceToken();
let server: ChildProcess;
let fakes: http.Server;
let FAKE = '';
let nextTranscript = 'yes';
const ttsTexts: string[] = [];

before(async () => {
  fakes = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    if (req.url === '/health') return void res.end('{"status":"ok"}');
    if (req.url === '/v1/info') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"limits":{"max_audio_s":14400}}');
    if (req.url === '/v1/transcribe') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: nextTranscript }));
    if (req.url === '/v1/tts') {
      const j = JSON.parse(body.toString());
      ttsTexts.push(j.text);
      return void res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.from(`MP3:${j.text}`));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => fakes.listen(0, '127.0.0.1', () => ((FAKE = `http://127.0.0.1:${(fakes.address() as net.AddressInfo).port}`), r())));
  fs.mkdirSync(RUN, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(RUN, 'devices.json'), JSON.stringify({ devices: [{ id: 'd1', name: 'Pixel', hash: hashToken(PHONE), createdAt: now }, { id: 'd2', name: 'Tablet', hash: hashToken(TABLET), createdAt: now }] }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '100', UPA_PASSWORD: 'pw-pa-test', UPA_TMUX_SOCKET: `upa-pa-${PORT}`, UPA_ASR_URL: FAKE, UPA_TTS_URL: FAKE, UPA_DEVICES_FILE: path.join(RUN, 'devices.json'), UPA_TOOLS: 'none', UPA_ACTION_TIMEOUT_MS: '1500' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(() => {
  server?.kill();
  fakes?.close();
  spawnSync('tmux', ['-L', `upa-pa-${PORT}`, 'kill-server']);
});

type Ev = Record<string, any> & { type: string; data?: Buffer };

/** A Kriya app: its voice session, and (when `actions`) the phone actions it says it runs. */
class App {
  ws: WebSocket;
  events: Ev[] = [];
  private head: Ev | null = null;
  private waiters: { pred: (e: Ev) => boolean; resolve: (e: Ev) => void }[] = [];
  opened: Promise<void>;
  constructor(token: string, actions: string[] | null = [...ACTION_NAMES]) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/voice/session?token=${token}`);
    this.ws.binaryType = 'arraybuffer';
    this.opened = new Promise((resolve, reject) => {
      this.ws.onopen = () => (actions && this.send({ type: 'config', reply_format: 'mp3', actions }), resolve());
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
  wait(pred: (e: Ev) => boolean, ms = 6000): Promise<Ev> {
    const seen = this.events.find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout; events so far: ${this.events.map((e) => e.type).join(' ')}`)), ms);
      this.waiters.push({ pred, resolve: (e) => (clearTimeout(timer), resolve(e)) });
    });
  }
  /** Answer the next action with `reply` (or nothing). */
  async answerNext(reply: (a: Ev) => object | null): Promise<Ev> {
    const seen = new Set(this.events.filter((e) => e.type === 'action'));
    const a = await this.wait((e) => e.type === 'action' && !seen.has(e));
    const r = reply(a);
    if (r) this.send({ type: 'action_result', id: a.id, ...r });
    return a;
  }
  speak(text: string) {
    nextTranscript = text;
    this.send({ type: 'start', format: 'pcm16', rate: 16000 });
    for (let i = 0; i < 5; i++) this.send(Buffer.alloc(3200, 1));
    this.send({ type: 'stop' });
  }
  close() {
    this.ws.close();
  }
}

const verb = async (name: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const chat = () => {
  const f = path.join(HOME, 'state', 'chat.jsonl');
  return (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) as any[];
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('phone_action without an app, and with bad params', async () => {
  const none = await verb('phone_action', { action: 'alarm', params: { time: '06:30' } });
  assert.equal(none.body.ok, false);
  assert.equal(none.body.code, 'no_app');
  // PH-ACT1: clearly distinguish the Kriya Android companion app from browser control-panel voice and suggest fallbacks.
  assert.match(none.body.error, /Kriya Android companion app/);
  assert.match(none.body.error, /browser control panel does NOT connect a phone app/);
  assert.match(none.body.error, /Settings → Devices → Phones/);
  assert.match(none.body.error, /automation\/reminder/);
  const { PHONE_ACTION_VERBS } = await import('../server/phoneaction.ts');
  assert.match(PHONE_ACTION_VERBS.phone_action.description, /Kriya Android companion app/);
  assert.match(PHONE_ACTION_VERBS.phone_action.description, /browser control panel does NOT connect a phone app/);
  assert.match(PHONE_ACTION_VERBS.phone_action.description, /Settings → Devices → Phones/);
  const bad = await verb('phone_action', { action: 'alarm', params: { time: 'half six' } });
  assert.equal(bad.body.code, 'bad_params');
  assert.match(bad.body.error, /HH:MM/);
  const unknown = await verb('phone_action', { action: 'self_destruct', params: {} });
  assert.equal(unknown.status, 400);
});

test('an alarm runs at once: the app gets the action, the verb gets its say line', async () => {
  const app = new App(PHONE);
  await app.opened;
  await app.wait((e) => e.type === 'hello');
  await sleep(100);
  const answered = app.answerNext((a) => {
    assert.equal(a.action, 'alarm');
    assert.deepEqual(a.params, { time: '06:30', label: 'Gym' });
    assert.equal(a.confirm, false);
    assert.match(a.id, /^pa_/);
    return { status: 'done', say: 'Alarm set for 6:30.' };
  });
  const r = await verb('phone_action', { action: 'alarm', params: { time: '06:30', label: 'Gym' } });
  await answered;
  assert.equal(r.body.ok, true);
  assert.equal(r.body.status, 'done');
  assert.equal(r.body.say, 'Alarm set for 6:30.');
  assert.equal(r.body.device, 'Pixel');
  assert.match(r.body.next, /SAY line/);
  app.close();
});

test('a call waits for a spoken "yes": the session decides it, the master never sees it, the app says "Calling"', async () => {
  const app = new App(PHONE);
  await app.opened;
  await app.wait((e) => e.type === 'hello');
  await sleep(100);
  const answered = app.answerNext((a) => (assert.equal(a.confirm, true), { status: 'confirm', say: 'Call Mum on mobile? Say yes or tap Confirm.' }));
  const r = await verb('phone_action', { action: 'call', params: { contact: 'Mum' } });
  const a = await answered;
  assert.equal(r.body.status, 'confirm');
  assert.match(r.body.next, /confirm sheet/);
  const inboxBefore = chat().length;
  app.speak('Yes, please.');
  const d = await app.wait((e) => e.type === 'action_decision');
  assert.equal(d.id, a.id);
  assert.equal(d.decision, 'confirm');
  const t = await app.wait((e) => e.type === 'transcript');
  assert.equal(t.action, a.id);
  await app.wait((e) => e.type === 'done' && e.turn === t.turn);
  assert.equal(app.events.some((e) => e.type === 'thinking'), false, 'not sent to the master');
  // The app calls and reports; quiet: no speech over the call, but it is in the chat.
  app.send({ type: 'action_result', id: a.id, status: 'done', say: 'Calling Mum.', quiet: true });
  await sleep(300);
  assert.equal(ttsTexts.includes('Calling Mum.'), false);
  const log = chat().slice(inboxBefore);
  assert.ok(log.some((m) => m.role === 'user' && m.text === 'Yes, please.'));
  assert.ok(log.some((m) => m.role === 'event' && /Phone \(call\): Calling Mum/.test(m.text)));
  app.close();
});

test('an ambiguous contact: choice list, "the second one", then a confirm spoken back to the user', async () => {
  const app = new App(PHONE);
  await app.opened;
  await app.wait((e) => e.type === 'hello');
  await sleep(100);
  const answered = app.answerNext(() => ({ status: 'choose', say: 'Which Mum: mobile or work?', choices: ['Mum (mobile)', 'Mum (work)'] }));
  const r = await verb('phone_action', { action: 'sms', params: { contact: 'Mum', text: 'Home soon' } });
  const a = await answered;
  assert.equal(r.body.status, 'choose');
  assert.deepEqual(r.body.choices, ['Mum (mobile)', 'Mum (work)']);
  app.speak('the second one');
  const d = await app.wait((e) => e.type === 'action_decision');
  assert.deepEqual([d.decision, d.choice], ['choose', 1]);
  // The app moves to its confirm sheet and says so: spoken by the session.
  app.send({ type: 'action_result', id: a.id, status: 'confirm', say: 'Text Mum at work: Home soon. Send it?' });
  const said = await app.wait((e) => e.type === 'say' && e.action === a.id);
  assert.equal(said.text, 'Text Mum at work: Home soon. Send it?');
  await app.wait((e) => e.type === 'done' && e.turn === said.turn);
  app.speak('no');
  const d2 = await app.wait((e) => e.type === 'action_decision' && e.decision === 'cancel');
  assert.equal(d2.id, a.id);
  // Nothing pending any more: the next "yes" goes to the master as usual.
  app.speak('yes');
  await app.wait((e) => e.type === 'thinking');
  app.close();
});

test('targets: the device named, too old an app, several phones, a timeout', async () => {
  const phone = new App(PHONE);
  const old = new App(TABLET, null);
  await Promise.all([phone.opened, old.opened]);
  await sleep(150);
  const tooOld = await verb('phone_action', { device: 'tablet', action: 'flashlight', params: { on: true } });
  assert.equal(tooOld.body.code, 'app_too_old');
  const missing = await verb('phone_action', { device: 'Watch', action: 'flashlight', params: { on: true } });
  assert.equal(missing.body.code, 'no_app');
  assert.match(missing.body.error, /Pixel/);
  // The only able app; it doesn't answer: a timeout, not a hang.
  const t0 = Date.now();
  const silent = await verb('phone_action', { action: 'flashlight', params: { on: true } });
  assert.equal(silent.body.ok, false);
  assert.equal(silent.body.code, 'timeout');
  assert.ok(Date.now() - t0 < 4000);
  phone.close();
  old.close();
});

test('an app that runs only some actions: the others are unsupported without asking it', async () => {
  const app = new App(PHONE, ['alarm', 'timer']);
  await app.opened;
  await sleep(150);
  const r = await verb('phone_action', { action: 'whatsapp', params: { contact: 'Ravi', text: 'hi' } });
  assert.equal(r.body.status, 'unsupported');
  assert.match(r.body.error ?? r.body.message, /alarm, timer/);
  assert.equal(app.events.some((e) => e.type === 'action'), false);
  app.close();
});

test('the master\'s CLAUDE.md says to use phone_action for phone tasks asked from the app', () => {
  const md = fs.readFileSync(path.join(HOME, 'master', 'CLAUDE.md'), 'utf8');
  assert.match(md, /phone task \("set an alarm for 6:30"/);
  assert.match(md, /use the `phone_action`\nverb/);
});
