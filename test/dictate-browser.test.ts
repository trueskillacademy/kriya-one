import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { hashToken, newDeviceToken } from '../server/devices.ts';
import { agentPorts, freePort, panelToken, tmpDir } from './harness.ts';

// Secure dictation end to end (server/dictate.ts): the real agent server (a child process, its stdout and stderr
// captured), a real headless Chromium as the web-browser tool runs it, a fake speech-to-text service, a fake local LLM,
// and a fake text-to-speech service, all by explicit URL (UPA_SERVICES_FILE). The
// panel's takes are typed into a test page's password field; the value (and what was said) is then looked for
// everywhere the assistant or anyone else could see it: the agent's inbox and chat history (state.json, chat.jsonl),
// every file under the agent's home, the server's log, the event stream (bus events).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-dictate-');
const STATE = path.join(HOME, 'tool-data', 'web-browser');
const TOKEN = 'dictate-master-token';
const PHONE_TOKEN = newDeviceToken();

// What the user says, and what it must become. "to" is for the local model (it answers 2); the rest is the grammar's.
const RAND = Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 4) || 'qzkx';
const SPOKEN = `capital P ${RAND.split('').join(' ')} to digit nine at the rate hash`;
const SECRET = `P${RAND}29@#`;
const SPOKEN_CODE = 'four seven double one nine';
const CODE = '47119';

// ---------------------------------------------------------------- fakes

const asrSaid: string[] = []; // the next transcripts, in order
const asrSeen: { bytes: number; punctuation: string | null }[] = [];
const asr = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);
  if (req.url !== '/v1/transcribe') return res.writeHead(404).end();
  const raw = body.toString('latin1');
  asrSeen.push({ bytes: body.length, punctuation: raw.match(/name="punctuation"\r\n\r\n(\w+)/)?.[1] ?? null });
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: asrSaid.shift() ?? '' }));
});

const llmSeen: any[] = [];
const llm = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const b = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  llmSeen.push(b);
  const said = String(b.messages?.[0]?.content ?? '');
  const chars = said === 'to' ? '2' : null;
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ chars }) }] }));
});

const ttsSeen: string[] = [];
const tts = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  ttsSeen.push(JSON.parse(Buffer.concat(chunks).toString()).text);
  res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.from('ID3fake'));
});

const site = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Portal</title><form>
    <label>User <input id="user" name="user"></label>
    <label>Password <input id="pw" type="password" name="password"></label>
    <label>Code <input id="otp" name="otp" autocomplete="one-time-code" inputmode="numeric"></label>
    <button type="button">Log in</button></form>`);
});

// ---------------------------------------------------------------- the agent server and the browser

let chrome: ChildProcess | null = null;
let server: ChildProcess | null = null;
let port = 0;
let sitePort = 0;
let BASE = '';
let PANEL = '';
const logs: string[] = [];
const events: string[] = [];
const ac = new AbortController();
const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

async function onPage(id: string, method: string, params: Record<string, unknown> = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${id}`);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  const out = await new Promise<any>((r) => {
    ws.onmessage = (e) => r(JSON.parse(String(e.data)));
    ws.send(JSON.stringify({ id: 1, method, params }));
  });
  ws.close();
  return out.result;
}
const evalIn = async (id: string, expression: string) => (await onPage(id, 'Runtime.evaluate', { expression, returnByValue: true })).result.value;

async function newTab(url: string, session: string) {
  const t = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as { id: string };
  await onPage(t.id, 'Page.navigate', { url });
  for (let i = 0; i < 50 && (await evalIn(t.id, 'location.href + document.readyState')) !== `${url}complete`; i++) await new Promise((x) => setTimeout(x, 100));
  await onPage(t.id, 'Page.bringToFront');
  fs.mkdirSync(path.join(STATE, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(STATE, 'sessions', `${session}.json`), JSON.stringify({ id: t.id }));
  return t.id;
}

/** As the owner's panel: its token (x-upa-panel), JSON or a take's audio. */
async function ui(p: string, body?: unknown, opts: { token?: string | null; audio?: Buffer } = {}) {
  const token = opts.token === undefined ? PANEL : opts.token;
  const headers: Record<string, string> = { ...(token ? { 'x-upa-panel': token } : {}) };
  let payload: BodyInit | undefined;
  if (opts.audio) ((headers['content-type'] = 'audio/wav'), (payload = new Uint8Array(opts.audio)));
  else if (body !== undefined) ((headers['content-type'] = 'application/json'), (payload = JSON.stringify(body)));
  const r = await fetch(BASE + p, { method: body === undefined && !opts.audio ? 'GET' : 'POST', headers, body: payload });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
const audio = () => Buffer.from(`RIFF${'\u0000'.repeat(40)}fake-audio-${Math.random()}`, 'latin1');
const say = async (id: string, text: string, append = false) => (asrSaid.push(text), ui(`/api/dictate/${id}/take${append ? '?append=1' : ''}`, undefined, { audio: audio() }));

before(async () => {
  if (skip) return;
  const [asrPort, llmPort, ttsPort] = await Promise.all([listen(asr), listen(llm), listen(tts)]);
  sitePort = await listen(site);
  fs.mkdirSync(path.join(STATE, 'profile'), { recursive: true });
  // --password-store=basic: else Chromium asks the desktop's keyring over D-Bus on the first navigation, and where
  // a session bus is there but no keyring answers (a dev machine over ssh) that takes D-Bus's 25 s timeout.
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--password-store=basic', `--user-data-dir=${path.join(STATE, 'profile')}`, '--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-first-run', '--no-default-browser-check', '--no-sandbox', 'about:blank'], { stdio: 'ignore' });
  const f = path.join(STATE, 'profile', 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(f); i++) await new Promise((r) => setTimeout(r, 100));
  port = Number(fs.readFileSync(f, 'utf8').split('\n')[0]);

  const services = path.join(HOME, 'services.json');
  fs.writeFileSync(services, JSON.stringify({ services: {
    asr: { kind: 'asr', label: 'Fake speech', url: `http://127.0.0.1:${asrPort}` },
    llm: { kind: 'llm', label: 'Fake LLM', url: `http://127.0.0.1:${llmPort}`, model: 'fake-model' },
    tts: { kind: 'tts', label: 'Fake TTS', url: `http://127.0.0.1:${ttsPort}` },
  } }));
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'devices.json'), JSON.stringify({ devices: [{ id: 'd1', name: 'Pixel', hash: hashToken(PHONE_TOKEN), createdAt: new Date().toISOString() }] }));
  const SPORT = await freePort(2);
  BASE = `http://127.0.0.1:${SPORT}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(SPORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-dictate-${SPORT}`, UPA_TOOLS: 'none', UPA_SERVICES_FILE: services, UPA_DICTATE_NEVER_SITES: 'bank.example.test', WEB_BROWSER_STATE: STATE, UPA_DEVICES_FILE: path.join(HOME, 'devices.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout!.on('data', (d) => logs.push(String(d)));
  server.stderr!.on('data', (d) => logs.push(String(d)));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${logs.join('')}`)));
  });
  PANEL = await panelToken(BASE);
  // Every bus event any panel gets.
  void (async () => {
    try {
      const r = await fetch(`${BASE}/api/events?tab=t1`, { signal: ac.signal });
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        events.push(dec.decode(value, { stream: true }));
      }
    } catch {}
  })();
});

after(() => {
  ac.abort();
  server?.kill();
  chrome?.kill('SIGKILL');
  for (const s of [asr, llm, tts, site]) s.close();
  if (server) spawnSync('tmux', ['-L', `upa-dictate-${BASE.split(':').pop()}`, 'kill-server']);
});

/** Every file under the agent's home but Chromium's own profile (it holds the page's form state), as one string. */
function agentFiles() {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (p.startsWith(path.join(STATE, 'profile'))) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(fs.readFileSync(p, 'latin1'));
    }
  };
  walk(HOME);
  return out.join('\n');
}

// ---------------------------------------------------------------- tests

test('only the owner\'s own panel: no panel token (a canvas page with the cookie) is refused', { skip }, async () => {
  await newTab(`http://portal.example.test:${sitePort}/`, 'main');
  const r = await ui('/api/dictate/start', { session: 'main' }, { token: null });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /only for the owner, from their own panel/);
  assert.equal((await ui('/api/dictate/status?session=main', undefined, { token: 'x'.repeat(32) })).status, 403);
});

test('say it, check the masked preview, reveal while held, "enter": typed into the password field; the assistant sees only the length', { skip }, async () => {
  const tab = await newTab(`http://portal.example.test:${sitePort}/`, 'main');
  await evalIn(tab, "document.getElementById('pw').focus()");
  const st = await ui('/api/dictate/status?session=main');
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.deepEqual(st.body.focus, { kind: 'password', host: 'portal.example.test' });
  assert.equal(st.body.never, false);
  assert.deepEqual(st.body.recognisers, [{ id: 'asr', label: 'Fake speech' }]);

  const s = await ui('/api/dictate/start', { session: 'main' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.kind, 'password');
  assert.match(s.body.note, /Anyone in the room can hear/);
  const id = s.body.id;

  const t = await say(id, SPOKEN);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.preview, `${SECRET.length} characters: 1 capital, ${RAND.length} small letters, 2 digits, 2 symbols`);
  assert.equal(t.body.length, SECRET.length);
  assert.ok(!JSON.stringify(t.body).includes(SECRET), 'the take answers a preview only');
  // The recogniser got the audio, without punctuation; the local model got only the word the grammar couldn't place.
  assert.equal(asrSeen.at(-1)!.punctuation, 'false');
  assert.ok(asrSeen.at(-1)!.bytes > 40);
  assert.equal(llmSeen.length, 1);
  assert.deepEqual(llmSeen[0].messages, [{ role: 'user', content: 'to' }]);
  assert.equal(llmSeen[0].temperature, 0);
  assert.equal(llmSeen[0].tools, undefined, 'no tools');
  assert.equal(llmSeen[0].messages.length, 1, 'no history');

  // Hold to reveal: only for the panel.
  assert.equal((await ui(`/api/dictate/${id}/reveal`, {})).body.value, SECRET);
  assert.equal((await ui(`/api/dictate/${id}/reveal`, {}, { token: null })).status, 403);
  // Read-back: no phone connected → refused, never played here.
  const rb = await ui(`/api/dictate/${id}/readback`, {});
  assert.equal(rb.status, 409);
  assert.match(rb.body.error, /no phone is connected/);
  assert.equal(ttsSeen.length, 0);

  // "enter" is a command, not part of the value.
  const cmd = await say(id, 'enter');
  assert.equal(cmd.body.command, 'enter');
  assert.equal(cmd.body.length, SECRET.length);

  const e = await ui(`/api/dictate/${id}/enter`, {});
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.ok, true);
  assert.match(e.body.text, new RegExp(`^typed ${SECRET.length} characters`));
  assert.equal(await evalIn(tab, "document.getElementById('pw').value"), SECRET, 'typed into the page');
  // Wiped: the dictation is gone.
  assert.equal((await ui(`/api/dictate/${id}/reveal`, {})).status, 404);

  // The assistant's inbox: the length only.
  let note: any = null;
  for (let i = 0; i < 50 && !note; i++) {
    // state.json is written debounced.
    const state = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
    note = (state.inbox ?? []).find((x: any) => x.from === 'secure dictation · main');
    if (!note) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(note, 'the inbox has the note');
  assert.match(note.text, new RegExp(`typed ${SECRET.length} characters into the focused field on portal\\.example\\.test`));
});

test('the value and what was said appear nowhere else: inbox, chat history, files, logs, bus events', { skip }, async () => {
  await new Promise((r) => setTimeout(r, 300)); // late log lines and events
  // Positive controls: the scans see real data (the inbox note is in state.json, the event stream carried events).
  assert.match(agentFiles(), new RegExp(`typed ${SECRET.length} characters into the focused field`));
  assert.ok(events.join('').includes('data: '), 'the event stream was read');
  assert.ok(logs.join('').includes('upa: http'), 'the log was captured');
  const spokenBits = [SPOKEN, `${RAND.split('').join(' ')} to`];
  for (const s of [SECRET, ...spokenBits]) {
    assert.ok(!agentFiles().includes(s), `not in any file under the agent home (state.json inbox, chat.jsonl, logs): ${s}`);
    assert.ok(!logs.join('').includes(s), `not in the server log: ${s}`);
    assert.ok(!events.join('').includes(s), `not in a bus event: ${s}`);
  }
  const chat = path.join(HOME, 'state', 'chat.jsonl');
  if (fs.existsSync(chat)) assert.ok(!fs.readFileSync(chat, 'utf8').includes(SECRET));
  // The local audit line has no value either.
  const local = fs.readFileSync(path.join(HOME, 'state', 'dictate-audit.jsonl'), 'utf8');
  assert.match(local, /"result":"typed \d+ characters"/);
  assert.ok(!local.includes(SECRET));
});

/** A voice session: a phone (its device token) or a panel (the panel token); every message it gets. */
function voiceSession(q: string) {
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/voice/session?${q}`);
  ws.binaryType = 'arraybuffer';
  const got: { text: string[]; audio: Buffer[] } = { text: [], audio: [] };
  ws.onmessage = (m) => (typeof m.data === 'string' ? got.text.push(m.data) : got.audio.push(Buffer.from(m.data as ArrayBuffer)));
  const open = new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  return { ws, got, open };
}

test('read-back: spelled on the phone (audio only, no text), never on a panel\'s voice session', { skip }, async () => {
  const tab = await newTab(`http://portal.example.test:${sitePort}/`, 'main');
  await evalIn(tab, "document.getElementById('pw').focus()");
  const phone = voiceSession(`token=${PHONE_TOKEN}`);
  const panel = voiceSession(`panel=${PANEL}`);
  await Promise.all([phone.open, panel.open]);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await ui('/api/dictate/status?session=main')).body.readback, true);
  const id = (await ui('/api/dictate/start', { session: 'main' })).body.id;
  await say(id, 'capital q digit four at sign');
  const before = { phone: phone.got.text.length, panel: panel.got.text.length };
  const r = await ui(`/api/dictate/${id}/readback`, {});
  assert.deepEqual(r.body, { ok: true, phones: 1 });
  assert.deepEqual(ttsSeen, ['capital Q, digit 4, at sign']);
  for (let i = 0; i < 30 && phone.got.audio.length === 0; i++) await new Promise((x) => setTimeout(x, 100));
  const msgs = phone.got.text.slice(before.phone).map((t) => JSON.parse(t));
  const sayMsg = msgs.find((m) => m.turn === 'secure-dictation');
  assert.deepEqual([sayMsg?.type, sayMsg?.text, sayMsg?.private], ['say', 'Secure read-back', true], JSON.stringify(msgs));
  assert.equal(phone.got.audio.at(-1)!.toString(), 'ID3fake');
  assert.ok(!phone.got.text.join('').includes('Q4@') && !phone.got.text.join('').includes('capital Q'), 'no text of it on the phone');
  assert.ok(!panel.got.text.slice(before.panel).join('').includes('secure-dictation') && panel.got.audio.length === 0, 'nothing on the panel / TV');
  phone.ws.close();
  panel.ws.close();
  await ui(`/api/dictate/${id}/cancel`, {});
  assert.ok(!logs.join('').includes('Q4@') && !events.join('').includes('Q4@'));
});

test('a code field: say it in two takes ("again" restarts, append adds), typed into the code box', { skip }, async () => {
  const tab = await newTab(`http://portal.example.test:${sitePort}/`, 'main');
  await evalIn(tab, "document.getElementById('otp').focus()");
  const s = await ui('/api/dictate/start', { session: 'main' });
  assert.equal(s.body.kind, 'code');
  const id = s.body.id;
  assert.equal((await say(id, 'nine nine')).body.preview, '2 characters: 2 digits');
  assert.equal((await say(id, 'again')).body.command, 'again');
  assert.equal((await say(id, 'four seven')).body.preview, '2 characters: 2 digits', 'a take replaces');
  assert.equal((await say(id, 'double one nine', true)).body.preview, '5 characters: 5 digits', 'append adds');
  const e = await ui(`/api/dictate/${id}/enter`, { save: true });
  assert.equal(e.body.text, `typed ${CODE.length} characters`, 'a code is never saved to the vault');
  assert.equal(await evalIn(tab, "document.getElementById('otp').value"), CODE);
  void SPOKEN_CODE;
});

test('words neither the grammar nor the local model understand: nothing set, the user is asked again', { skip }, async () => {
  const tab = await newTab(`http://portal.example.test:${sitePort}/`, 'main');
  await evalIn(tab, "document.getElementById('pw').focus()");
  const id = (await ui('/api/dictate/start', { session: 'main' })).body.id;
  const t = await say(id, 'banana');
  assert.deepEqual([t.body.heard, t.body.unclear, t.body.length], [false, 1, 0]);
  assert.equal((await ui(`/api/dictate/${id}/enter`, {})).status, 400, 'nothing to type');
  assert.equal((await ui(`/api/dictate/${id}/cancel`, {})).body.ok, true);
});

test('the "never dictate" list: a banking site is refused before anything is heard', { skip }, async () => {
  const tab = await newTab(`http://login.bank.example.test:${sitePort}/`, 'bank');
  await evalIn(tab, "document.getElementById('pw').focus()");
  const st = await ui('/api/dictate/status?session=bank');
  assert.equal(st.body.never, true);
  const heard = asrSeen.length;
  const r = await ui('/api/dictate/start', { session: 'bank' });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /login\.bank\.example\.test is on the “never dictate” list/);
  assert.equal(asrSeen.length, heard);
  // A page that moves to a banking site after the start is refused at "enter" too.
  const t2 = await newTab(`http://portal.example.test:${sitePort}/`, 'moving');
  await evalIn(t2, "document.getElementById('pw').focus()");
  const id = (await ui('/api/dictate/start', { session: 'moving' })).body.id;
  await say(id, 'a b c');
  await onPage(t2, 'Page.navigate', { url: `http://bank.example.test:${sitePort}/` });
  for (let i = 0; i < 50 && !(await evalIn(t2, 'location.host.startsWith("bank.") && document.readyState === "complete"')); i++) await new Promise((x) => setTimeout(x, 100));
  await evalIn(t2, "document.getElementById('pw').focus()");
  const e = await ui(`/api/dictate/${id}/enter`, {});
  assert.equal(e.status, 403);
  assert.equal(await evalIn(t2, "document.getElementById('pw').value"), '', 'nothing typed');
});

test('rate limit: starts are limited', { skip }, async () => {
  let last = 200;
  for (let i = 0; i < 15 && last === 200; i++) last = (await ui('/api/dictate/start', { session: 'main' })).status;
  assert.equal(last, 429);
});
